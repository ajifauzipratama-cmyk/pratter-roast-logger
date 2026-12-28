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

  assert.equal(parsed.version, 'v0.5.2');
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

  // Mark FC at 480s, continuous 1 Hz climb into peak at 600s (209.2°C), dump drop by 602s (201.0°C)
  engine.pushReading({ bt: 195, et: null, timestampMs: t0 + 480_000 });
  engine.markFcStart();
  engine.pushReading({ bt: 208.6, et: null, timestampMs: t0 + 597_000 });
  engine.pushReading({ bt: 208.8, et: null, timestampMs: t0 + 598_000 });
  engine.pushReading({ bt: 209.0, et: null, timestampMs: t0 + 599_000 });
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

// 16. v0.4.1 FcPrediction returns etaFcSec, predictedFcSec === elapsedSec + etaFcSec, and targetFcTempC
test('FcPrediction returns consistent etaFcSec, predictedFcSec, and respects autoFcTempC when enabled', () => {
  const engineDefault = new RoastEngine({
    autoChargeEnabled: false,
    autoFcEnabled: false,
    rorWindowSec: 30,
  });
  const t0 = 1_700_000_000_000;
  engineDefault.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engineDefault.markCharge();
  // Confirm TP then climb steadily past 150°C at ~9°C/min
  for (let s = 1; s <= 15; s += 1) {
    const bt = s <= 6 ? 190 - s * 14 : 106 + (s - 6) * 0.9;
    engineDefault.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  let bt = 148;
  let lastSnap = null;
  for (let s = 16; s <= 65; s += 1) {
    bt += 9 / 60;
    lastSnap = engineDefault.pushReading({
      bt,
      et: null,
      timestampMs: t0 + s * 1000,
    });
  }
  assert.ok(lastSnap && lastSnap.fcPrediction, 'Expected active fcPrediction post-TP >= 150°C');
  const pred = lastSnap.fcPrediction;
  assert.equal(pred.targetFcTempC, 195);
  assert.ok(pred.etaFcSec > 0);
  assert.equal(pred.predictedFcSec, Math.round((lastSnap.elapsedSec + pred.etaFcSec) * 10) / 10);
  assert.equal(pred.points.length, 2);

  // When autoFcEnabled is true, targetFcTempC should follow autoFcTempC
  const engineCustom = new RoastEngine({
    autoChargeEnabled: false,
    autoFcEnabled: true,
    autoFcTempC: 198,
    rorWindowSec: 30,
  });
  engineCustom.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engineCustom.markCharge();
  for (let s = 1; s <= 15; s += 1) {
    const cbt = s <= 6 ? 190 - s * 14 : 106 + (s - 6) * 0.9;
    engineCustom.pushReading({ bt: cbt, et: null, timestampMs: t0 + s * 1000 });
  }
  let bt2 = 152;
  let snap2 = null;
  for (let s = 16; s <= 65; s += 1) {
    bt2 += 9 / 60;
    snap2 = engineCustom.pushReading({
      bt: bt2,
      et: null,
      timestampMs: t0 + s * 1000,
    });
  }
  assert.ok(snap2 && snap2.fcPrediction);
  assert.equal(snap2.fcPrediction.targetFcTempC, 198);
  assert.equal(
    snap2.fcPrediction.predictedFcSec,
    Math.round((snap2.elapsedSec + snap2.fcPrediction.etaFcSec) * 10) / 10,
  );
});

// 17. v0.4.1 Auto-Drop lookback finds true peak (211.4°C @ 09:57) on gradual dump slope & clears false CRASH
test('Auto-Drop peak lookback locks true peak (211.4°C @ 09:57) and clears false post-peak CRASH', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDropEnabled: true,
    autoDropRequireFc: true,
    autoDropMinSec: 180,
    autoDropDropC: 5.0,
    autoDropWindowSec: 3,
    autoDropPeakLookbackSec: 20,
    autoEndDelaySec: 15,
    targetDtrPct: 18,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engine.markCharge();
  // Quick TP confirmation
  for (let s = 1; s <= 15; s += 1) {
    const bt = s <= 6 ? 190 - s * 14 : 106 + (s - 6) * 0.9;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  // FC at 08:00 (480s)
  for (let s = 440; s <= 480; s += 1) {
    engine.pushReading({ bt: 189 + (s - 440) * 0.15, et: null, timestampMs: t0 + s * 1000 });
  }
  engine.markFcStart();

  // Steady climb to true peak 211.4°C at 09:57 (597s)
  for (let s = 560; s <= 597; s += 1) {
    const bt = 206.0 + ((s - 560) / 37) * 5.4;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }

  // Gradual slope after opening drum door (598..609s, drop < 5°C per 3s window)
  const slope = [
    [598, 211.1], [599, 210.7], [600, 210.2], [601, 209.6],
    [602, 208.9], [603, 208.1], [604, 207.2], [605, 206.2],
    [606, 205.1], [607, 204.0], [608, 202.8], [609, 201.4],
  ];
  for (const [s, bt] of slope) {
    const snap = engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
    assert.equal(snap.state, 'ROASTING', `Should not trigger yet at ${s}s (${bt}°C)`);
  }

  // Sharp drop >= 5°C in 3s window triggers at 612s (10:12)
  engine.pushReading({ bt: 199.8, et: null, timestampMs: t0 + 610_000 });
  engine.pushReading({ bt: 197.9, et: null, timestampMs: t0 + 611_000 });
  const dropSnap = engine.pushReading({ bt: 195.8, et: null, timestampMs: t0 + 612_000 });

  // Because DROP is backdated to 597s and 612 - 597 = 15s >= autoEndDelaySec (15s),
  // cooling delay has already elapsed so state transitions directly to FINISHED.
  assert.equal(dropSnap.state, 'FINISHED');
  const dropEv = dropSnap.events.find((e) => e.type === 'DROP');
  assert.ok(dropEv, 'Expected AUTO DROP event');
  assert.equal(dropEv.source, 'auto');
  assert.equal(dropEv.timeSec, 597, `Expected backdated DROP at 597s (09:57), got ${dropEv.timeSec}`);
  assert.equal(dropEv.bt, 211.4, `Expected backdated DROP at 211.4°C, got ${dropEv.bt}`);
  assert.equal(dropSnap.elapsedSec, 597);
  assert.equal(dropSnap.anomaly, null, 'False CRASH warning on dump slope must be cleared');
});

// 18. v0.4.1 DE prediction before TP (no negative RoR; baseline vs waiting; survives stop/new roast)
test('DE prediction before TP ignores negative RoR, uses baseline or waiting, and preserves baseline across stop/new roast', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDryEndEnabled: false,
    autoDryEndTempC: 150,
    rorWindowSec: 30,
  });
  const t0 = 1_700_000_000_000;

  // Without baseline -> waiting
  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engine.markCharge();
  let snap = engine.pushReading({ bt: 185, et: null, timestampMs: t0 + 15_000 });
  assert.equal(snap.dePredictionSource, 'waiting');
  assert.equal(snap.predictedDeSec, null);
  assert.equal(snap.etaDeSec, null);
  assert.equal(snap.dePredictionPoints.length, 0);

  // With baseline -> uses baselineDeSec without negative RoR extrapolation
  engine.setBaselineDeSec(249);
  engine.stopRoast(); // baselineDeSec MUST persist across stopRoast/resetForNewRoast
  engine.pushReading({ bt: 205, et: null, timestampMs: t0 + 100_000 });
  engine.markCharge();
  snap = engine.pushReading({ bt: 170, et: null, timestampMs: t0 + 120_000 }); // 20s elapsed, descending
  assert.equal(snap.dePredictionSource, 'baseline');
  assert.equal(snap.predictedDeSec, 249);
  assert.equal(snap.etaDeSec, 229);
  assert.equal(snap.targetDeTempC, 150);
  assert.equal(snap.dePredictionPoints.length, 0);
});

