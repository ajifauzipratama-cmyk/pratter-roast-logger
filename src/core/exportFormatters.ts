import type { BatchRecord } from './batchTypes.ts';
import type {
  ModulatorChannel,
  ModulatorEvent,
  RoastEvent,
  RoastEventSource,
  RoastEventType,
  RoastPoint,
} from './roastEngine.ts';

export function formatMmSs(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * RFC 4180 CSV cell escaping: wraps in double quotes and doubles internal quotes
 * when the value contains comma, quote, CR, or LF.
 */
export function escapeCsvCell(
  value: string | number | null | undefined,
): string {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function sanitizeFilenamePart(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '');
  return cleaned.slice(0, 48);
}

export function buildBatchFilename(
  batch: BatchRecord,
  ext: 'csv' | 'json' | 'png',
): string {
  const code = sanitizeFilenamePart(batch.meta.batchCode) || 'batch';
  const bean = sanitizeFilenamePart(batch.meta.beanName);
  const suffix = bean ? `_${bean}` : '';
  return `roast_${code}${suffix}.${ext}`;
}

/**
 * Builds RFC 4180 CSV with neutral metadata header lines followed by full curve table.
 */
export function buildBatchCsv(batch: BatchRecord): string {
  const { meta, summary, points } = batch;
  const eventsSummary = summary.events
    .map((ev) => {
      const mark = ev.source === 'auto' ? '*' : '';
      return `${ev.label}${mark}@${formatMmSs(ev.timeSec)} (${ev.bt.toFixed(1)}C)`;
    })
    .join(' | ');

  const lines: string[] = [
    ['Batch Code', meta.batchCode].map(escapeCsvCell).join(','),
    ['Bean', meta.beanName].map(escapeCsvCell).join(','),
    ['Origin / Process', meta.originProcess].map(escapeCsvCell).join(','),
    ['Machine Profile', meta.machineProfile].map(escapeCsvCell).join(','),
    ['Date', batch.createdAtIso].map(escapeCsvCell).join(','),
    ['Source', batch.sourceMode].map(escapeCsvCell).join(','),
    ['Green (g)', meta.greenWeightG ?? ''].map(escapeCsvCell).join(','),
    ['Roasted (g)', meta.roastedWeightG ?? ''].map(escapeCsvCell).join(','),
    ['Weight Loss (%)', meta.weightLossPct ?? ''].map(escapeCsvCell).join(','),
    ['Roast Level', meta.roastLevel].map(escapeCsvCell).join(','),
    ['Rating', meta.rating ?? ''].map(escapeCsvCell).join(','),
    ['DTR (%)', summary.phases.devPct ?? ''].map(escapeCsvCell).join(','),
    ['Events', eventsSummary].map(escapeCsvCell).join(','),
    ['Cupping Notes', meta.cuppingNotes].map(escapeCsvCell).join(','),
  ];

  const refLabel = batch.referenceBatchLabel ?? summary.referenceBatchLabel;
  if (refLabel) {
    lines.push(['Reference', refLabel].map(escapeCsvCell).join(','));
  }
  const bbp = batch.bbp ?? summary.bbp;
  if (bbp) {
    const bbpText = `${formatMmSs(bbp.durationSec)} | Min ${
      bbp.minTempC !== null ? `${bbp.minTempC.toFixed(1)}C` : '--'
    } | Recovery ${bbp.recoverySec !== null ? formatMmSs(bbp.recoverySec) : '--'}`;
    lines.push(['BBP', bbpText].map(escapeCsvCell).join(','));
  }

  lines.push('', 'time_sec,time_mmss,bt_c,et_c,ror_c_min,event,note');

  // Map events and notes by nearest rounded second
  const eventsBySec = new Map<number, string[]>();
  for (const ev of summary.events) {
    const sec = Math.round(ev.timeSec);
    const list = eventsBySec.get(sec) ?? [];
    list.push(`${ev.label}${ev.source === 'auto' ? '*' : ''}`);
    eventsBySec.set(sec, list);
  }

  const notesBySec = new Map<number, string[]>();
  for (const note of summary.notes) {
    const sec = Math.round(note.timeSec);
    const list = notesBySec.get(sec) ?? [];
    list.push(note.text);
    notesBySec.set(sec, list);
  }

  const usedEventSecs = new Set<number>();
  const usedNoteSecs = new Set<number>();

  for (const pt of points) {
    const secKey = Math.round(pt.timeSec);
    const evList = !usedEventSecs.has(secKey) ? eventsBySec.get(secKey) : undefined;
    const noteList = !usedNoteSecs.has(secKey) ? notesBySec.get(secKey) : undefined;
    if (evList) usedEventSecs.add(secKey);
    if (noteList) usedNoteSecs.add(secKey);

    lines.push(
      [
        pt.timeSec.toFixed(1),
        formatMmSs(pt.timeSec),
        pt.bt.toFixed(1),
        pt.et !== null ? pt.et.toFixed(1) : '',
        pt.ror !== null ? pt.ror.toFixed(1) : '',
        evList ? evList.join(' / ') : '',
        noteList ? noteList.join(' | ') : '',
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }

  return lines.join('\r\n');
}

export function buildBatchJson(batch: BatchRecord): string {
  return JSON.stringify(batch, null, 2);
}

export function buildAllBatchesJson(
  batches: BatchRecord[],
  exportedAtIso = new Date().toISOString(),
): string {
  return JSON.stringify(
    {
      exportType: 'full_backup',
      schemaVersion: 1,
      appVersion: 'v0.6.0',
      exportedAtIso,
      batchCount: batches.length,
      batches,
    },
    null,
    2,
  );
}

/**
 * Returns a copy of `points` truncated inclusively at `DROP.timeSec` (`<= dropTimeSec`)
 * so curves connect cleanly right up to the DROP marker while stripping the cooling tail.
 * Does NOT mutate the input array or stored batch data.
 */
export function truncatePointsAtDrop(
  points: readonly RoastPoint[],
  events: readonly RoastEvent[],
): RoastPoint[] {
  const dropEv = events.find((e) => e.type === 'DROP');
  if (!dropEv || !Number.isFinite(dropEv.timeSec)) {
    return [...points];
  }
  return points.filter((p) => p.timeSec <= dropEv.timeSec);
}

export interface ParsedBackupResult {
  batches: BatchRecord[];
  totalInFile: number;
  invalidCount: number;
  internalDuplicateCount: number;
}

function toOptFiniteNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(num) ? num : null;
}

function toSafeIso(val: unknown, fallback: string): string {
  if (typeof val === 'string' && val.trim().length > 0) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) {
      return val;
    }
  }
  return fallback;
}

