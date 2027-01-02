import {
  calculateWeightLossPct,
  createDefaultBatchMetadata,
  generateNextBatchCode,
} from './batchMath.ts';
import type { BatchRecord, ModulatorChannel, ModulatorEvent } from './batchTypes.ts';
import {
  MAX_PY_LITERAL_BYTES,
  parsePythonLiteral,
} from './pyLiteralParser.ts';
import {
  computePhaseMetrics,
  computeSmoothedRorSample,
  downsamplePoints15s,
  type RoastEvent,
  type RoastPoint,
} from './roastEngine.ts';

export const MAX_ALOG_FILE_BYTES = MAX_PY_LITERAL_BYTES;

const APP_VERSION = 'v0.6.0';
const DEFAULT_ROR_WINDOW_SEC: 30 | 60 = 30;
const PURE_NUMERIC_RE = /^\d+(\.\d+)?$/;

export interface AlogImportOptions {
  filename?: string;
  now?: Date;
}

export interface AlogImportResult {
  batch: BatchRecord;
  warnings: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return null;
}

function toSafeInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value;
  }
  return null;
}

function toTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function fToC(f: number): number {
  return ((f - 32) * 5) / 9;
}

function parseValidTemp(raw: unknown, isFahrenheit: boolean): number | null {
  const num = toFiniteNumber(raw);
  if (num === null || num === -1) {
    return null;
  }
  const celsius = isFahrenheit ? fToC(num) : num;
  if (!Number.isFinite(celsius)) {
    return null;
  }
  return round1(celsius);
}

function stripAlogExtension(filename?: string): string {
  if (!filename) {
    return '';
  }
  const base = filename.split(/[\\/]/).pop() ?? filename;
  return base.replace(/\.alog$/i, '').trim();
}

function convertWeightToGrams(value: unknown, unit: unknown): number | null {
  const num = toFiniteNumber(value);
  if (num === null || num <= 0) {
    return null;
  }
  const u = toTrimmedString(unit).toLowerCase();
  let grams: number;
  switch (u) {
    case 'kg':
      grams = num * 1000;
      break;
    case 'g':
    case 'gr':
    case '':
      grams = num;
      break;
    case 'lb':
    case 'lbs':
      grams = num * 453.59237;
      break;
    case 'oz':
      grams = num * 28.349523125;
      break;
    default:
      return null;
  }
  return Math.round(grams * 10) / 10;
}

function parseCreatedAtMs(
  root: Record<string, unknown>,
  now: Date,
): { createdAtMs: number; createdAtIso: string } {
  const epoch = toFiniteNumber(root.roastepoch);
  if (epoch !== null && epoch > 0) {
    const ms = Math.round(epoch * 1000);
    const d = new Date(ms);
    if (Number.isFinite(d.getTime())) {
      return { createdAtMs: ms, createdAtIso: d.toISOString() };
    }
  }

  const isoDate = toTrimmedString(root.roastisodate);
  const isoTime = toTrimmedString(root.roasttime);
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (dateMatch) {
    const yyyy = Number.parseInt(dateMatch[1], 10);
    const mm = Number.parseInt(dateMatch[2], 10) - 1;
    const dd = Number.parseInt(dateMatch[3], 10);
    let hh = 0;
    let min = 0;
    let sec = 0;
    const timeMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(isoTime);
    if (timeMatch) {
      hh = Number.parseInt(timeMatch[1], 10);
      min = Number.parseInt(timeMatch[2], 10);
      sec = timeMatch[3] ? Number.parseInt(timeMatch[3], 10) : 0;
    }
    const localAsUtcMs = Date.UTC(yyyy, mm, dd, hh, min, sec);
    // Python roasttzoffset convention: seconds west of UTC (e.g. -25200 == UTC+7).
    const tzOffsetSec = toFiniteNumber(root.roasttzoffset);
    const utcMs =
      tzOffsetSec !== null ? localAsUtcMs + tzOffsetSec * 1000 : localAsUtcMs;
    const d = new Date(utcMs);
    if (Number.isFinite(d.getTime())) {
      return { createdAtMs: d.getTime(), createdAtIso: d.toISOString() };
    }
  }

  return { createdAtMs: now.getTime(), createdAtIso: now.toISOString() };
}

