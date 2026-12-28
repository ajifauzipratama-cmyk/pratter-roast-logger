import assert from 'node:assert/strict';
import {
  buildModulatorStepSeries,
  calculatePhaseAvgRor,
  calculatePhaseDurations,
  calculateWeightLossPct,
  computeReferenceDeviation,
  createDefaultBatchMetadata,
  estimateReferenceTimeAtBt,
  generateNextBatchCode,
  interpolateReferenceBtAt,
} from '../src/core/batchMath.ts';
import {
  buildAllBatchesJson,
  buildBatchCsv,
  buildBatchFilename,
  buildBatchJson,
  escapeCsvCell,
  formatMmSs,
  parseBackupJson,
  truncatePointsAtDrop,
} from '../src/core/exportFormatters.ts';
import {
  DEFAULT_MODULATOR_PRESETS,
  getPresetConfig,
  sanitizeConfig,
  sanitizeSlaveId,
} from '../src/core/profiles.ts';

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

function makeSampleBatch(overrides = {}) {
  const base = {
    id: 'batch_test_1',
    schemaVersion: 1,
    appVersion: 'v0.5.3',
    createdAtIso: '2026-12-26T08:30:00.000Z',
    updatedAtIso: '2026-12-26T08:45:00.000Z',
    sourceMode: 'LIVE',
    meta: {
      ...createDefaultBatchMetadata('20261226-01', 'Generic Modbus RTU (PID)'),
      beanName: 'Ethiopia, "Heirloom"',
      originProcess: 'Washed',
      greenWeightG: 1000,
      roastedWeightG: 855,
      weightLossPct: 14.5,
      roastLevel: 'Light-Medium',
      rating: 4,
      cuppingNotes: 'Floral, citrus\nClean finish "sweet"',
    },
    summary: {
      version: 'v0.5.3',
      exportedAtIso: '2026-12-26T08:45:00.000Z',
      targetDtrPct: 18,
      rorWindowSec: 30,
      enableEt: false,
      durationSec: 600,
      events: [
        { type: 'CHARGE', label: 'CHARGE', timeSec: 0, bt: 205.0, et: null, source: 'auto' },
        { type: 'TP', label: 'TP', timeSec: 80, bt: 102.4, et: null, source: 'auto', auto: true },
        { type: 'DRY_END', label: 'DE', timeSec: 270, bt: 150.1, et: null, source: 'manual' },
        { type: 'FC_START', label: 'FC', timeSec: 480, bt: 195.2, et: null, source: 'manual' },
        { type: 'DROP', label: 'DROP', timeSec: 600, bt: 209.0, et: null, source: 'manual' },
      ],
      phases: {
        drySec: 270,
        midSec: 210,
        devSec: 120,
        dryPct: 45,
        midPct: 35,
        devPct: 20,
      },
      notes: [
        { id: 'n1', timeSec: 120, bt: 120.5, text: 'Burner +, "keep steady"' },
      ],
      samples15s: [],
    },
    points: [
      { timeSec: 0, bt: 205.0, et: null, ror: null },
      { timeSec: 80, bt: 102.4, et: null, ror: 2.1 },
      { timeSec: 120, bt: 120.5, et: null, ror: 11.4 },
      { timeSec: 600, bt: 209.0, et: null, ror: 6.2 },
    ],
  };
  return { ...base, ...overrides };
}

test('calculateWeightLossPct handles normal, invalid, <=0, and roasted > green', () => {
  assert.equal(calculateWeightLossPct(1000, 855), 14.5);
  assert.equal(calculateWeightLossPct(500, 425), 15);
  assert.equal(calculateWeightLossPct(1000, 1000), 0);
  assert.equal(calculateWeightLossPct(0, 100), null);
  assert.equal(calculateWeightLossPct(100, 0), null);
  assert.equal(calculateWeightLossPct(-100, 80), null);
  assert.equal(calculateWeightLossPct(800, 850), null);
  assert.equal(calculateWeightLossPct(null, 850), null);
  assert.equal(calculateWeightLossPct(1000, undefined), null);
  assert.equal(calculateWeightLossPct(Number.NaN, 800), null);
});