// 19. v0.4.1 DE prediction post-TP (15s + RoR>=2 guard, exact predictedDeSec, clean handoff to FC)
test('DE prediction post-TP activates RoR extrapolation after 15s and clears when BT >= targetDeTempC', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDryEndEnabled: false,
    autoDryEndTempC: 150,
    rorWindowSec: 30,
  });
  engine.setBaselineDeSec(250);
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engine.markCharge();
  // Confirm TP around s=6 (106°C)
  for (let s = 1; s <= 15; s += 1) {
    const bt = s <= 6 ? 190 - s * 14 : 106 + (s - 6) * 0.9;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  const tp = engine.getSnapshot().events.find((e) => e.type === 'TP');
  assert.ok(tp, 'Expected TP event');

  // < 15s after TP: should still fall back to baseline
  const earlyPostTp = engine.pushReading({
    bt: 116,
    et: null,
    timestampMs: t0 + (tp.timeSec + 10) * 1000,
  });
  assert.equal(earlyPostTp.dePredictionSource, 'baseline');

  // Climb past 15s post-TP with steady positive RoR (~12°C/min) while BT < 150°C
  let bt = 116;
  let rorSnap = null;
  for (let s = Math.ceil(tp.timeSec + 11); s <= Math.ceil(tp.timeSec + 45); s += 1) {
    bt += 12 / 60;
    rorSnap = engine.pushReading({
      bt,
      et: null,
      timestampMs: t0 + s * 1000,
    });
  }
  assert.ok(rorSnap);
  assert.equal(rorSnap.dePredictionSource, 'ror');
  assert.ok(rorSnap.etaDeSec !== null && rorSnap.etaDeSec > 0 && rorSnap.etaDeSec <= 900);
  assert.equal(
    rorSnap.predictedDeSec,
    Math.round((rorSnap.elapsedSec + rorSnap.etaDeSec) * 10) / 10,
  );
  assert.equal(rorSnap.dePredictionPoints.length, 2);
  assert.equal(rorSnap.fcPrediction, null);

  // Reach BT >= 150°C: DE prediction clears to null and FC prediction activates cleanly
  const fcHandoff = engine.pushReading({
    bt: 152.5,
    et: null,
    timestampMs: t0 + Math.ceil(tp.timeSec + 46) * 1000,
  });
  assert.equal(fcHandoff.dePredictionSource, null);
  assert.equal(fcHandoff.predictedDeSec, null);
  assert.equal(fcHandoff.etaDeSec, null);
  assert.ok(fcHandoff.fcPrediction, 'Expected FC prediction to take over once BT >= targetDeTempC');
  assert.equal(
    fcHandoff.fcPrediction.predictedFcSec,
    Math.round((fcHandoff.elapsedSec + fcHandoff.fcPrediction.etaFcSec) * 10) / 10,
  );
});

