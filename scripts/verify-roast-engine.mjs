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
  const engine = new RoastEngine({ targetDtrPct: 20, rorWindowSec: 30 });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205.0, et: null, timestampMs: t0 });
  assert.equal(engine.markCharge(), true);

  // Advance to 480s (8:00) at 195°C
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
  const engine = new RoastEngine({ rorWindowSec: 30 });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 205.0, et: null, timestampMs: t0 });
  assert.equal(engine.markCharge(), true);

  // Drop down with a brief +0.3°C noise bump at t=30s (must NOT trigger TP)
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

  // Real climb from true minimum ~102°C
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
  const engine = new RoastEngine({ targetDtrPct: 20 });
  const t0 = 1_700_000_000_000;

  engine.pushReading({ bt: 200, et: null, timestampMs: t0 });
  engine.markCharge();
  engine.addNote('Burner -');

  // Dry End at 270s (45% of 600s)
  engine.pushReading({ bt: 150, et: null, timestampMs: t0 + 270_000 });
  engine.markDryEnd();

  // FC Start at 480s (MID = 210s = 35% of 600s)
  engine.pushReading({ bt: 195, et: null, timestampMs: t0 + 480_000 });
  engine.markFcStart();

  // Drop at 600s (DEV = 120s = 20% of 600s)
  engine.pushReading({ bt: 209, et: null, timestampMs: t0 + 600_000 });
  engine.markDrop();

  const finished = engine.getSnapshot();
  assert.equal(finished.state, 'FINISHED');
  assert.equal(finished.phases.dryPct, 45);
  assert.equal(finished.phases.midPct, 35);
  assert.equal(finished.phases.devPct, 20);
  assert.equal(finished.notes.length, 1);

  // Undo DROP -> back to ROASTING
  assert.equal(engine.undoLastEvent(), 'DROP');
  assert.equal(engine.getSnapshot().state, 'ROASTING');
  assert.equal(engine.getSnapshot().notes.length, 1);

  // Undo FC_START -> clears dtrTarget
  assert.equal(engine.undoLastEvent(), 'FC_START');
  assert.equal(engine.getSnapshot().dtrTarget, null);
  assert.equal(engine.getSnapshot().notes.length, 1);

  // Undo DRY_END -> clears midPct
  assert.equal(engine.undoLastEvent(), 'DRY_END');
  assert.equal(engine.getSnapshot().phases.midPct, null);
  assert.equal(engine.getSnapshot().notes.length, 1);

  // Undo CHARGE -> back to IDLE while notes remain intact
  assert.equal(engine.undoLastEvent(), 'CHARGE');
  assert.equal(engine.getSnapshot().state, 'IDLE');
  assert.equal(engine.getSnapshot().notes.length, 1);
});

// 4. CRASH detection post-FC
test('Detects CRASH when post-FC RoR drops sharply / falls below 1.5°C/min', () => {
  const engine = new RoastEngine({ rorWindowSec: 30 });
  const t0 = 1_700_000_000_000;

  let bt = 120;
  engine.pushReading({ bt, et: null, timestampMs: t0 });
  engine.markCharge();

  // Steady climb at 10°C/min (~0.1667°C/s) up to t=100s
  for (let s = 1; s <= 100; s += 1) {
    bt += 10 / 60;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  engine.markFcStart();

  // Stall burner completely after FC -> RoR plunges below 1.5°C/min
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
  const engine = new RoastEngine({ rorWindowSec: 30 });
  const t0 = 1_700_000_000_000;

  let bt = 150;
  engine.pushReading({ bt, et: null, timestampMs: t0 });
  engine.markCharge();

  // Warmup climb at ~9°C/min up to t=80s
  for (let s = 1; s <= 80; s += 1) {
    bt += 9 / 60;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }
  engine.markFcStart();

  // Mild decline from 9°C/m down toward 6°C/m over 30s
  for (let s = 81; s <= 115; s += 1) {
    bt += 6 / 60;
    engine.pushReading({ bt, et: null, timestampMs: t0 + s * 1000 });
  }

  // Sustained flick upward to ~11°C/m for 55s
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
  const engine = new RoastEngine({ targetDtrPct: 18, rorWindowSec: 30, enableEt: false });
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

  assert.equal(parsed.version, 'v0.3.0-stage3');
  assert.equal(parsed.targetDtrPct, 18);
  assert.equal(parsed.enableEt, false);
  assert.equal(parsed.durationSec, 90);
  assert.ok(Array.isArray(parsed.events) && parsed.events.length >= 3);
  assert.ok(Array.isArray(parsed.notes) && parsed.notes.length === 1);
  assert.ok(Array.isArray(parsed.samples15s) && parsed.samples15s.length >= 6);
});

console.log(`\nAll ${passed} RoastEngine verification tests passed.`);