test('generateNextBatchCode increments per date and resets on different date', () => {
  const dec26 = new Date(2026, 11, 26); // local 2026-12-26
  const dec27 = new Date(2026, 11, 27); // local 2026-12-27

  assert.equal(generateNextBatchCode(dec26, []), '20261226-01');
  assert.equal(
    generateNextBatchCode(dec26, ['20261226-01', '20261226-02', '20261225-09']),
    '20261226-03',
  );
  assert.equal(
    generateNextBatchCode(dec26, ['20261226-01', '20261226-invalid']),
    '20261226-02',
  );
  assert.equal(
    generateNextBatchCode(dec27, ['20261226-01', '20261226-02']),
    '20261227-01',
  );
});

test('escapeCsvCell and buildBatchFilename handle special characters safely', () => {
  assert.equal(escapeCsvCell('plain'), 'plain');
  assert.equal(escapeCsvCell('a,b'), '"a,b"');
  assert.equal(escapeCsvCell('say "hi"'), '"say ""hi"""');
  assert.equal(escapeCsvCell('line1\nline2'), '"line1\nline2"');
  assert.equal(escapeCsvCell(null), '');
  assert.equal(formatMmSs(600), '10:00');
  assert.equal(
    buildBatchFilename(makeSampleBatch(), 'csv'),
    'roast_20261226-01_ethiopia_heirloom.csv',
  );
});

test('buildBatchCsv emits metadata headers, data rows, and RFC 4180 escaping', () => {
  const batch = makeSampleBatch({
    referenceBatchLabel: 'Ethiopia Ref',
    bbp: {
      durationSec: 252,
      startTempC: 208.5,
      minTempC: 162.4,
      minTempAtSec: 114,
      recoverySec: 138,
      chargeTempC: 205.0,
    },
  });
  const csv = buildBatchCsv(batch);

  assert.ok(csv.includes('Batch Code,20261226-01'));
  assert.ok(csv.includes('Bean,"Ethiopia, ""Heirloom"""'));
  assert.ok(csv.includes('Cupping Notes,"Floral, citrus\nClean finish ""sweet"""'));
  assert.ok(csv.includes('Weight Loss (%),14.5'));
  assert.ok(csv.includes('DTR (%),20'));
  assert.ok(csv.includes('Reference,Ethiopia Ref'));
  assert.ok(csv.includes('BBP,04:12 | Min 162.4C | Recovery 02:18'));
  assert.ok(csv.includes('time_sec,time_mmss,bt_c,et_c,ror_c_min,event,note'));
  assert.ok(csv.includes('0.0,00:00,205.0,,,CHARGE*,'));
  assert.ok(csv.includes('80.0,01:20,102.4,,2.1,TP*,'));
  assert.ok(csv.includes('120.0,02:00,120.5,,11.4,,"Burner +, ""keep steady"""'));
  assert.ok(csv.includes('600.0,10:00,209.0,,6.2,DROP,'));
});

test('buildBatchJson and buildAllBatchesJson produce valid schemaVersion=1 JSON', () => {
  const b1 = makeSampleBatch();
  const singleParsed = JSON.parse(buildBatchJson(b1));
  assert.equal(singleParsed.schemaVersion, 1);
  assert.equal(singleParsed.appVersion, 'v0.5.3');
  assert.equal(singleParsed.meta.weightLossPct, 14.5);
  assert.equal(singleParsed.points.length, 4);

  const backupParsed = JSON.parse(
    buildAllBatchesJson([b1], '2026-12-26T09:00:00.000Z'),
  );
  assert.equal(backupParsed.exportType, 'full_backup');
  assert.equal(backupParsed.schemaVersion, 1);
  assert.equal(backupParsed.appVersion, 'v0.5.3');
  assert.equal(backupParsed.exportedAtIso, '2026-12-26T09:00:00.000Z');
  assert.equal(backupParsed.batchCount, 1);
  assert.equal(backupParsed.batches[0].id, b1.id);
});