// 20. v0.4.2 Disconnect gap (15s): wall-clock timer advances, no false Auto-Drop, gapBefore marked, 15s grace suppresses CRASH/FLICK
test('Disconnect gap (15s) advances wall-clock timer, marks gapBefore, blocks false Auto-Drop and CRASH/FLICK during grace period', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDropEnabled: true,
    autoDropRequireFc: true,
    autoDropMinSec: 180,
    autoDropDropC: 5.0,
    autoDropWindowSec: 3,
    autoDropPeakLookbackSec: 20,
    autoEndDelaySec: 15,
    rorWindowSec: 30,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engine.markCharge();
  // Quick TP confirmation
  for (let s = 1; s <= 15; s += 1) {
    const bt = s <= 6 ? 190 - s * 14 : 106 + (s - 6) * 0.9;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  // Climb to FC at 480s
  for (let s = 440; s <= 480; s += 1) {
    engine.pushReading({ bt: 188 + (s - 440) * 0.175, et: null, timestampMs: t0 + s * 1000 });
  }
  engine.markFcStart();

  // Steady climb to 520s (~201°C)
  let btBeforeGap = 195;
  for (let s = 481; s <= 520; s += 1) {
    btBeforeGap += 9 / 60;
    engine.pushReading({ bt: btBeforeGap, et: null, timestampMs: t0 + s * 1000 });
  }
  const pointsBeforeGap = engine.getFullPoints().length;

  // Simulate 15s USB disconnect gap (no readings, NO 0°C injected)
  const wallSnap = engine.syncWallClock(t0 + 535_000);
  assert.equal(wallSnap.state, 'ROASTING');
  assert.equal(wallSnap.elapsedSec, 535);
  assert.equal(wallSnap.points.length, pointsBeforeGap);
  assert.equal(wallSnap.events.some((e) => e.type === 'DROP'), false);

  // Recovery sample arrives 15s later with a 7°C difference relative to pre-gap
  const recSnap = engine.pushReading({
    bt: btBeforeGap - 7.0,
    et: null,
    timestampMs: t0 + 535_000,
  });
  assert.equal(recSnap.state, 'ROASTING', 'Must NOT trigger false Auto-Drop on first recovery reading');
  assert.equal(recSnap.events.some((e) => e.type === 'DROP'), false);
  const recoveryPoint = recSnap.points[recSnap.points.length - 1];
  assert.equal(recoveryPoint.gapBefore, true, 'Recovery point must be flagged gapBefore=true');
  assert.equal(recSnap.anomaly, null, 'Grace period must suppress CRASH/FLICK on recovery');

  // Verify snapshot export/restore keeps post-gap tracking intact
  const exported = engine.exportSnapshot();
  assert.equal(exported.postGapStartTimeSec, 535);
  assert.equal(exported.recoveryGraceUntilTimeSec, 550);
  const restoredEngine = new RoastEngine();
  restoredEngine.restoreSnapshot(exported);
  const postRestore = restoredEngine.pushReading({
    bt: btBeforeGap - 7.5,
    et: null,
    timestampMs: t0 + 536_000,
  });
  assert.equal(postRestore.state, 'ROASTING', 'Must NOT compare pre-gap BT against post-gap BT within autoDropWindowSec');
  assert.equal(postRestore.anomaly, null, 'Grace period must remain active after snapshot restore');

  // Continue feeding low/flat readings inside grace period (s=537..549) -> CRASH/FLICK stays suppressed
  for (let s = 537; s <= 549; s += 1) {
    const graceSnap = restoredEngine.pushReading({
      bt: btBeforeGap - 7.5 + (s - 536) * 0.01,
      et: null,
      timestampMs: t0 + s * 1000,
    });
    assert.equal(graceSnap.anomaly, null, `Grace period should suppress anomaly at s=${s}`);
  }
});

