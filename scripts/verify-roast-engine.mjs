import assert from 'node:assert/strict';
import { RoastEngine } from '../src/core/roastEngine.ts';

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

// 1. Target DTR% formula: tFc = 480s, DTR = 20% -> tDrop = 600s
test('DTR target formula: tFc=480s, DTR=20% => targetDropTimeSec=600s', () => {
  const engine = new RoastEngine({
    targetDtrPct: 20,
    rorWindowSec: 30,
    autoDryEndEnabled: false,
    autoDropEnabled: false,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205.0, et: null, timestampMs: t0 });
  assert.equal(engine.markCharge(), true);

  for (let s = 1; s <= 480; s += 1) {
    engine.pushReading({
      bt: 195.0,
      et: null,
      timestampMs: t0 + s * 1000,
    });
  }
  assert.equal(engine.markFcStart(), true);
  const snap = engine.getSnapshot();
  assert.ok(snap.dtrTarget, 'Expected dtrTarget to be populated after FC_START');
  assert.ok(
    Math.abs(snap.dtrTarget.targetDropTimeSec - 600) < 0.01,
    `Expected targetDropTimeSec=600, got ${snap.dtrTarget.targetDropTimeSec}`,
  );
  assert.equal(snap.dtrTarget.remainingSec, 120);
});