test('calculatePhaseDurations computes delta seconds and supports live currentTimeSec & null fallback', () => {
  const done = calculatePhaseDurations({
    events: [
      { type: 'CHARGE', label: 'CHARGE', timeSec: 0, bt: 208.0, et: null },
      { type: 'TP', label: 'TP', timeSec: 78, bt: 108.8, et: null },
      { type: 'DRY_END', label: 'DE', timeSec: 240, bt: 150.3, et: null },
      { type: 'FC_START', label: 'FC', timeSec: 512, bt: 195.0, et: null },
      { type: 'DROP', label: 'DROP', timeSec: 624, bt: 210.7, et: null },
    ],
  });
  assert.deepEqual(done, {
    chgToTpSec: 78,
    tpToDeSec: 162,
    drySec: 240,
    midSec: 272,
    devSec: 112,
  });

  const live = calculatePhaseDurations(
    {
      events: [
        { type: 'CHARGE', label: 'CHARGE', timeSec: 0, bt: 208.0, et: null },
        { type: 'TP', label: 'TP', timeSec: 80, bt: 105.0, et: null },
      ],
    },
    140,
  );
  assert.deepEqual(live, {
    chgToTpSec: 80,
    tpToDeSec: 60,
    drySec: 140,
    midSec: null,
    devSec: null,
  });

  const empty = calculatePhaseDurations({ events: [] });
  assert.deepEqual(empty, {
    chgToTpSec: null,
    tpToDeSec: null,
    drySec: null,
    midSec: null,
    devSec: null,
  });
});

test('calculatePhaseAvgRor computes TP->DE, DE->FC, and FC->DROP average RoR (15.4, 9.9, 8.4) and live currentPoint', () => {
  const result = calculatePhaseAvgRor({
    events: [
      { type: 'CHARGE', label: 'CHARGE', timeSec: 0, bt: 208.0, et: null },
      { type: 'TP', label: 'TP', timeSec: 78, bt: 108.8, et: null },
      { type: 'DRY_END', label: 'DE', timeSec: 240, bt: 150.3, et: null },
      { type: 'FC_START', label: 'FC', timeSec: 512, bt: 195.0, et: null },
      { type: 'DROP', label: 'DROP', timeSec: 624, bt: 210.7, et: null },
    ],
  });
  assert.deepEqual(result, { dry: 15.4, mid: 9.9, dev: 8.4 });

  // Live currentPoint when DE is not yet marked
  const live = calculatePhaseAvgRor(
    {
      events: [
        { type: 'CHARGE', label: 'CHARGE', timeSec: 0, bt: 208.0, et: null },
        { type: 'TP', label: 'TP', timeSec: 80, bt: 105.0, et: null },
      ],
    },
    { timeSec: 140, bt: 120.0 },
  );
  assert.deepEqual(live, { dry: 15, mid: null, dev: null });
});

test('calculatePhaseAvgRor returns null safely for missing events or non-positive durations', () => {
  const missing = calculatePhaseAvgRor({
    events: [
      { type: 'CHARGE', label: 'CHARGE', timeSec: 0, bt: 205, et: null },
      { type: 'DRY_END', label: 'DE', timeSec: 240, bt: 150, et: null },
    ],
  });
  assert.deepEqual(missing, { dry: null, mid: null, dev: null });

  const zeroDur = calculatePhaseAvgRor({
    events: [
      { type: 'TP', label: 'TP', timeSec: 80, bt: 105, et: null },
      { type: 'DRY_END', label: 'DE', timeSec: 80, bt: 150, et: null },
      { type: 'FC_START', label: 'FC', timeSec: 200, bt: 195, et: null },
      { type: 'DROP', label: 'DROP', timeSec: 190, bt: 205, et: null },
    ],
  });
  assert.deepEqual(zeroDur, { dry: null, mid: 22.5, dev: null });
});