// 21. v0.4.2 Manual DROP pressed while USB is disconnected uses wall-clock & last valid BT
test('Manual DROP while disconnected succeeds with wall-clock timeSec and last valid BT', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDropEnabled: true,
    autoEndDelaySec: 15,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engine.markCharge();
  engine.pushReading({ bt: 150.2, et: null, timestampMs: t0 + 240_000 });
  engine.markDryEnd();
  engine.pushReading({ bt: 195.0, et: null, timestampMs: t0 + 480_000 });
  engine.markFcStart();
  engine.pushReading({ bt: 208.4, et: null, timestampMs: t0 + 600_000 });

  // Cable disconnected for 12s before operator taps manual DROP
  const wallDuringDisconnect = engine.syncWallClock(t0 + 612_000);
  assert.equal(wallDuringDisconnect.elapsedSec, 612);
  assert.equal(wallDuringDisconnect.bt, 208.4);

  const ok = engine.markDrop(t0 + 612_000);
  assert.equal(ok, true);
  const afterDrop = engine.getSnapshot();
  assert.equal(afterDrop.state, 'COOLING');
  const dropEv = afterDrop.events.find((e) => e.type === 'DROP');
  assert.ok(dropEv);
  assert.equal(dropEv.source, 'manual');
  assert.equal(dropEv.timeSec, 612);
  assert.equal(dropEv.bt, 208.4);

  // Cooling finishes via wall-clock even with no further USB packets
  const finished = engine.syncWallClock(t0 + 627_000);
  assert.equal(finished.state, 'FINISHED');
  assert.equal(finished.coolingRemainingSec, 0);
  assert.equal(finished.lastAutoEvent?.type, 'COOL_END');
});