// 2. Noise-resistant auto-TP detection
test('Auto-TP ignores tiny single-sample noise bump and finds true minimum', () => {
  const engine = new RoastEngine({
    rorWindowSec: 30,
    autoChargeEnabled: false,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205.0, et: null, timestampMs: t0 });
  assert.equal(engine.markCharge(), true);

  for (let s = 1; s <= 80; s += 1) {
    let bt = 205 - (103 * s) / 80;
    if (s === 30) {
      bt += 0.3;
    }
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  assert.equal(
    engine.getSnapshot().events.find((e) => e.type === 'TP'),
    undefined,
    'Noise bump should NOT confirm TP',
  );

  for (let s = 81; s <= 95; s += 1) {
    const bt = 102 + (s - 80) * 0.25;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }

  const tp = engine.getSnapshot().events.find((e) => e.type === 'TP');
  assert.ok(tp, 'Expected TP to be auto-detected after genuine climb');
  assert.equal(tp.auto, true);
  assert.ok(Math.abs(tp.bt - 102) <= 0.5, `Expected TP ~102°C, got ${tp.bt}`);
  assert.ok(tp.timeSec >= 78 && tp.timeSec <= 82, `Expected TP ~80s, got ${tp.timeSec}`);
});

// 3. Phase percentages (DRY%, MID%, DEV%) and safe undoLastEvent (notes preserved)
test('DRY%, MID%, DEV% calculation and undoLastEvent() preserving notes', () => {
  const engine = new RoastEngine({
    targetDtrPct: 20,
    autoEndDelaySec: 0,
    autoDropEnabled: false,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 200, et: null, timestampMs: t0 });
  engine.markCharge();
  engine.addNote('Burner -');

  engine.pushReading({ bt: 150, et: null, timestampMs: t0 + 270_000 });
  engine.markDryEnd();

  engine.pushReading({ bt: 195, et: null, timestampMs: t0 + 480_000 });
  engine.markFcStart();

  engine.pushReading({ bt: 209, et: null, timestampMs: t0 + 600_000 });
  engine.markDrop();

  const finished = engine.getSnapshot();
  assert.equal(finished.state, 'FINISHED');
  assert.equal(finished.phases.dryPct, 45);
  assert.equal(finished.phases.midPct, 35);
  assert.equal(finished.phases.devPct, 20);
  assert.equal(finished.notes.length, 1);

  assert.equal(engine.undoLastEvent(), 'DROP');
  assert.equal(engine.getSnapshot().state, 'ROASTING');
  assert.equal(engine.getSnapshot().notes.length, 1);

  assert.equal(engine.undoLastEvent(), 'FC_START');
  assert.equal(engine.getSnapshot().dtrTarget, null);
  assert.equal(engine.getSnapshot().notes.length, 1);

  assert.equal(engine.undoLastEvent(), 'DRY_END');
  assert.equal(engine.getSnapshot().phases.midPct, null);
  assert.equal(engine.getSnapshot().notes.length, 1);

  assert.equal(engine.undoLastEvent(), 'CHARGE');
  assert.equal(engine.getSnapshot().state, 'IDLE');
  assert.equal(engine.getSnapshot().notes.length, 1);
});

// 4. CRASH detection post-FC
test('Detects CRASH when post-FC RoR drops sharply / falls below 1.5°C/min', () => {
  const engine = new RoastEngine({ rorWindowSec: 30, autoDropEnabled: false });
  const t0 = 1_700_000_000_000;

  let bt = 120;
  engine.pushReading({ bt, et: null, timestampMs: t0 });
  engine.markCharge();

  for (let s = 1; s <= 100; s += 1) {
    bt += 10 / 60;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  engine.markFcStart();

  let sawCrash = false;
  for (let s = 101; s <= 140; s += 1) {
    bt += 0.005;
    const snap = engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
    if (snap.anomaly === 'CRASH') {
      sawCrash = true;
    }
  }
  assert.equal(sawCrash, true, 'Expected CRASH anomaly after sharp post-FC RoR stall');
});

// 5. FLICK detection post-FC
test('Detects FLICK when post-FC RoR declines then rises >= 1.0°C/m for >= 15s', () => {
  const engine = new RoastEngine({ rorWindowSec: 30, autoDropEnabled: false });
  const t0 = 1_700_000_000_000;

  let bt = 150;
  engine.pushReading({ bt, et: null, timestampMs: t0 });
  engine.markCharge();

  for (let s = 1; s <= 80; s += 1) {
    bt += 9 / 60;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  engine.markFcStart();

  for (let s = 81; s <= 115; s += 1) {
    bt += 6 / 60;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }

  let sawFlick = false;
  for (let s = 116; s <= 170; s += 1) {
    const ratePerMin = 6 + Math.min(5, (s - 115) * 0.14);
    bt += ratePerMin / 60;
    const snap = engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
    if (snap.anomaly === 'FLICK') {
      sawFlick = true;
    }
  }
  assert.equal(sawFlick, true, 'Expected FLICK anomaly after sustained post-FC RoR rise');
});

// 6. getRoastSummary() completeness and valid JSON round-trip
test('getRoastSummary() returns valid JSON-serializable Stage 4 summary with 15s samples', () => {
  const engine = new RoastEngine({
    targetDtrPct: 18,
    rorWindowSec: 30,
    enableEt: false,
    autoEndDelaySec: 0,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engine.markCharge();
  for (let s = 1; s <= 90; s += 1) {
    engine.pushReading({
      bt: 150 + s * 0.5,
      et: null,
      timestampMs: t0 + s * 1000,
    });
  }
  engine.addNote('Airflow +');
  engine.markDryEnd();
  engine.markDrop();

  const summary = engine.getRoastSummary();
  const parsed = JSON.parse(JSON.stringify(summary));

  assert.equal(parsed.version, 'v0.4.0-stage4a');
  assert.equal(parsed.targetDtrPct, 18);
  assert.equal(parsed.enableEt, false);
  assert.equal(parsed.durationSec, 90);
  assert.ok(Array.isArray(parsed.events) && parsed.events.length >= 3);
  assert.ok(Array.isArray(parsed.notes) && parsed.notes.length === 1);
  assert.ok(Array.isArray(parsed.samples15s) && parsed.samples15s.length >= 6);
});

// 7. v0.3.1 Auto-Charge triggers + backdates to peak + replays intermediate buffer points
test('Auto-Charge triggers, backdates to peak BT, and replays intermediate samples', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: true,
    autoChargeMinPreheatC: 130,
    autoChargeDropC: 4.0,
    autoChargeWindowSec: 4,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 204.5, et: null, timestampMs: t0 });
  engine.pushReading({ bt: 205.8, et: null, timestampMs: t0 + 1000 }); // peak
  engine.pushReading({ bt: 203.9, et: null, timestampMs: t0 + 2000 }); // intermediate (-1.9°C)
  const snap = engine.pushReading({ bt: 200.9, et: null, timestampMs: t0 + 3000 }); // -4.9°C -> trigger

  assert.equal(snap.state, 'ROASTING');
  assert.ok(snap.lastAutoEvent && snap.lastAutoEvent.type === 'CHARGE');
  const charge = snap.events.find((e) => e.type === 'CHARGE');
  assert.ok(charge, 'Expected CHARGE event');
  assert.equal(charge.source, 'auto');
  assert.equal(charge.bt, 205.8);
  assert.equal(charge.timeSec, 0);
  assert.equal(snap.points.length, 3, 'Expected peak + intermediate + trigger points replayed');
  assert.equal(snap.points[0].bt, 205.8);
  assert.equal(snap.points[1].bt, 203.9);
  assert.equal(snap.points[2].bt, 200.9);
  assert.equal(snap.elapsedSec, 2);
});

// 8. v0.3.1 Auto-Charge ignores under-preheat or tiny noise drop
test('Auto-Charge does NOT trigger under min preheat or small noise drop', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: true,
    autoChargeMinPreheatC: 130,
    autoChargeDropC: 4.0,
    autoChargeWindowSec: 4,
  });
  const t0 = 1_700_000_000_000;

  // Under preheat (120°C -> 110°C)
  engine.pushReading({ bt: 120.0, et: null, timestampMs: t0 });
  const lowSnap = engine.pushReading({ bt: 110.0, et: null, timestampMs: t0 + 2000 });
  assert.equal(lowSnap.state, 'IDLE');

  // Above preheat, tiny noise drop (205°C -> 203°C)
  engine.pushReading({ bt: 205.0, et: null, timestampMs: t0 + 10_000 });
  const noiseSnap = engine.pushReading({ bt: 203.0, et: null, timestampMs: t0 + 12_000 });
  assert.equal(noiseSnap.state, 'IDLE');
});

