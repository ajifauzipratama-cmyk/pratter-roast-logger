import assert from 'node:assert/strict';
import {
  MAX_ALOG_FILE_BYTES,
  importAlogText,
} from '../src/core/alogImporter.ts';
import {
  buildAllBatchesJson,
  buildBatchCsv,
  buildBatchFilename,
  buildBatchJson,
  parseBackupJson,
} from '../src/core/exportFormatters.ts';
import {
  MAX_PY_LITERAL_DEPTH,
  parsePythonLiteral,
} from '../src/core/pyLiteralParser.ts';

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

// Helper to synthesize a clean-room Celsius curve (preheat -> CHARGE -> TP -> DE -> FC -> DROP -> cooling)
function buildSyntheticCurve({
  stepSec = 1,
  count = 60,
  chargeIdx = 5,
  tpOffset = 8,
  deOffset = 22,
  fcOffset = 38,
  dropOffset = 48,
  etPresent = true,
  fahrenheit = false,
  offsetFloat = 0.0,
} = {}) {
  const cToOut = (c) => (fahrenheit ? (c * 9) / 5 + 32 : c);
  const timex = [];
  const temp1 = [];
  const temp2 = [];

  for (let i = 0; i < count; i += 1) {
    timex.push(Number((i * stepSec + offsetFloat).toFixed(3)));
    const rel = i - chargeIdx;
    let bt;
    if (rel <= 0) {
      bt = 205.0;
    } else if (rel <= tpOffset) {
      // Drop smoothly to TP 102.0
      bt = 205.0 - (103.0 * rel) / tpOffset;
    } else if (rel <= deOffset) {
      bt = 102.0 + (48.0 * (rel - tpOffset)) / Math.max(1, deOffset - tpOffset);
    } else if (rel <= fcOffset) {
      bt = 150.0 + (45.0 * (rel - deOffset)) / Math.max(1, fcOffset - deOffset);
    } else if (rel <= dropOffset) {
      bt = 195.0 + (15.0 * (rel - fcOffset)) / Math.max(1, dropOffset - fcOffset);
    } else {
      // Cooling tail
      bt = 210.0 - 4.0 * (rel - dropOffset);
    }
    temp2.push(Number(cToOut(bt).toFixed(2)));
    temp1.push(etPresent ? Number(cToOut(bt + 28).toFixed(2)) : -1);
  }

  return { timex, temp1, temp2 };
}