// 22. v0.5.0 BBP full lifecycle: starts at DROP, ignores 0°C, survives NEW ROAST, locks on next CHARGE with recoverySec
test('BBP starts at DROP with null min, ignores 0°C, survives NEW ROAST, and locks onto next CHARGE with recoverySec', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDropEnabled: false,
    autoEndDelaySec: 15,
  });
  const t0 = 1_700_000_000_000;

  // Before first DROP: no BBP
  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  assert.equal(engine.getSnapshot().activeBbp, null);
  engine.markCharge();
  assert.equal(engine.getSnapshot().lockedBbp, null);

  // STOP without DROP MUST NOT start BBP
  engine.pushReading({ bt: 150, et: null, timestampMs: t0 + 120_000 });
  engine.stopRoast();
  assert.equal(engine.getSnapshot().activeBbp, null);

  // Complete Batch 1 -> DROP at 600s (208.5°C) starts BBP
  engine.pushReading({ bt: 205, et: null, timestampMs: t0 + 200_000 });
  engine.markCharge();
  engine.pushReading({ bt: 208.5, et: null, timestampMs: t0 + 800_000 });
  engine.markDrop(t0 + 800_000);

  const dropSnap = engine.getSnapshot();
  assert.ok(dropSnap.activeBbp, 'DROP must start activeBbp');
  assert.equal(dropSnap.activeBbp.startTempC, 208.5);
  assert.equal(dropSnap.activeBbp.minTempC, null, 'minTempC must initialize to null at DROP');
  assert.equal(dropSnap.activeBbp.minTempAtSec, null);

  // Cooling readings update minTempC; 0°C reading MUST be ignored
  engine.pushReading({ bt: 0, et: null, timestampMs: t0 + 805_000 });
  assert.equal(engine.getSnapshot().activeBbp?.minTempC, null);
  engine.pushReading({ bt: 175.0, et: null, timestampMs: t0 + 810_000 });
  assert.equal(engine.getSnapshot().activeBbp?.minTempC, 175.0);
  assert.equal(engine.getSnapshot().activeBbp?.minTempAtSec, 10);

  // Finish cooling and press NEW ROAST -> BBP MUST stay alive!
  engine.pushReading({ bt: 162.4, et: null, timestampMs: t0 + 914_000 }); // +114s from DROP
  assert.equal(engine.getSnapshot().state, 'FINISHED');
  engine.resetForNewRoast();
  const idleBbp = engine.getSnapshot().activeBbp;
  assert.ok(idleBbp, 'activeBbp must persist across resetForNewRoast()');
  assert.equal(idleBbp.minTempC, 162.4);
  assert.equal(idleBbp.minTempAtSec, 114);

  // Wall-clock moving backward must NEVER make BBP durationSec negative or go backward
  const backwardSnap = engine.syncWallClock(t0 + 700_000);
  assert.equal(backwardSnap.activeBbp?.durationSec, 114);

  // Warm back up to 205.0°C at +252s (04:12) and CHARGE Batch 2 with reference metadata
  engine.setActiveReferenceMeta({
    referenceBatchId: 'ref_1',
    referenceBatchLabel: 'Ethiopia Ref',
    referenceChargeTempC: 206.0,
  });
  engine.pushReading({ bt: 205.0, et: null, timestampMs: t0 + 1_052_000 });
  assert.equal(engine.getSnapshot().activeBbp?.recoverySec, 138); // 252 - 114
  engine.markCharge();

  const b2Snap = engine.getSnapshot();
  assert.equal(b2Snap.activeBbp, null, 'CHARGE must clear activeBbp after locking');
  assert.deepEqual(b2Snap.lockedBbp, {
    durationSec: 252,
    startTempC: 208.5,
    minTempC: 162.4,
    minTempAtSec: 114,
    recoverySec: 138,
    chargeTempC: 205.0,
  });

  const summary = engine.getRoastSummary();
  assert.deepEqual(summary.bbp, b2Snap.lockedBbp);
  assert.equal(summary.referenceBatchId, 'ref_1');
  assert.equal(summary.referenceBatchLabel, 'Ethiopia Ref');
  assert.equal(summary.referenceChargeTempC, 206.0);
});