// 9. v0.3.1 Auto-Dry End triggers ONLY after TP when rising past threshold
test('Auto-Dry End ignores drop before TP and triggers rising past threshold after TP', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDryEndEnabled: true,
    autoDryEndTempC: 150,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205.0, et: null, timestampMs: t0 });
  engine.markCharge();

  // Pass down through 150°C before TP -> must NOT trigger DRY_END
  for (let s = 1; s <= 20; s += 1) {
    const bt = 205 - s * 4;
    const snap = engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
    assert.equal(
      snap.events.find((e) => e.type === 'DRY_END'),
      undefined,
      'Must not trigger Auto-Dry End before TP',
    );
  }

  // Confirm TP around 102°C then rise past 150°C
  for (let s = 21; s <= 35; s += 1) {
    const bt = 102 + (s - 20) * 0.5;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  assert.ok(engine.getSnapshot().events.find((e) => e.type === 'TP'));

  let autoDe = null;
  for (let s = 36; s <= 120; s += 1) {
    const bt = 110 + (s - 35) * 0.8;
    const snap = engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
    if (snap.lastAutoEvent && snap.lastAutoEvent.type === 'DRY_END') {
      autoDe = snap.events.find((e) => e.type === 'DRY_END');
      break;
    }
  }
  assert.ok(autoDe, 'Expected Auto-Dry End to trigger after TP');
  assert.equal(autoDe.source, 'auto');
  assert.ok(autoDe.bt >= 150);
});

// 10. v0.3.1 undoLastEvent() suppresses auto re-trigger
test('undoLastEvent() suppresses immediate auto re-trigger for undone event', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDryEndEnabled: true,
    autoDryEndTempC: 150,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engine.markCharge();
  // Confirm TP
  for (let s = 1; s <= 12; s += 1) {
    engine.pushReading({ bt: 102 + (s > 6 ? (s - 6) * 0.6 : -s * 10), et: null, timestampMs: t0 + s * 1000 });
  }
  // Cross 150°C -> triggers Auto-DE
  engine.pushReading({ bt: 149, et: null, timestampMs: t0 + 20_000 });
  const triggered = engine.pushReading({ bt: 151, et: null, timestampMs: t0 + 21_000 });
  assert.ok(triggered.events.find((e) => e.type === 'DRY_END'));

  // Undo DE -> next rising reading above 150°C must NOT re-trigger DE
  assert.equal(engine.undoLastEvent(), 'DRY_END');
  const next = engine.pushReading({ bt: 152, et: null, timestampMs: t0 + 22_000 });
  assert.equal(next.events.find((e) => e.type === 'DRY_END'), undefined);
});