/**
 * Parses and validates a Roast Studio backup JSON string (compatible with v0.4.x and v0.5.x).
 * - Accepts `{ batches: [...] }` wrapper or root array `[...]`.
 * - Deduplicates repeated `id` entries inside the same backup file.
 * - Normalizes missing legacy fields safely so listBatchSummaries/History UI never crashes.
 * - Throws clear Indonesian errors on broken JSON or unrecognized structure without touching IndexedDB.
 */
export function parseBackupJson(rawText: string): ParsedBackupResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('File bukan JSON yang valid atau rusak.');
  }

  let rawList: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as Record<string, unknown>).batches)
  ) {
    rawList = (parsed as Record<string, unknown>).batches as unknown[];
  }

  if (!rawList) {
    throw new Error('Struktur file backup Roast Studio tidak dikenali.');
  }

  const nowIso = new Date().toISOString();
  const seenIds = new Set<string>();
  const batches: BatchRecord[] = [];
  let invalidCount = 0;
  let internalDuplicateCount = 0;

  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') {
      invalidCount += 1;
      continue;
    }
    const rec = entry as Record<string, unknown>;
    if (typeof rec.id !== 'string' || rec.id.trim().length === 0) {
      invalidCount += 1;
      continue;
    }
    const id = rec.id.trim();

    if (!Array.isArray(rec.points)) {
      invalidCount += 1;
      continue;
    }

    const points = rec.points
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
      .map((p) => {
        const timeSec = toOptFiniteNum(p.timeSec);
        const bt = toOptFiniteNum(p.bt);
        if (timeSec === null || bt === null) {
          return null;
        }
        return {
          timeSec,
          bt,
          et: toOptFiniteNum(p.et),
          ror: toOptFiniteNum(p.ror),
          ...(p.gapBefore === true ? { gapBefore: true } : {}),
        };
      })
      .filter((p): p is NonNullable<typeof p> => p !== null);

    if (seenIds.has(id)) {
      internalDuplicateCount += 1;
      continue;
    }
    seenIds.add(id);

    const createdAtIso = toSafeIso(rec.createdAtIso, nowIso);
    const updatedAtIso = toSafeIso(rec.updatedAtIso, createdAtIso);
    const rawMeta =
      rec.meta && typeof rec.meta === 'object'
        ? (rec.meta as Record<string, unknown>)
        : {};
    const rawSummary =
      rec.summary && typeof rec.summary === 'object'
        ? (rec.summary as Record<string, unknown>)
        : {};
    const rawPhases =
      rawSummary.phases && typeof rawSummary.phases === 'object'
        ? (rawSummary.phases as Record<string, unknown>)
        : {};

    const validRoastLevels = [
      '',
      'Light',
      'Light-Medium',
      'Medium',
      'Medium-Dark',
      'Dark',
    ];
    const roastLevel =
      typeof rawMeta.roastLevel === 'string' &&
      validRoastLevels.includes(rawMeta.roastLevel)
        ? (rawMeta.roastLevel as BatchRecord['meta']['roastLevel'])
        : '';

    const events: RoastEvent[] = Array.isArray(rawSummary.events)
      ? rawSummary.events
          .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
          .map((e): RoastEvent | null => {
            const type = e.type;
            const timeSec = toOptFiniteNum(e.timeSec);
            const bt = toOptFiniteNum(e.bt);
            if (
              (type !== 'CHARGE' &&
                type !== 'TP' &&
                type !== 'DRY_END' &&
                type !== 'FC_START' &&
                type !== 'DROP') ||
              timeSec === null ||
              bt === null
            ) {
              return null;
            }
            const ev: RoastEvent = {
              type: type as RoastEventType,
              label: typeof e.label === 'string' && e.label ? e.label : type,
              timeSec,
              bt,
              et: toOptFiniteNum(e.et),
            };
            if (e.source === 'manual' || e.source === 'auto') {
              ev.source = e.source as RoastEventSource;
            }
            if (typeof e.auto === 'boolean') {
              ev.auto = e.auto;
            }
            return ev;
          })
          .filter((e): e is RoastEvent => e !== null)
      : [];

    const notes = Array.isArray(rawSummary.notes)
      ? rawSummary.notes
          .filter((n): n is Record<string, unknown> => Boolean(n && typeof n === 'object'))
          .map((n, idx) => ({
            id: typeof n.id === 'string' && n.id ? n.id : `note-${idx + 1}`,
            timeSec: toOptFiniteNum(n.timeSec) ?? 0,
            bt: toOptFiniteNum(n.bt) ?? 0,
            text: typeof n.text === 'string' ? n.text : '',
          }))
      : [];

    const lastPtSec = points.length > 0 ? points[points.length - 1].timeSec : 0;
    const durationSec = toOptFiniteNum(rawSummary.durationSec) ?? lastPtSec;
    const rorWindowSec = rawSummary.rorWindowSec === 60 ? 60 : 30;

    const normalized: BatchRecord = {
      id,
      schemaVersion: 1,
      appVersion:
        typeof rec.appVersion === 'string' && rec.appVersion
          ? rec.appVersion
          : 'v0.4.x',
      createdAtIso,
      updatedAtIso,
      sourceMode:
        rec.sourceMode === 'MOCK'
          ? 'MOCK'
          : rec.sourceMode === 'IMPORT'
            ? 'IMPORT'
            : 'LIVE',
      meta: {
        batchCode:
          typeof rawMeta.batchCode === 'string' && rawMeta.batchCode.trim()
            ? rawMeta.batchCode.trim()
            : id,
        beanName: typeof rawMeta.beanName === 'string' ? rawMeta.beanName : '',
        originProcess:
          typeof rawMeta.originProcess === 'string' ? rawMeta.originProcess : '',
        machineProfile:
          typeof rawMeta.machineProfile === 'string'
            ? rawMeta.machineProfile
            : '',
        greenWeightG: toOptFiniteNum(rawMeta.greenWeightG),
        roastedWeightG: toOptFiniteNum(rawMeta.roastedWeightG),
        weightLossPct: toOptFiniteNum(rawMeta.weightLossPct),
        roastLevel,
        rating: toOptFiniteNum(rawMeta.rating),
        cuppingNotes:
          typeof rawMeta.cuppingNotes === 'string' ? rawMeta.cuppingNotes : '',
      },
      summary: {
        version:
          typeof rawSummary.version === 'string' && rawSummary.version
            ? rawSummary.version
            : 'v0.4.x',
        exportedAtIso: toSafeIso(rawSummary.exportedAtIso, updatedAtIso),
        targetDtrPct: toOptFiniteNum(rawSummary.targetDtrPct) ?? 18,
        rorWindowSec,
        enableEt: Boolean(rawSummary.enableEt),
        durationSec,
        events,
        phases: {
          drySec: toOptFiniteNum(rawPhases.drySec),
          midSec: toOptFiniteNum(rawPhases.midSec),
          devSec: toOptFiniteNum(rawPhases.devSec),
          dryPct: toOptFiniteNum(rawPhases.dryPct),
          midPct: toOptFiniteNum(rawPhases.midPct),
          devPct: toOptFiniteNum(rawPhases.devPct),
        },
        notes,
        samples15s: Array.isArray(rawSummary.samples15s)
          ? (rawSummary.samples15s as BatchRecord['summary']['samples15s'])
          : [],
      },
      points,
    };

    const refId =
      typeof rec.referenceBatchId === 'string'
        ? rec.referenceBatchId
        : typeof rawSummary.referenceBatchId === 'string'
          ? rawSummary.referenceBatchId
          : undefined;
    const refLabel =
      typeof rec.referenceBatchLabel === 'string'
        ? rec.referenceBatchLabel
        : typeof rawSummary.referenceBatchLabel === 'string'
          ? rawSummary.referenceBatchLabel
          : undefined;
    const refChg =
      rec.referenceChargeTempC !== undefined
        ? toOptFiniteNum(rec.referenceChargeTempC)
        : rawSummary.referenceChargeTempC !== undefined
          ? toOptFiniteNum(rawSummary.referenceChargeTempC)
          : undefined;

    if (refId) {
      normalized.referenceBatchId = refId;
      normalized.summary.referenceBatchId = refId;
    }
    if (refLabel) {
      normalized.referenceBatchLabel = refLabel;
      normalized.summary.referenceBatchLabel = refLabel;
    }
    if (refChg !== undefined) {
      normalized.referenceChargeTempC = refChg;
      normalized.summary.referenceChargeTempC = refChg;
    }

    const rawBbp =
      rec.bbp && typeof rec.bbp === 'object'
        ? (rec.bbp as Record<string, unknown>)
        : rawSummary.bbp && typeof rawSummary.bbp === 'object'
          ? (rawSummary.bbp as Record<string, unknown>)
          : null;
    if (rawBbp) {
      const bbpDur = toOptFiniteNum(rawBbp.durationSec);
      if (bbpDur !== null && bbpDur >= 0) {
        const bbpObj = {
          durationSec: bbpDur,
          startTempC: toOptFiniteNum(rawBbp.startTempC),
          minTempC: toOptFiniteNum(rawBbp.minTempC),
          minTempAtSec: toOptFiniteNum(rawBbp.minTempAtSec),
          recoverySec: toOptFiniteNum(rawBbp.recoverySec),
          chargeTempC: toOptFiniteNum(rawBbp.chargeTempC),
        };
        normalized.bbp = bbpObj;
        normalized.summary.bbp = { ...bbpObj };
      }
    }

    if (Array.isArray(rec.modulators)) {
      const mods: ModulatorEvent[] = rec.modulators
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
        .map((m, idx): ModulatorEvent | null => {
          const ch = m.channel;
          const val = toOptFiniteNum(m.value);
          const timeSec = toOptFiniteNum(m.timeSec);
          if (
            (ch !== 'gas' && ch !== 'airflow' && ch !== 'drum') ||
            val === null ||
            timeSec === null
          ) {
            return null;
          }
          return {
            id: typeof m.id === 'string' && m.id ? m.id : `mod-${idx + 1}`,
            channel: ch as ModulatorChannel,
            value: val,
            timeSec,
            timestampMs: toOptFiniteNum(m.timestampMs) ?? 0,
          };
        })
        .filter((m): m is ModulatorEvent => m !== null);
      if (mods.length > 0) {
        normalized.modulators = mods;
      }
    }

    batches.push(normalized);
  }

  return {
    batches,
    totalInFile: rawList.length,
    invalidCount,
    internalDuplicateCount,
  };
}