// 23. v0.5.0 BBP undo on DROP, clearBbp(), and 45-minute auto-expiration (> 2700s)
test('BBP clears on DROP undo, clearBbp(), and auto-expires after 2700s (45 min)', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDropEnabled: false,
    autoEndDelaySec: 0,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engine.markCharge();
  engine.pushReading({ bt: 208, et: null, timestampMs: t0 + 500_000 });
  engine.markDrop(t0 + 500_000);
  assert.ok(engine.getSnapshot().activeBbp);

  // Undo DROP clears activeBbp
  engine.undoLastEvent();
  assert.equal(engine.getSnapshot().state, 'ROASTING');
  assert.equal(engine.getSnapshot().activeBbp, null);

  // Re-DROP then clearBbp()
  engine.markDrop(t0 + 510_000);
  assert.ok(engine.getSnapshot().activeBbp);
  engine.clearBbp();
  assert.equal(engine.getSnapshot().activeBbp, null);

  // New batch -> DROP -> expire after > 2700s via syncWallClock
  engine.resetForNewRoast();
  engine.pushReading({ bt: 204, et: null, timestampMs: t0 + 600_000 });
  engine.markCharge();
  engine.pushReading({ bt: 207, et: null, timestampMs: t0 + 1_100_000 });
  engine.markDrop(t0 + 1_100_000);
  assert.ok(engine.getSnapshot().activeBbp);

  const withinLimit = engine.syncWallClock(t0 + 1_100_000 + 2700_000);
  assert.equal(withinLimit.activeBbp?.durationSec, 2700);
  const expired = engine.syncWallClock(t0 + 1_100_000 + 2701_000);
  assert.equal(expired.activeBbp, null, 'BBP must auto-expire past 45 minutes');
});