// 1. Full Celsius profile (BT+ET, timeindex, specialevents incl v===1 -> 0, weight kg -> g, TP, phases, samples15s)
test('imports full Celsius .alog profile with ET, modulators (v===1 -> 0), weight kg->g, phases, and samples15s', () => {
  const { timex, temp1, temp2 } = buildSyntheticCurve({
    stepSec: 10,
    count: 65, // 650s total
    chargeIdx: 5, // t=50
    tpOffset: 8, // rel 80s
    deOffset: 24, // rel 240s
    fcOffset: 48, // rel 480s
    dropOffset: 60, // rel 600s
  });

  const alog = `{
    'title': 'Synthetic Highland Lot',
    'beans': 'Fallback Bean',
    'roastertype': 'Drum Test 1kg',
    'roastbatchprefix': 'B-',
    'roastbatchnr': 42,
    'roastepoch': 1766737800,
    'roastingnotes': 'Smooth ramp',
    'cuppingnotes': 'Citrus, cocoa',
    'mode': 'C',
    'weight': [1.0, 0.855, 'kg'],
    'timex': ${JSON.stringify(timex)},
    'temp1': ${JSON.stringify(temp1)},
    'temp2': ${JSON.stringify(temp2)},
    'timeindex': [5, 29, 53, 0, 0, 0, 65, 0],
    'specialevents': [10, 20, 35, 50],
    'specialeventstype': [3, 0, 1, 3],
    'specialeventsvalue': [6.0, 1.0, 5.0, 4.0],
    'specialeventsStrings': ['', '', '', ''],
  }`;
  // Patch drop idx to 64 (valid < 65)
  const fixedAlog = alog.replace("'timeindex': [5, 29, 53, 0, 0, 0, 65, 0]", "'timeindex': [5, 29, 53, 0, 0, 0, 64, 0]");
  const { batch, warnings } = importAlogText(fixedAlog, { filename: 'lot42.alog' });

  assert.equal(batch.sourceMode, 'IMPORT');
  assert.equal(batch.schemaVersion, 1);
  assert.equal(batch.appVersion, 'v0.6.0');
  assert.equal(batch.meta.beanName, 'Synthetic Highland Lot');
  assert.equal(batch.meta.batchCode, 'B-42');
  assert.equal(batch.meta.machineProfile, 'Drum Test 1kg');
  assert.equal(batch.meta.greenWeightG, 1000);
  assert.equal(batch.meta.roastedWeightG, 855);
  assert.equal(batch.meta.weightLossPct, 14.5);
  assert.ok(batch.meta.cuppingNotes.includes('Smooth ramp'));
  assert.ok(batch.meta.cuppingNotes.includes('Citrus, cocoa'));
  assert.equal(batch.createdAtIso, new Date(1766737800 * 1000).toISOString());
  assert.equal(batch.summary.enableEt, true);
  assert.equal(batch.summary.durationSec, 590);

  // Events must have source: 'manual' and auto: false (no '*' auto marker)
  for (const ev of batch.summary.events) {
    assert.equal(ev.source, 'manual');
    assert.equal(ev.auto, false);
  }
  assert.ok(batch.summary.events.find((e) => e.type === 'CHARGE'));
  assert.ok(batch.summary.events.find((e) => e.type === 'TP'));
  assert.ok(batch.summary.events.find((e) => e.type === 'DRY_END'));
  assert.ok(batch.summary.events.find((e) => e.type === 'FC_START'));
  assert.ok(batch.summary.events.find((e) => e.type === 'DROP'));

  // Check phases and samples15s
  assert.equal(batch.summary.phases.drySec, 240);
  assert.equal(batch.summary.phases.midSec, 240);
  assert.equal(batch.summary.phases.devSec, 110);
  assert.ok(batch.summary.samples15s.length >= 20);

  // Modulators: gas 50%, airflow 0% (v===1 MUST NOT be dropped!), drum 40%, gas 30%
  assert.ok(Array.isArray(batch.modulators));
  assert.equal(batch.modulators.length, 4);
  const airEv = batch.modulators.find((m) => m.channel === 'airflow');
  assert.equal(airEv.value, 0);
  assert.equal(airEv.timeSec, 150);
  assert.equal(airEv.id, 'alog-mod-2');
  assert.equal(airEv.timestampMs, 1766737800 * 1000 + 150 * 1000);
  assert.equal(warnings.length, 0);
});

// 2. timeindex with 0 on unset slots (must NOT create event at index 0)
test('treats 0 and -1 in timeindex[1..7] as unset', () => {
  const { timex, temp1, temp2 } = buildSyntheticCurve({
    stepSec: 1,
    count: 40,
    chargeIdx: 5,
    tpOffset: 6,
    deOffset: 15,
    fcOffset: 25,
    dropOffset: 30,
  });

  const alog = `{
    'title': 'Unset Slots Test',
    'timex': ${JSON.stringify(timex)},
    'temp1': ${JSON.stringify(temp1)},
    'temp2': ${JSON.stringify(temp2)},
    'timeindex': [5, 0, 0, 0, 0, 0, 35, -1],
  }`;

  const { batch } = importAlogText(alog);
  assert.equal(batch.summary.events.find((e) => e.type === 'DRY_END'), undefined);
  assert.equal(batch.summary.events.find((e) => e.type === 'FC_START'), undefined);
  assert.ok(batch.summary.events.find((e) => e.type === 'CHARGE'));
  assert.ok(batch.summary.events.find((e) => e.type === 'DROP'));
});