// 11. v0.3.1 FC Reminder vs optional Auto-FC Start
test('FC Reminder sets fcReminderActive without marking FC_START; autoFcEnabled marks FC_START', () => {
  const remEngine = new RoastEngine({
    autoChargeEnabled: false,
    autoFcReminderEnabled: true,
    autoFcReminderTempC: 193,
    autoFcEnabled: false,
  });
  const t0 = 1_700_000_000_000;
  remEngine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  remEngine.markCharge();
  for (let s = 1; s <= 15; s += 1) {
    const bt = s <= 6 ? 190 - s * 14 : 106 + (s - 6) * 0.9;
    remEngine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  remEngine.pushReading({ bt: 192.5, et: null, timestampMs: t0 + 20_000 });
  const remSnap = remEngine.pushReading({ bt: 193.5, et: null, timestampMs: t0 + 21_000 });
  assert.equal(remSnap.fcReminderActive, true);
  assert.equal(remSnap.fcReminderTriggeredThisSample, true);
  assert.equal(remSnap.events.find((e) => e.type === 'FC_START'), undefined);

  // Auto-FC enabled
  const autoEngine = new RoastEngine({
    autoChargeEnabled: false,
    autoFcEnabled: true,
    autoFcTempC: 195,
  });
  autoEngine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  autoEngine.markCharge();
  for (let s = 1; s <= 15; s += 1) {
    const bt = s <= 6 ? 190 - s * 14 : 106 + (s - 6) * 0.9;
    autoEngine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  autoEngine.pushReading({ bt: 194.2, et: null, timestampMs: t0 + 20_000 });
  const fcSnap = autoEngine.pushReading({ bt: 195.4, et: null, timestampMs: t0 + 21_000 });
  const fcEv = fcSnap.events.find((e) => e.type === 'FC_START');
  assert.ok(fcEv, 'Expected AUTO FC_START event');
  assert.equal(fcEv.source, 'auto');
  assert.equal(fcSnap.fcReminderActive, false);
});

// 12. v0.3.1 Auto-Drop backdates to peak + autoDropRequireFc blocks drop before FC
test('Auto-Drop respects autoDropRequireFc and backdates DROP/DTR to peak BT', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDropEnabled: true,
    autoDropRequireFc: true,
    autoDropMinSec: 180,
    autoDropDropC: 5.0,
    autoDropWindowSec: 3,
    autoEndDelaySec: 15,
    targetDtrPct: 20,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engine.markCharge();

  // Sharp drop at 200s WITHOUT FC_START -> must be blocked
  engine.pushReading({ bt: 190, et: null, timestampMs: t0 + 200_000 });
  const blocked = engine.pushReading({ bt: 182, et: null, timestampMs: t0 + 202_000 });
  assert.equal(blocked.state, 'ROASTING');

  // Mark FC at 480s, peak at 600s (209.2°C), dump drop by 602s (201.0°C)
  engine.pushReading({ bt: 195, et: null, timestampMs: t0 + 480_000 });
  engine.markFcStart();
  engine.pushReading({ bt: 209.2, et: null, timestampMs: t0 + 600_000 });
  engine.pushReading({ bt: 207.5, et: null, timestampMs: t0 + 601_000 });
  const dropSnap = engine.pushReading({ bt: 201.0, et: null, timestampMs: t0 + 602_000 });

  assert.equal(dropSnap.state, 'COOLING');
  const dropEv = dropSnap.events.find((e) => e.type === 'DROP');
  assert.ok(dropEv, 'Expected AUTO DROP');
  assert.equal(dropEv.source, 'auto');
  assert.equal(dropEv.timeSec, 600);
  assert.equal(dropEv.bt, 209.2);
  assert.equal(dropSnap.elapsedSec, 600, 'elapsedSec must lock at backdated peak DROP time');
  assert.equal(dropSnap.phases.devPct, 20, 'DTR% must lock to backdated peak DROP time');
});

// 13. v0.3.1 COOLING -> FINISHED after autoEndDelaySec, undo from COOLING, and undo after STOP guard
test('COOLING transitions to FINISHED after delay with locked DROP/DTR; safe undo from COOLING & STOP', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDropEnabled: false,
    autoEndDelaySec: 15,
    targetDtrPct: 20,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engine.markCharge();
  engine.pushReading({ bt: 195, et: null, timestampMs: t0 + 480_000 });
  engine.markFcStart();
  engine.pushReading({ bt: 209, et: null, timestampMs: t0 + 600_000 });
  engine.markDrop();

  // During COOLING: timer & DTR locked, cooling tail points keep growing
  const cool1 = engine.pushReading({ bt: 180, et: null, timestampMs: t0 + 610_000 });
  assert.equal(cool1.state, 'COOLING');
  assert.equal(cool1.elapsedSec, 600);
  assert.equal(cool1.phases.devPct, 20);
  assert.equal(cool1.coolingRemainingSec, 5);

  // Undo from COOLING returns to ROASTING
  assert.equal(engine.undoLastEvent(), 'DROP');
  assert.equal(engine.getSnapshot().state, 'ROASTING');

  // Drop again and let auto-end finish
  engine.pushReading({ bt: 208, et: null, timestampMs: t0 + 612_000 });
  engine.markDrop();
  const finSnap = engine.pushReading({ bt: 150, et: null, timestampMs: t0 + 627_000 });
  assert.equal(finSnap.state, 'FINISHED');
  assert.ok(finSnap.lastAutoEvent && finSnap.lastAutoEvent.type === 'COOL_END');
  assert.equal(finSnap.elapsedSec, 612);

  // Stop session and ensure undo does NOT reopen it
  engine.stopRoast();
  assert.equal(engine.undoLastEvent(), null);
  assert.equal(engine.getSnapshot().state, 'IDLE');
});