// 24. v0.5.1 Modulators: ROASTING only, anti-consecutive-duplicate per channel, undoLastModulator, snapshot export/restore, resetForNewRoast
test('logModulator enforces ROASTING guard, ignores consecutive duplicates per channel, undoes cleanly without touching roast events, persists in snapshot, and clears on resetForNewRoast', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDropEnabled: false,
    autoEndDelaySec: 0,
  });
  const t0 = 1_700_000_000_000;

  // Ignored while IDLE
  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  assert.equal(engine.logModulator('gas', 60), null);

  // Start roast
  engine.markCharge();
  const m1 = engine.logModulator('gas', 60);
  assert.ok(m1);
  assert.equal(m1.channel, 'gas');
  assert.equal(m1.value, 60);
  assert.equal(m1.timeSec, 0);

  // Consecutive duplicate on same channel is ignored
  assert.equal(engine.logModulator('gas', 60), null);

  // Different channel at same time is recorded
  const m2 = engine.logModulator('airflow', 50);
  assert.ok(m2);
  assert.equal(m2.channel, 'airflow');
  assert.equal(m2.value, 50);

  // Advance clock & log gas change (value 60 -> 40)
  engine.pushReading({ bt: 150, et: null, timestampMs: t0 + 120_000 });
  engine.markDryEnd();
  const m3 = engine.logModulator('gas', 40);
  assert.ok(m3);
  assert.equal(m3.timeSec, 120);

  // Snapshot export/restore keeps modulators and modSeq intact
  const snapExport = JSON.parse(JSON.stringify(engine.exportSnapshot()));
  assert.equal(snapExport.modulators.length, 3);
  const restored = new RoastEngine();
  const restoredSnap = restored.restoreSnapshot(snapExport);
  assert.equal(restoredSnap.modulators.length, 3);
  assert.deepEqual(restoredSnap.currentModulators, {
    gas: 40,
    airflow: 50,
    drum: null,
  });

  // Subsequent modulator after restore gets unique non-colliding ID
  const m4 = restored.logModulator('drum', 50);
  assert.ok(m4);
  assert.notEqual(m4.id, m3.id);

  // undoLastModulator removes ONLY last modulator and leaves DRY_END / CHARGE intact
  const undone = restored.undoLastModulator();
  assert.equal(undone?.id, m4.id);
  assert.equal(restored.getModulators().length, 3);
  assert.ok(restored.getSnapshot().events.find((e) => e.type === 'DRY_END'));
  assert.ok(restored.getSnapshot().events.find((e) => e.type === 'CHARGE'));

  // Disconnected wall-clock override works when nowMs is provided
  const m5 = restored.logModulator('gas', 20, t0 + 145_000);
  assert.ok(m5);
  assert.equal(m5.timeSec, 145);

  // Finish and resetForNewRoast clears modulators
  restored.markDrop(t0 + 150_000);
  assert.equal(restored.logModulator('gas', 0), null, 'Ignored when FINISHED');
  restored.resetForNewRoast();
  assert.equal(restored.getModulators().length, 0);
  assert.deepEqual(restored.getCurrentModulators(), {
    gas: null,
    airflow: null,
    drum: null,
  });
});

// 25. v0.5.2 Gradual-drop Auto-Drop fallback triggers post-FC when slow slope drops >= max(12, dropC*1.8) within lookback
test('Auto-Drop gradual fallback triggers on slow post-FC drop, backdates to true peak, clears CRASH, and sets ror=null', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDropEnabled: true,
    autoDropRequireFc: true,
    autoDropMinSec: 180,
    autoDropDropC: 6.0,
    autoDropWindowSec: 3,
    autoDropPeakLookbackSec: 20,
    autoEndDelaySec: 15,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engine.markCharge();
  // Confirm TP
  for (let s = 1; s <= 15; s += 1) {
    const bt = s <= 6 ? 190 - s * 14 : 106 + (s - 6) * 0.9;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  // FC at 480s
  for (let s = 440; s <= 480; s += 1) {
    engine.pushReading({ bt: 189 + (s - 440) * 0.15, et: null, timestampMs: t0 + s * 1000 });
  }
  engine.markFcStart();

  // Steady climb to true peak 210.0°C at 580s
  for (let s = 540; s <= 580; s += 1) {
    const bt = 204.0 + ((s - 540) / 40) * 6.0;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }

  // Slow gradual drop of ~1.7 °C/s: 3s drop is only ~5.1°C (< 6°C short-window threshold!),
  // so ONLY the gradual fallback (>= max(12, 6*1.8) = 12°C within 20s lookback) can catch it.
  let triggeredSnap = null;
  for (let i = 1; i <= 10; i += 1) {
    const bt = 210.0 - i * 1.7;
    const snap = engine.pushReading({ bt, et: null, timestampMs: t0 + (580 + i) * 1000 });
    if (snap.autoDroppedThisSample) {
      triggeredSnap = snap;
      break;
    }
  }

  assert.ok(triggeredSnap, 'Expected gradual-drop Auto-Drop fallback to trigger');
  const dropEv = triggeredSnap.events.find((e) => e.type === 'DROP');
  assert.ok(dropEv);
  assert.equal(dropEv.source, 'auto');
  assert.equal(dropEv.timeSec, 580);
  assert.equal(dropEv.bt, 210.0);
  assert.equal(triggeredSnap.anomaly, null, 'CRASH warning must be cleared on Auto-Drop');
  assert.equal(triggeredSnap.ror, null, 'Snapshot RoR must be null immediately after Auto-Drop');
});