// 3. Non-1Hz sampling interval (3.0s) + float timex + duplicate rounded timeSec guard
test('handles 3.0s float timex sampling accurately and guards duplicate rounded timeSec', () => {
  const { timex, temp1, temp2 } = buildSyntheticCurve({
    stepSec: 3.0,
    count: 45,
    chargeIdx: 4,
    tpOffset: 5,
    deOffset: 15,
    fcOffset: 28,
    dropOffset: 36,
    offsetFloat: 0.42,
  });
  // Inject a sub-second duplicate that rounds to the same integer second after CHARGE
  timex.splice(10, 0, timex[9] + 0.15);
  temp1.splice(10, 0, temp1[9]);
  temp2.splice(10, 0, temp2[9] + 0.2);

  const alog = `{
    'title': '3s Sampling Test',
    'samplinginterval': 3.0,
    'timex': ${JSON.stringify(timex)},
    'temp1': ${JSON.stringify(temp1)},
    'temp2': ${JSON.stringify(temp2)},
    'timeindex': [4, 20, 33, 0, 0, 0, 41, 0],
  }`;

  const { batch } = importAlogText(alog);
  // Ensure strictly increasing timeSec (no dt === 0) and finite RoR values
  for (let i = 1; i < batch.points.length; i += 1) {
    assert.ok(
      batch.points[i].timeSec > batch.points[i - 1].timeSec,
      `Expected strictly increasing timeSec at index ${i}`,
    );
    if (batch.points[i].ror !== null) {
      assert.equal(Number.isFinite(batch.points[i].ror), true);
    }
  }
  // Ensure cooling tail post-DROP has ror === null
  const dropEv = batch.summary.events.find((e) => e.type === 'DROP');
  const postDropPts = batch.points.filter((p) => p.timeSec > dropEv.timeSec);
  assert.ok(postDropPts.length > 0);
  for (const p of postDropPts) {
    assert.equal(p.ror, null);
  }
  // Ensure 15s bucket downsampling works even on 3.0s intervals
  assert.ok(batch.summary.samples15s.length >= 6);
  assert.equal(batch.summary.samples15s[0].timeSec, 0);
  assert.equal(batch.summary.samples15s[1].timeSec, 15);
  assert.equal(batch.summary.samples15s[2].timeSec, 30);
});

// 4. specialeventsStrings prioritized + (timeSec, channel) deduplication (last wins + warning)
test('prioritizes numeric specialeventsStrings and deduplicates identical (timeSec, channel)', () => {
  const { timex, temp1, temp2 } = buildSyntheticCurve({
    stepSec: 3,
    count: 25,
    chargeIdx: 2,
    tpOffset: 4,
    deOffset: 10,
    fcOffset: 16,
    dropOffset: 20,
  });

  const alog = `{
    'title': 'Modulator Dedup Test',
    'timex': ${JSON.stringify(timex)},
    'temp1': ${JSON.stringify(temp1)},
    'temp2': ${JSON.stringify(temp2)},
    'timeindex': [2, 12, 18, 0, 0, 0, 22, 0],
    'specialevents': [5, 5, 8],
    'specialeventstype': [3, 3, 0],
    'specialeventsvalue': [5.0, 5.0, 5.0],
    'specialeventsStrings': ['40', '65.4', 'High'],
  }`;

  const { batch, warnings } = importAlogText(alog);
  assert.equal(batch.modulators.length, 2);
  const gasEv = batch.modulators.find((m) => m.channel === 'gas');
  const airEv = batch.modulators.find((m) => m.channel === 'airflow');
  assert.equal(gasEv.value, 65); // numeric string '65.4' -> 65 wins over '40'
  assert.equal(airEv.value, 40); // non-numeric 'High' falls back to (5.0 - 1) * 10 = 40
  assert.ok(warnings.some((w) => w.includes('duplikat')));
});

// 5. Weight case-insensitive 'Kg' with roasted 0.0 (ignore computed.weight_loss: 100.0)
test('converts Kg case-insensitively and ignores computed.weight_loss when roasted weight is 0', () => {
  const { timex, temp1, temp2 } = buildSyntheticCurve({ count: 25, chargeIdx: 2, dropOffset: 18 });
  const alog = `{
    'title': 'Zero Roasted Weight',
    'timex': ${JSON.stringify(timex)},
    'temp1': ${JSON.stringify(temp1)},
    'temp2': ${JSON.stringify(temp2)},
    'timeindex': [2, 10, 16, 0, 0, 0, 20, 0],
    'weight': [2.5, 0.0, 'Kg'],
    'computed': {'weight_loss': 100.0},
  }`;

  const { batch } = importAlogText(alog);
  assert.equal(batch.meta.greenWeightG, 2500);
  assert.equal(batch.meta.roastedWeightG, null);
  assert.equal(batch.meta.weightLossPct, null);
});