// v0.5.0 Reference Curve math tests
test('interpolateReferenceBtAt handles linear interpolation, out-of-range, exact gap point, and gap span', () => {
  const pts = [
    { timeSec: 0, bt: 205.0, et: null, ror: null },
    { timeSec: 60, bt: 120.0, et: null, ror: null },
    { timeSec: 100, bt: 140.0, et: null, ror: 12.0 },
    { timeSec: 120, bt: 150.0, et: null, ror: 10.0, gapBefore: true },
    { timeSec: 140, bt: 160.0, et: null, ror: 10.0 },
  ];

  // Exact linear interpolation
  assert.equal(interpolateReferenceBtAt(pts, 80), 130);
  // Out of range
  assert.equal(interpolateReferenceBtAt(pts, -1), null);
  assert.equal(interpolateReferenceBtAt(pts, 150), null);
  // Strictly inside gapBefore segment => null
  assert.equal(interpolateReferenceBtAt(pts, 110), null);
  // Exact match on a point with gapBefore: true => returns its BT
  assert.equal(interpolateReferenceBtAt(pts, 120), 150);
  // Valid segment after gap
  assert.equal(interpolateReferenceBtAt(pts, 130), 155);
});

test('estimateReferenceTimeAtBt & computeReferenceDeviation ignore pre-TP drop, flat segments, and gaps', () => {
  const pts = [
    { timeSec: 0, bt: 205.0, et: null, ror: null }, // Descending pre-TP (must be ignored!)
    { timeSec: 40, bt: 150.0, et: null, ror: null }, // Descending pre-TP (must be ignored!)
    { timeSec: 80, bt: 100.0, et: null, ror: null }, // TP at 80s
    { timeSec: 100, bt: 110.0, et: null, ror: 10.0 },
    { timeSec: 110, bt: 110.0, et: null, ror: 0.0 }, // Flat segment (no division by zero!)
    { timeSec: 130, bt: 130.0, et: null, ror: 12.0, gapBefore: true }, // Gap crossing skipped
    { timeSec: 150, bt: 150.0, et: null, ror: 12.0 },
    { timeSec: 170, bt: 170.0, et: null, ror: 12.0 },
  ];

  // Missing refTpTimeSec => null
  assert.equal(estimateReferenceTimeAtBt(pts, 150, null, 170), null);
  // Inside gap rising segment (110..130) => null (never cross gapBefore)
  assert.equal(estimateReferenceTimeAtBt(pts, 120, 80, 170), null);
  // Flat segment exact match => returns p1.timeSec without NaN/div0
  assert.equal(estimateReferenceTimeAtBt(pts, 110, 80, 170), 100);
  // Normal post-TP rising crossing ignores pre-TP 150°C at 40s!
  assert.equal(estimateReferenceTimeAtBt(pts, 150, 80, 170), 150);
  assert.equal(estimateReferenceTimeAtBt(pts, 160, 80, 170), 160);

  // Pre-TP live: deltaBtC computed, deltaTimeSec MUST be null
  const preTpDev = computeReferenceDeviation({
    elapsedSec: 40,
    liveBt: 151.4,
    hasTp: false,
    refPoints: pts,
    refTpTimeSec: 80,
    refDropTimeSec: 170,
  });
  assert.deepEqual(preTpDev, { deltaBtC: 1.4, deltaTimeSec: null });

  // Faster than reference: live reaches 160°C at 154s (ref reaches 160°C at 160s) => deltaTimeSec = -6
  const fasterDev = computeReferenceDeviation({
    elapsedSec: 154,
    liveBt: 160.0,
    hasTp: true,
    refPoints: pts,
    refTpTimeSec: 80,
    refDropTimeSec: 170,
  });
  assert.deepEqual(fasterDev, { deltaBtC: 6.0, deltaTimeSec: -6 });

  // Slower than reference: live reaches 150°C at 158s (ref reaches 150°C at 150s) => deltaTimeSec = +8
  const slowerDev = computeReferenceDeviation({
    elapsedSec: 158,
    liveBt: 150.0,
    hasTp: true,
    refPoints: pts,
    refTpTimeSec: 80,
    refDropTimeSec: 170,
  });
  assert.deepEqual(slowerDev, { deltaBtC: -8.0, deltaTimeSec: 8 });
});