function mapSpecialEventChannel(rawType: unknown): ModulatorChannel | null {
  const t = toSafeInt(rawType);
  if (t === 0) return 'airflow';
  if (t === 1) return 'drum';
  if (t === 3) return 'gas';
  return null;
}

function parseModulators(
  root: Record<string, unknown>,
  timex: readonly unknown[],
  chargeTime: number,
  createdAtMs: number,
  warnings: string[],
): ModulatorEvent[] {
  const evIndices = Array.isArray(root.specialevents) ? root.specialevents : [];
  const evTypes = Array.isArray(root.specialeventstype)
    ? root.specialeventstype
    : [];
  const evValues = Array.isArray(root.specialeventsvalue)
    ? root.specialeventsvalue
    : [];
  const evStrings = Array.isArray(root.specialeventsStrings)
    ? root.specialeventsStrings
    : [];

  if (evIndices.length === 0 || evTypes.length === 0) {
    return [];
  }

  if (evIndices.length !== evTypes.length || evIndices.length !== evValues.length) {
    warnings.push(
      'Panjang array specialevents tidak konsisten; sebagian event modulator mungkin dilewati.',
    );
  }

  const count = Math.min(evIndices.length, evTypes.length, evValues.length);
  // Track latest entry per (timeSec, channel) to avoid overlapping chart labels.
  const deduped = new Map<
    string,
    { channel: ModulatorChannel; value: number; timeSec: number; seq: number }
  >();
  let duplicateDropped = 0;

  for (let i = 0; i < count; i += 1) {
    const channel = mapSpecialEventChannel(evTypes[i]);
    if (!channel) {
      continue;
    }
    const idx = toSafeInt(evIndices[i]);
    if (idx === null || idx < 0 || idx >= timex.length) {
      continue;
    }
    const rawT = toFiniteNumber(timex[idx]);
    if (rawT === null) {
      continue;
    }
    const timeSec = Math.round(rawT - chargeTime);
    if (timeSec < 0) {
      continue;
    }

    let value: number | null = null;
    const rawStr = toTrimmedString(evStrings[i]);
    if (rawStr && PURE_NUMERIC_RE.test(rawStr)) {
      const parsedNum = Number(rawStr);
      if (Number.isFinite(parsedNum)) {
        value = clamp(Math.round(parsedNum), 0, 100);
      }
    }

    if (value === null) {
      const rawVal = toFiniteNumber(evValues[i]);
      if (rawVal !== null && rawVal >= 1) {
        // Note: v === 1 maps to 0% (do NOT drop v === 1).
        value = clamp(Math.round((rawVal - 1) * 10), 0, 100);
      }
    }

    if (value === null) {
      continue;
    }

    const key = `${timeSec}|${channel}`;
    if (deduped.has(key)) {
      duplicateDropped += 1;
    }
    deduped.set(key, { channel, value, timeSec, seq: i });
  }

  if (duplicateDropped > 0) {
    warnings.push(
      `${duplicateDropped} event modulator duplikat pada detik & channel yang sama digabung (nilai terakhir dipertahankan).`,
    );
  }

  const sorted = Array.from(deduped.values()).sort((a, b) =>
    a.timeSec !== b.timeSec ? a.timeSec - b.timeSec : a.seq - b.seq,
  );

  return sorted.map((item, idx) => ({
    id: `alog-mod-${idx + 1}`,
    channel: item.channel,
    value: item.value,
    timeSec: item.timeSec,
    timestampMs: createdAtMs + item.timeSec * 1000,
  }));
}

function findPointAtOrNearest(
  points: readonly RoastPoint[],
  targetTimeSec: number,
): RoastPoint | null {
  if (points.length === 0) {
    return null;
  }
  let best = points[0];
  let bestDiff = Math.abs(points[0].timeSec - targetTimeSec);
  for (let i = 1; i < points.length; i += 1) {
    const diff = Math.abs(points[i].timeSec - targetTimeSec);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = points[i];
    }
  }
  return best;
}

/**
 * Clean-room importer for `.alog` Python literal dict roast profiles.
 * Returns `{ batch, warnings }` ready to persist in IndexedDB and export to PNG/CSV/JSON.
 */