// 6. Tied TP (<= last wins / computed.TP_idx), batchNr=0 filename fallback, roastertype->devices fallback, roasttzoffset
test('handles tied TP, computed.TP_idx, batchNr=0 fallback, devices fallback, and roasttzoffset', () => {
  const { timex, temp1, temp2 } = buildSyntheticCurve({
    stepSec: 1,
    count: 35,
    chargeIdx: 2,
    tpOffset: 5,
    deOffset: 15,
    fcOffset: 24,
    dropOffset: 28,
  });
  // Force tied minimum BT at index 6 and 8
  temp2[6] = 100.0;
  temp2[7] = 100.0;
  temp2[8] = 100.0;

  // Fallback without computed.TP_idx: <= picks last index (8 -> timeSec 6)
  const alogNoTpIdx = `{
    'beans': 'Fallback Bean Name',
    'roastbatchprefix': '',
    'roastbatchnr': 0,
    'roastertype': '',
    'devices': ['MODBUS', 'DUMMY'],
    'backgroundpath': '/some/path/should_not_be_used.alog',
    'roastisodate': '2026-12-26',
    'roasttime': '14:30:00',
    'roasttzoffset': -25200,
    'timex': ${JSON.stringify(timex)},
    'temp1': ${JSON.stringify(temp1)},
    'temp2': ${JSON.stringify(temp2)},
    'timeindex': [2, 17, 26, 0, 0, 0, 30, 0],
  }`;

  const res1 = importAlogText(alogNoTpIdx, { filename: 'my_morning_roast.alog' });
  assert.equal(res1.batch.meta.beanName, 'Fallback Bean Name');
  assert.equal(res1.batch.meta.batchCode, 'my_morning_roast');
  assert.equal(res1.batch.meta.machineProfile, 'MODBUS, DUMMY');
  assert.equal(res1.batch.createdAtIso, '2026-12-26T07:30:00.000Z');
  const tp1 = res1.batch.summary.events.find((e) => e.type === 'TP');
  assert.equal(tp1.timeSec, 6);

  // Explicit computed.TP_idx overrides tie (index 6 -> timeSec 4)
  const alogWithTpIdx = alogNoTpIdx.replace(
    "'timeindex': [2, 17, 26, 0, 0, 0, 30, 0],",
    "'timeindex': [2, 17, 26, 0, 0, 0, 30, 0],\n    'computed': {'TP_idx': 6},",
  );
  const res2 = importAlogText(alogWithTpIdx, { filename: 'my_morning_roast.alog' });
  const tp2 = res2.batch.summary.events.find((e) => e.type === 'TP');
  assert.equal(tp2.timeSec, 4);
});

// 7. Fahrenheit conversion (mode: 'F')
test('converts Fahrenheit temperatures accurately to Celsius', () => {
  const { timex, temp1, temp2 } = buildSyntheticCurve({
    count: 25,
    chargeIdx: 2,
    dropOffset: 18,
    fahrenheit: true,
  });

  const alog = `{
    'title': 'Fahrenheit Profile',
    'mode': 'F',
    'timex': ${JSON.stringify(timex)},
    'temp1': ${JSON.stringify(temp1)},
    'temp2': ${JSON.stringify(temp2)},
    'timeindex': [2, 10, 16, 0, 0, 0, 20, 0],
  }`;

  const { batch, warnings } = importAlogText(alog);
  assert.ok(warnings.some((w) => w.includes('Fahrenheit')));
  assert.ok(Math.abs(batch.points[0].bt - 205.0) < 0.2);
});

// 8. Complex Python literals (BOM, apostrophe, unicode, triple quotes, prefixes, trailing comma, tuple, True/False/None, nan/inf/+inf/-inf)
test('parses complex Python literals including UTF-8 BOM, escapes, tuples, nan, inf, +inf, -inf', () => {
  const pyText = `\uFEFF{
    'title': 'It\\'s sweet \\u00b0C',
    "note": """Line 1
Line 2""",
    'raw': r'C:\\path\\to\\file',
    'uni': u'ok',
    'bytes': b'hi',
    'flag_t': True,
    'flag_f': False,
    'empty': None,
    't0': (),
    't1': (42,),
    't2': (1, 2,),
    'sci': 1.5e-2,
    'n_nan': nan,
    'n_inf': inf,
    'n_pinf': +inf,
    'n_ninf': -inf,
    123: 'numeric-key',
  }`;

  const obj = parsePythonLiteral(pyText);
  assert.equal(obj.title, "It's sweet °C");
  assert.equal(obj.note, 'Line 1\nLine 2');
  assert.equal(obj.raw, 'C:\\path\\to\\file');
  assert.equal(obj.uni, 'ok');
  assert.equal(obj.bytes, 'hi');
  assert.equal(obj.flag_t, true);
  assert.equal(obj.flag_f, false);
  assert.equal(obj.empty, null);
  assert.deepEqual(obj.t0, []);
  assert.deepEqual(obj.t1, [42]);
  assert.deepEqual(obj.t2, [1, 2]);
  assert.equal(obj.sci, 0.015);
  assert.equal(obj.n_nan, null);
  assert.equal(obj.n_inf, null);
  assert.equal(obj.n_pinf, null);
  assert.equal(obj.n_ninf, null);
  assert.equal(obj['123'], 'numeric-key');
});