// 14. v0.4.0 exportSnapshot / restoreSnapshot for ROASTING state
test('exportSnapshot/restoreSnapshot restores ROASTING state, notes, suppressedAutoEvents, and autoEventSeq', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDryEndEnabled: true,
    autoDryEndTempC: 150,
    autoFcReminderEnabled: true,
    autoFcReminderTempC: 193,
    autoDropEnabled: false,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engine.markCharge();
  for (let s = 1; s <= 12; s += 1) {
    engine.pushReading({
      bt: 102 + (s > 6 ? (s - 6) * 0.6 : -s * 10),
      et: null,
      timestampMs: t0 + s * 1000,
    });
  }
  engine.addNote('Burner +');
  engine.pushReading({ bt: 149, et: null, timestampMs: t0 + 20_000 });
  engine.pushReading({ bt: 151, et: null, timestampMs: t0 + 21_000 }); // auto DE
  assert.equal(engine.undoLastEvent(), 'DRY_END'); // suppresses auto DE
  engine.pushReading({ bt: 192.5, et: null, timestampMs: t0 + 30_000 });
  engine.pushReading({ bt: 193.5, et: null, timestampMs: t0 + 31_000 }); // FC reminder

  const exported = JSON.parse(JSON.stringify(engine.exportSnapshot()));
  assert.equal(exported.state, 'ROASTING');
  assert.ok(exported.suppressedAutoEvents.includes('DRY_END'));
  assert.equal(exported.fcReminderActive, true);
  assert.ok(exported.autoEventSeq >= 1);

  const restoredEngine = new RoastEngine();
  const restoredSnap = restoredEngine.restoreSnapshot(exported);
  assert.equal(restoredSnap.state, 'ROASTING');
  assert.equal(restoredSnap.points.length, exported.points.length);
  assert.equal(restoredSnap.events.length, exported.events.length);
  assert.equal(restoredSnap.notes.length, 1);
  assert.equal(restoredSnap.notes[0].text, 'Burner +');
  assert.equal(restoredSnap.fcReminderActive, true);

  // Subsequent rising reading above 150°C must NOT re-trigger undone DRY_END
  const after = restoredEngine.pushReading({
    bt: 194.0,
    et: null,
    timestampMs: t0 + 32_000,
  });
  assert.equal(after.events.find((e) => e.type === 'DRY_END'), undefined);
});

// 15. v0.4.0 exportSnapshot / restoreSnapshot for COOLING state
test('exportSnapshot/restoreSnapshot restores COOLING state with coolingRemainingSec and finishes cleanly', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDropEnabled: false,
    autoEndDelaySec: 15,
    targetDtrPct: 20,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engine.markCharge();
  engine.pushReading({ bt: 195, et: null, timestampMs: t0 + 480_000 });
  engine.markFcStart();
  engine.pushReading({ bt: 209, et: null, timestampMs: t0 + 600_000 });
  engine.markDrop();
  engine.pushReading({ bt: 185, et: null, timestampMs: t0 + 608_000 }); // 7s remaining

  const exported = JSON.parse(JSON.stringify(engine.exportSnapshot()));
  assert.equal(exported.state, 'COOLING');
  assert.equal(exported.coolingRemainingSec, 7);
  assert.equal(exported.elapsedSec, 600);

  const restoredEngine = new RoastEngine();
  const restoredSnap = restoredEngine.restoreSnapshot(exported);
  assert.equal(restoredSnap.state, 'COOLING');
  assert.equal(restoredSnap.coolingRemainingSec, 7);
  assert.equal(restoredSnap.elapsedSec, 600);
  assert.equal(restoredSnap.phases.devPct, 20);
  assert.equal(restoredEngine.getFullPoints().length, exported.points.length);

  // Advance past remaining 7 seconds -> transitions to FINISHED with autoEventSeq > previous
  const finished = restoredEngine.pushReading({
    bt: 155,
    et: null,
    timestampMs: t0 + 615_000,
  });
  assert.equal(finished.state, 'FINISHED');
  assert.ok(finished.lastAutoEvent && finished.lastAutoEvent.type === 'COOL_END');
  assert.ok(finished.lastAutoEvent.id >= exported.autoEventSeq);
});

console.log(`\nAll ${passed} RoastEngine verification tests passed.`);