// 26. v0.5.2 Gradual-drop Auto-Drop fallback MUST NOT cross gapBefore: true
test('Auto-Drop gradual fallback does NOT trigger falsely across gapBefore USB reconnect gap', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDropEnabled: true,
    autoDropRequireFc: true,
    autoDropMinSec: 180,
    autoDropDropC: 6.0,
    autoDropWindowSec: 3,
    autoDropPeakLookbackSec: 20,
    autoEndDelaySec: 15,
  });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205, et: null, timestampMs: t0 });
  engine.markCharge();
  for (let s = 1; s <= 15; s += 1) {
    const bt = s <= 6 ? 190 - s * 14 : 106 + (s - 6) * 0.9;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  for (let s = 440; s <= 480; s += 1) {
    engine.pushReading({ bt: 189 + (s - 440) * 0.15, et: null, timestampMs: t0 + s * 1000 });
  }
  engine.markFcStart();
  engine.pushReading({ bt: 208.0, et: null, timestampMs: t0 + 510_000 });

  // 15s disconnect gap followed by a huge -14°C jump across gap (must NOT trigger fallback!)
  const rec1 = engine.pushReading({ bt: 194.0, et: null, timestampMs: t0 + 525_000 });
  assert.equal(rec1.state, 'ROASTING');
  assert.equal(rec1.points[rec1.points.length - 1].gapBefore, true);
  // Even after waiting past autoDropWindowSec (5s later, still within 20s lookback of pre-gap 208°C),
  // effectiveMinSampleTime blocks comparing against pre-gap peak 208°C!
  for (let s = 526; s <= 530; s += 1) {
    const after = engine.pushReading({ bt: 194.0, et: null, timestampMs: t0 + s * 1000 });
    assert.equal(after.state, 'ROASTING', `Must not falsely Auto-Drop across gapBefore at s=${s}`);
    assert.equal(after.events.some((e) => e.type === 'DROP'), false);
  }
});

// 27. v0.5.2 Snapshot RoR resets to null on markDrop and stays null during COOLING/FINISHED/NEW ROAST
test('snapshot.ror is null on manual markDrop and throughout COOLING/FINISHED without freezing at stale RoR', () => {
  const engine = new RoastEngine({
    autoChargeEnabled: false,
    autoDropEnabled: false,
    autoEndDelaySec: 15,
  });
  const t0 = 1_700_000_000_000;

  let bt = 150;
  engine.pushReading({ bt, et: null, timestampMs: t0 });
  engine.markCharge();
  for (let s = 1; s <= 60; s += 1) {
    bt += 10 / 60;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  const beforeDrop = engine.getSnapshot();
  assert.ok(beforeDrop.ror !== null && beforeDrop.ror > 0, 'Expected live positive RoR before DROP');

  assert.equal(engine.markDrop(t0 + 60_000), true);
  const rightAfterDrop = engine.getSnapshot();
  assert.equal(rightAfterDrop.state, 'COOLING');
  assert.equal(rightAfterDrop.ror, null, 'snapshot.ror must reset to null immediately on DROP');
  assert.equal(rightAfterDrop.anomaly, null, 'anomaly must clear on DROP');

  // Cooling reading (ror: null) keeps snapshot.ror === null
  const coolingSnap = engine.pushReading({ bt: 140, et: null, timestampMs: t0 + 65_000 });
  assert.equal(coolingSnap.state, 'COOLING');
  assert.equal(coolingSnap.ror, null);

  // Finished reading keeps snapshot.ror === null
  const finSnap = engine.pushReading({ bt: 120, et: null, timestampMs: t0 + 80_000 });
  assert.equal(finSnap.state, 'FINISHED');
  assert.equal(finSnap.ror, null);

  // NEW ROAST back to IDLE stays clean (null)
  engine.resetForNewRoast();
  assert.equal(engine.getSnapshot().ror, null);
});

console.log(`\nAll ${passed} RoastEngine verification tests passed.`);