// v0.5.1 Modulator step series & Backup JSON restore parser tests
test('buildModulatorStepSeries filters by channel, sorts stably, and extends horizontally to endTimeSec', () => {
  const mods = [
    { id: 'm1', channel: 'gas', value: 60, timeSec: 120, timestampMs: 120_000 },
    { id: 'm2', channel: 'airflow', value: 50, timeSec: 60, timestampMs: 60_000 },
    { id: 'm3', channel: 'gas', value: 80, timeSec: 0, timestampMs: 0 },
    { id: 'm4', channel: 'gas', value: 40, timeSec: 300, timestampMs: 300_000 },
  ];

  assert.deepEqual(buildModulatorStepSeries(mods, 'gas', 600), [
    { x: 0, y: 80 },
    { x: 120, y: 60 },
    { x: 300, y: 40 },
    { x: 600, y: 40 },
  ]);

  assert.deepEqual(buildModulatorStepSeries(mods, 'airflow', 400), [
    { x: 60, y: 50 },
    { x: 400, y: 50 },
  ]);

  // Empty channel returns []
  assert.deepEqual(buildModulatorStepSeries(mods, 'drum', 600), []);
  // When endTimeSec <= last.x, do NOT append extra backward point
  assert.deepEqual(buildModulatorStepSeries(mods, 'gas', 200), [
    { x: 0, y: 80 },
    { x: 120, y: 60 },
    { x: 300, y: 40 },
  ]);
});

test('parseBackupJson accepts full_backup wrapper, legacy v0.4.x, root arrays, deduplicates internal IDs, counts invalid entries, and rejects bad JSON', () => {
  const v051Batch = makeSampleBatch({
    id: 'b_v051',
    modulators: [
      { id: 'm1', channel: 'gas', value: 60, timeSec: 10, timestampMs: 10_000 },
    ],
  });
  const legacyV04xBatch = {
    id: 'b_legacy_04',
    createdAtIso: '2026-12-20T05:00:00.000Z',
    sourceMode: 'LIVE',
    meta: { batchCode: '20261220-01', beanName: 'Legacy Bean' },
    // Intentionally omit summary.phases & samples15s to verify safe normalization
    summary: { events: [], durationSec: 500 },
    points: [
      { timeSec: 0, bt: 200, et: null, ror: null },
      { timeSec: 500, bt: 208, et: null, ror: 5.5 },
    ],
  };

  // Wrapper format with duplicate ID + 1 invalid object
  const wrapper = JSON.stringify({
    exportType: 'full_backup',
    schemaVersion: 1,
    batches: [v051Batch, { ...v051Batch }, legacyV04xBatch, { bad: true }],
  });
  const res1 = parseBackupJson(wrapper);
  assert.equal(res1.totalInFile, 4);
  assert.equal(res1.batches.length, 2);
  assert.equal(res1.internalDuplicateCount, 1);
  assert.equal(res1.invalidCount, 1);
  assert.equal(res1.batches[0].modulators?.length, 1);
  assert.equal(res1.batches[1].summary.phases.devPct, null);
  assert.equal(res1.batches[1].summary.notes.length, 0);
  assert.equal(res1.batches[1].meta.beanName, 'Legacy Bean');

  // Root array format
  const rootArr = JSON.stringify([v051Batch]);
  const res2 = parseBackupJson(rootArr);
  assert.equal(res2.batches.length, 1);
  assert.equal(res2.internalDuplicateCount, 0);
  assert.equal(res2.invalidCount, 0);

  // Broken JSON / unknown structure must throw
  assert.throws(() => parseBackupJson('{not valid json'));
  assert.throws(() => parseBackupJson(JSON.stringify({ hello: 'world' })));
});

// v0.5.2 PNG plot truncation at DROP & config migration guards
test('truncatePointsAtDrop keeps points <= DROP.timeSec, strips cooling tail, and leaves original array intact', () => {
  const pts = [
    { timeSec: 0, bt: 205, et: null, ror: null },
    { timeSec: 590, bt: 209, et: null, ror: 5.2 },
    { timeSec: 600, bt: 210, et: null, ror: 4.8 },
    { timeSec: 605, bt: 185, et: null, ror: null },
    { timeSec: 615, bt: 150, et: null, ror: null },
  ];
  const withDrop = [
    { type: 'CHARGE', label: 'CHARGE', timeSec: 0, bt: 205, et: null },
    { type: 'DROP', label: 'DROP', timeSec: 600, bt: 210, et: null },
  ];
  const truncated = truncatePointsAtDrop(pts, withDrop);
  assert.equal(truncated.length, 3);
  assert.equal(truncated[2].timeSec, 600);
  assert.equal(pts.length, 5, 'Original points array must NOT be mutated');

  // Without DROP event, returns full shallow copy
  const noDrop = truncatePointsAtDrop(pts, [
    { type: 'CHARGE', label: 'CHARGE', timeSec: 0, bt: 205, et: null },
  ]);
  assert.equal(noDrop.length, 5);
  assert.notEqual(noDrop, pts);
});