export function importAlogText(
  rawText: string,
  options: AlogImportOptions = {},
): AlogImportResult {
  const warnings: string[] = [];
  const parsed = parsePythonLiteral(rawText, { maxBytes: MAX_ALOG_FILE_BYTES });

  if (!isPlainObject(parsed)) {
    throw new Error('Isi file .alog harus berupa dictionary Python di level teratas.');
  }

  const timex = parsed.timex;
  const temp2 = parsed.temp2;
  if (!Array.isArray(timex) || timex.length === 0) {
    throw new Error('File .alog tidak memiliki array "timex" yang valid.');
  }
  if (!Array.isArray(temp2) || temp2.length === 0) {
    throw new Error('File .alog tidak memiliki array "temp2" (BT) yang valid.');
  }

  const temp1 = Array.isArray(parsed.temp1) ? parsed.temp1 : null;
  const modeStr = toTrimmedString(parsed.mode).toUpperCase();
  const isFahrenheit = modeStr === 'F';
  if (isFahrenheit) {
    warnings.push('Suhu dikonversi dari Fahrenheit (°F) ke Celsius (°C).');
  }

  const rawLen = Math.min(timex.length, temp2.length);
  const timeindex = Array.isArray(parsed.timeindex) ? parsed.timeindex : [];

  // Resolve all original array indices BEFORE filtering points.
  const resolveChargeIdx = (): number | null => {
    const idx = toSafeInt(timeindex[0]);
    if (idx !== null && idx >= 0 && idx < rawLen && toFiniteNumber(timex[idx]) !== null) {
      return idx;
    }
    return null;
  };
  const chargeIdx = resolveChargeIdx();

  const resolveSecondaryIdx = (slot: number): number | null => {
    const idx = toSafeInt(timeindex[slot]);
    if (idx === null || idx <= 0 || idx >= rawLen) {
      return null;
    }
    if (chargeIdx !== null && idx <= chargeIdx) {
      return null;
    }
    if (toFiniteNumber(timex[idx]) === null) {
      return null;
    }
    return idx;
  };

  const deIdx = resolveSecondaryIdx(1);
  const fcIdx = resolveSecondaryIdx(2);
  const dropIdx = resolveSecondaryIdx(6);

  let chargeTime: number | null =
    chargeIdx !== null ? toFiniteNumber(timex[chargeIdx]) : null;
  if (chargeTime === null) {
    for (let i = 0; i < rawLen; i += 1) {
      const t = toFiniteNumber(timex[i]);
      if (t !== null && parseValidTemp(temp2[i], isFahrenheit) !== null) {
        chargeTime = t;
        break;
      }
    }
  }
  if (chargeTime === null) {
    throw new Error('Tidak ada titik waktu/suhu BT valid di dalam file .alog.');
  }

  // Build points (keeping cooling tail post-DROP) while guarding duplicate rounded timeSec.
  const basePoints: Array<{ timeSec: number; bt: number; et: number | null; origIdx: number }> = [];
  let hasAnyValidEt = false;

  for (let i = 0; i < rawLen; i += 1) {
    const rawT = toFiniteNumber(timex[i]);
    if (rawT === null) {
      continue;
    }
    const timeSec = Math.round(rawT - chargeTime);
    if (timeSec < 0) {
      continue;
    }
    const bt = parseValidTemp(temp2[i], isFahrenheit);
    if (bt === null) {
      continue;
    }
    const et = temp1 && i < temp1.length ? parseValidTemp(temp1[i], isFahrenheit) : null;
    if (et !== null) {
      hasAnyValidEt = true;
    }

    const prev = basePoints[basePoints.length - 1];
    if (prev && prev.timeSec === timeSec) {
      // Prevent dt === 0 on RoR calculations when sub-second samples round to same second.
      basePoints[basePoints.length - 1] = { timeSec, bt, et, origIdx: i };
    } else if (!prev || timeSec > prev.timeSec) {
      basePoints.push({ timeSec, bt, et, origIdx: i });
    }
  }

  if (basePoints.length === 0) {
    throw new Error('Tidak ada data suhu BT valid setelah titik CHARGE pada file .alog.');
  }

  if (!hasAnyValidEt) {
    warnings.push('Sensor ET (temp1) tidak tersedia atau seluruhnya tidak valid; diimpor sebagai BT-only.');
  }

  const dropTimeFromIdx =
    dropIdx !== null ? Math.round((toFiniteNumber(timex[dropIdx]) as number) - chargeTime) : null;

  // Recalculate smoothed RoR using the shared pure helper from roastEngine.ts.
  const points: RoastPoint[] = [];
  const rawRorHistory: Array<{ timeSec: number; value: number }> = [];
  for (let i = 0; i < basePoints.length; i += 1) {
    const bp = basePoints[i];
    let ror: number | null = null;
    if (dropTimeFromIdx === null || bp.timeSec <= dropTimeFromIdx) {
      const smoothed = computeSmoothedRorSample(
        points,
        rawRorHistory,
        bp.timeSec,
        bp.bt,
        DEFAULT_ROR_WINDOW_SEC,
        0,
      );
      ror = smoothed !== null ? round1(smoothed) : null;
    }
    points.push({
      timeSec: bp.timeSec,
      bt: bp.bt,
      et: hasAnyValidEt ? bp.et : null,
      ror,
    });
  }

  // Build roast events (all marked source: 'manual', auto: false so no '*' marker appears).
  const events: RoastEvent[] = [];
  const findPointByOrigOrTime = (origIdx: number): RoastPoint | null => {
    const rawT = toFiniteNumber(timex[origIdx]);
    if (rawT === null) {
      return null;
    }
    const targetSec = Math.round(rawT - chargeTime);
    if (targetSec < 0) {
      return null;
    }
    const exactBt = parseValidTemp(temp2[origIdx], isFahrenheit);
    const exactEt =
      hasAnyValidEt && temp1 && origIdx < temp1.length
        ? parseValidTemp(temp1[origIdx], isFahrenheit)
        : null;
    if (exactBt !== null) {
      return { timeSec: targetSec, bt: exactBt, et: exactEt, ror: null };
    }
    return findPointAtOrNearest(points, targetSec);
  };

  const chargePt =
    chargeIdx !== null ? findPointByOrigOrTime(chargeIdx) : points[0];
  if (chargeIdx !== null && chargePt) {
    events.push({
      type: 'CHARGE',
      label: 'CHARGE',
      timeSec: chargePt.timeSec,
      bt: chargePt.bt,
      et: chargePt.et,
      source: 'manual',
      auto: false,
    });
  }

  const dePt = deIdx !== null ? findPointByOrigOrTime(deIdx) : null;
  const fcPt = fcIdx !== null ? findPointByOrigOrTime(fcIdx) : null;
  const dropPt = dropIdx !== null ? findPointByOrigOrTime(dropIdx) : null;

  // TP resolution: computed.TP_idx (original array) -> computed.TP_time -> minimum BT (<= last wins).
  const computed = isPlainObject(parsed.computed) ? parsed.computed : null;
  const maxTpOrigIdx = deIdx ?? dropIdx ?? rawLen - 1;
  const minTpOrigIdx = chargeIdx ?? 0;
  const maxTpTimeSec =
    dePt?.timeSec ?? dropPt?.timeSec ?? points[points.length - 1].timeSec;
  let tpPt: RoastPoint | null = null;

  if (computed) {
    const tpIdx = toSafeInt(computed.TP_idx);
    if (
      tpIdx !== null &&
      tpIdx >= minTpOrigIdx &&
      tpIdx <= maxTpOrigIdx &&
      tpIdx < rawLen
    ) {
      const candidate = findPointByOrigOrTime(tpIdx);
      if (candidate && candidate.timeSec >= 0 && candidate.timeSec <= maxTpTimeSec) {
        tpPt = candidate;
      }
    }

    if (!tpPt) {
      const tpTime = toFiniteNumber(computed.TP_time);
      if (tpTime !== null && tpTime >= 0 && tpTime <= maxTpTimeSec) {
        tpPt = findPointAtOrNearest(points, Math.round(tpTime));
      }
    }
  }

  if (!tpPt) {
    let minBt = Number.POSITIVE_INFINITY;
    for (const pt of points) {
      if (pt.timeSec > maxTpTimeSec) {
        break;
      }
      if (pt.bt <= minBt) {
        minBt = pt.bt;
        tpPt = pt;
      }
    }
  }

  if (tpPt) {
    events.push({
      type: 'TP',
      label: 'TP',
      timeSec: tpPt.timeSec,
      bt: tpPt.bt,
      et: tpPt.et,
      source: 'manual',
      auto: false,
    });
  }
  if (dePt) {
    events.push({
      type: 'DRY_END',
      label: 'DE',
      timeSec: dePt.timeSec,
      bt: dePt.bt,
      et: dePt.et,
      source: 'manual',
      auto: false,
    });
  }
  if (fcPt) {
    events.push({
      type: 'FC_START',
      label: 'FC',
      timeSec: fcPt.timeSec,
      bt: fcPt.bt,
      et: fcPt.et,
      source: 'manual',
      auto: false,
    });
  }
  if (dropPt) {
    events.push({
      type: 'DROP',
      label: 'DROP',
      timeSec: dropPt.timeSec,
      bt: dropPt.bt,
      et: dropPt.et,
      source: 'manual',
      auto: false,
    });
  }

  events.sort((a, b) => a.timeSec - b.timeSec);

  const durationSec = round1(
    dropPt ? dropPt.timeSec : points[points.length - 1].timeSec,
  );
  const phases = computePhaseMetrics(events, durationSec, false);
  const samples15s = downsamplePoints15s(points);

  const now = options.now ?? new Date();
  const { createdAtMs, createdAtIso } = parseCreatedAtMs(parsed, now);

  // Metadata mapping (never reads backgroundpath or computed.weight_loss).
  const baseFilename = stripAlogExtension(options.filename);
  const batchPrefix = toTrimmedString(parsed.roastbatchprefix);
  const batchNr = toSafeInt(parsed.roastbatchnr);
  let batchCode: string;
  if (batchPrefix || (batchNr !== null && batchNr > 0)) {
    batchCode = `${batchPrefix}${batchNr !== null && batchNr > 0 ? String(batchNr) : ''}`;
  } else if (baseFilename) {
    batchCode = baseFilename;
  } else {
    batchCode = generateNextBatchCode(new Date(createdAtMs), []);
  }

  const beanName =
    toTrimmedString(parsed.title) || toTrimmedString(parsed.beans);

  const roasterType = toTrimmedString(parsed.roastertype);
  let machineProfile = roasterType;
  if (!machineProfile && Array.isArray(parsed.devices)) {
    const devLabels = parsed.devices
      .map((d) => toTrimmedString(d))
      .filter(Boolean);
    machineProfile = devLabels.join(', ');
  }

  const notesParts = [
    toTrimmedString(parsed.roastingnotes),
    toTrimmedString(parsed.cuppingnotes),
  ].filter(Boolean);

  let greenWeightG: number | null = null;
  let roastedWeightG: number | null = null;
  let weightLossPct: number | null = null;
  if (Array.isArray(parsed.weight) && parsed.weight.length >= 2) {
    const unit = parsed.weight[2];
    greenWeightG = convertWeightToGrams(parsed.weight[0], unit);
    roastedWeightG = convertWeightToGrams(parsed.weight[1], unit);
    if (greenWeightG !== null && roastedWeightG !== null) {
      weightLossPct = calculateWeightLossPct(greenWeightG, roastedWeightG);
    }
  }

  const modulators = parseModulators(
    parsed,
    timex,
    chargeTime,
    createdAtMs,
    warnings,
  );

  const meta = {
    ...createDefaultBatchMetadata(batchCode, machineProfile),
    beanName,
    greenWeightG,
    roastedWeightG,
    weightLossPct,
    cuppingNotes: notesParts.join('\n\n'),
  };

  const batch: BatchRecord = {
    id: `import_${createdAtMs}_${Math.random().toString(36).slice(2, 8)}`,
    schemaVersion: 1,
    appVersion: APP_VERSION,
    createdAtIso,
    updatedAtIso: now.toISOString(),
    sourceMode: 'IMPORT',
    meta,
    summary: {
      version: APP_VERSION,
      exportedAtIso: now.toISOString(),
      targetDtrPct: phases.devPct ?? 18,
      rorWindowSec: DEFAULT_ROR_WINDOW_SEC,
      enableEt: hasAnyValidEt,
      durationSec,
      events,
      phases,
      notes: [],
      samples15s,
    },
    points,
    ...(modulators.length > 0 ? { modulators } : {}),
  };

  return { batch, warnings };
}