// 9. Sentinel -1 on ET -> et: null, enableEt: false, BT intact
test('treats sentinel -1 on ET as null and sets enableEt: false', () => {
  const { timex, temp1, temp2 } = buildSyntheticCurve({
    count: 25,
    chargeIdx: 2,
    dropOffset: 18,
    etPresent: false,
  });

  const alog = `{
    'title': 'BT Only Import',
    'timex': ${JSON.stringify(timex)},
    'temp1': ${JSON.stringify(temp1)},
    'temp2': ${JSON.stringify(temp2)},
    'timeindex': [2, 10, 16, 0, 0, 0, 20, 0],
  }`;

  const { batch, warnings } = importAlogText(alog);
  assert.equal(batch.summary.enableEt, false);
  assert.ok(batch.points.every((p) => p.et === null));
  assert.ok(warnings.some((w) => w.includes('ET')));
});

// 10. Security & error handling guards
test('rejects function calls, prototype pollution keys, excessive depth, >5MB files, and missing timex/temp2', () => {
  assert.throws(() => parsePythonLiteral("{'x': __import__('os')}"), /ditolak/);
  assert.throws(() => parsePythonLiteral("{'x': os.system('ls')}"), /ditolak/);
  assert.throws(() => parsePythonLiteral("{'__proto__': {'polluted': True}}"), /__proto__/);
  assert.throws(() => parsePythonLiteral("{'constructor': 1}"), /constructor/);
  assert.throws(() => parsePythonLiteral("{'prototype': 1}"), /prototype/);

  const tooDeep = '['.repeat(MAX_PY_LITERAL_DEPTH + 1) + '1' + ']'.repeat(MAX_PY_LITERAL_DEPTH + 1);
  assert.throws(() => parsePythonLiteral(tooDeep), /Kedalaman/);

  const tooBig = `'${'a'.repeat(MAX_ALOG_FILE_BYTES + 16)}'`;
  assert.throws(() => importAlogText(tooBig), /5\.0 MB/);

  assert.throws(() => importAlogText("{'title': 'missing arrays'}"), /timex/);
  assert.throws(() => importAlogText("{'timex': [0, 1, 2]}"), /temp2/);
  assert.throws(() => importAlogText('[1, 2, 3]'), /dictionary/);
});

// 11. Full compatibility with CSV, JSON, Backup/Restore formatters (preserves sourceMode === 'IMPORT')
test('imported batch passes CSV, JSON, filename, and backup restore formatters preserving IMPORT sourceMode', () => {
  const { timex, temp1, temp2 } = buildSyntheticCurve({ count: 30, chargeIdx: 3, dropOffset: 24 });
  const alog = `{
    'title': 'Export Round-Trip Lot',
    'weight': [500, 425, 'g'],
    'timex': ${JSON.stringify(timex)},
    'temp1': ${JSON.stringify(temp1)},
    'temp2': ${JSON.stringify(temp2)},
    'timeindex': [3, 12, 20, 0, 0, 0, 27, 0],
    'specialevents': [6, 15],
    'specialeventstype': [3, 0],
    'specialeventsvalue': [6.0, 5.0],
    'specialeventsStrings': ['50', '40'],
  }`;

  const { batch } = importAlogText(alog, { filename: 'roundtrip.alog' });
  const csv = buildBatchCsv(batch);
  assert.ok(csv.includes('Source,IMPORT'));
  assert.ok(csv.includes('Weight Loss (%),15'));
  assert.ok(!csv.includes('CHARGE*')); // no auto '*' marker

  const singleJson = buildBatchJson(batch);
  assert.equal(JSON.parse(singleJson).sourceMode, 'IMPORT');

  const filename = buildBatchFilename(batch, 'png');
  assert.ok(filename.endsWith('.png'));

  const backupJson = buildAllBatchesJson([batch], '2027-01-02T00:00:00.000Z');
  const restored = parseBackupJson(backupJson);
  assert.equal(restored.batches.length, 1);
  assert.equal(restored.batches[0].sourceMode, 'IMPORT');
  assert.equal(restored.batches[0].modulators.length, 2);
});

console.log(`\nAll ${passed} .alog import & Python parser verification tests passed.`);
