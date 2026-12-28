import type { BatchRecord } from './batchTypes.ts';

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
      appVersion: 'v0.5.0',
      exportedAtIso,
      batchCount: batches.length,
      batches,
    },
    null,
    2,
  );
}