test('sanitizeConfig preserves full default modulatorPresets & autoDropWindowSec=5 for legacy configs while honoring custom saved values', () => {
  const legacy = sanitizeConfig({ presetId: 'generic-modbus-pid' });
  assert.deepEqual(legacy.modulatorPresets, DEFAULT_MODULATOR_PRESETS);
  assert.equal(legacy.autoDropWindowSec, 5);

  const emptyPresets = sanitizeConfig({
    modulatorPresets: { gas: [], airflow: ['invalid'], drum: null },
  });
  assert.deepEqual(emptyPresets.modulatorPresets, DEFAULT_MODULATOR_PRESETS);

  const customSaved = sanitizeConfig({
    autoDropWindowSec: 3,
    modulatorPresets: { gas: [10, 50, 90], airflow: [25, 75], drum: [45, 55] },
  });
  assert.equal(customSaved.autoDropWindowSec, 3);
  assert.deepEqual(customSaved.modulatorPresets, {
    gas: [10, 50, 90],
    airflow: [25, 75],
    drum: [45, 55],
  });
});

// v0.5.3 strict slaveId validation & backward-compatible etSlaveId fallback
test('sanitizeSlaveId and sanitizeConfig enforce integer 1..247, reject invalid types, and fall back etSlaveId to btSlaveId', () => {
  // Direct strict checks
  assert.equal(sanitizeSlaveId(1, 9), 1);
  assert.equal(sanitizeSlaveId(247, 9), 247);
  assert.equal(sanitizeSlaveId('2', 9), 2);
  assert.equal(sanitizeSlaveId(' 15 ', 9), 15);
  for (const invalid of [
    0,
    -1,
    248,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '',
    '   ',
    '2a',
    '1.5',
    '-2',
    '0',
    '248',
    true,
    false,
    null,
    undefined,
    {},
    [],
  ]) {
    assert.equal(
      sanitizeSlaveId(invalid, 7),
      7,
      `Expected ${String(invalid)} to fall back to 7`,
    );
  }

  // Legacy config missing etSlaveId falls back to sanitized btSlaveId
  const legacyNoEtSlave = sanitizeConfig({ presetId: 'custom', btSlaveId: 3 });
  assert.equal(legacyNoEtSlave.btSlaveId, 3);
  assert.equal(legacyNoEtSlave.etSlaveId, 3);

  // Invalid etSlaveId falls back to sanitized btSlaveId
  for (const badEt of [0, -5, 248, 1.5, Number.NaN, '', '  ', '2a', true, null]) {
    const cfg = sanitizeConfig({
      presetId: 'custom',
      btSlaveId: 4,
      etSlaveId: badEt,
    });
    assert.equal(cfg.btSlaveId, 4);
    assert.equal(cfg.etSlaveId, 4);
  }

  // Invalid btSlaveId falls back to base preset btSlaveId (1) and etSlaveId follows it when invalid
  const badBt = sanitizeConfig({
    presetId: 'custom',
    btSlaveId: 0,
    etSlaveId: 248,
  });
  assert.equal(badBt.btSlaveId, 1);
  assert.equal(badBt.etSlaveId, 1);

  // Valid separate etSlaveId preserved (both number and numeric string)
  const dualPid = sanitizeConfig({
    presetId: 'custom',
    btSlaveId: 1,
    etSlaveId: '2',
    enableEt: true,
  });
  assert.equal(dualPid.btSlaveId, 1);
  assert.equal(dualPid.etSlaveId, 2);

  // Presets remain intact
  const basicPreset = getPresetConfig('generic-modbus-pid');
  assert.equal(basicPreset.btSlaveId, 1);
  assert.equal(basicPreset.etSlaveId, 2);
});

console.log(`\nAll ${passed} Exporter & BatchMath verification tests passed.`);
