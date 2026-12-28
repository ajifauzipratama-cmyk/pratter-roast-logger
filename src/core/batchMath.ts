import type { BatchMetadata } from './batchTypes.ts';
import type {
  ModulatorChannel,
  ModulatorEvent,
  RoastPoint,
  RoastSummary,
} from './roastEngine.ts';

/**
 * Calculates weight loss percentage rounded to 1 decimal place.
 * Returns null if greenG or roastedG is missing, <= 0, non-finite, or roastedG > greenG.
 */
export function calculateWeightLossPct(
  greenG: number | null | undefined,
  roastedG: number | null | undefined,
): number | null {
  if (
    greenG === null ||
    greenG === undefined ||
    roastedG === null ||
    roastedG === undefined
  ) {
    return null;
  }
  if (!Number.isFinite(greenG) || !Number.isFinite(roastedG)) {
    return null;
  }
  if (greenG <= 0 || roastedG <= 0 || roastedG > greenG) {
    return null;
  }
  const pct = ((greenG - roastedG) / greenG) * 100;
  return Math.round(pct * 10) / 10;
}

/**
 * Generates sequential batch code for the local date in format YYYYMMDD-01, YYYYMMDD-02, ...
 */
export function generateNextBatchCode(
  date: Date,
  existingCodes: readonly string[],
): string {
  const yyyy = String(date.getFullYear());
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const prefix = `${yyyy}${mm}${dd}-`;

  let maxSeq = 0;
  for (const code of existingCodes) {
    if (!code.startsWith(prefix)) {
      continue;
    }
    const suffix = code.slice(prefix.length);
    if (!/^\d+$/.test(suffix)) {
      continue;
    }
    const seq = Number.parseInt(suffix, 10);
    if (Number.isFinite(seq) && seq > maxSeq) {
      maxSeq = seq;
    }
  }

  return `${prefix}${String(maxSeq + 1).padStart(2, '0')}`;
}

export function createDefaultBatchMetadata(
  batchCode: string,
  machineProfile: string,
): BatchMetadata {
  return {
    batchCode,
    beanName: '',
    originProcess: '',
    machineProfile,
    greenWeightG: null,
    roastedWeightG: null,
    weightLossPct: null,
    roastLevel: '',
    rating: null,
    cuppingNotes: '',
  };
}

export interface PhaseDurations {
  chgToTpSec: number | null;
  tpToDeSec: number | null;
  drySec: number | null;
  midSec: number | null;
  devSec: number | null;
}

function computeDeltaSec(
  startSec: number | undefined,
  endSec: number | undefined,
): number | null {
  if (startSec === undefined || endSec === undefined) {
    return null;
  }
  const d = endSec - startSec;
  if (!Number.isFinite(d) || d < 0) {
    return null;
  }
  return Math.round(d * 10) / 10;
}

/**
 * Calculates delta durations (seconds, rounded to 1 decimal) between roast events.
 * When `currentTimeSec` is provided, unclosed active phases measure up to `currentTimeSec`.
 */
export function calculatePhaseDurations(
  summary: Pick<RoastSummary, 'events'>,
  currentTimeSec?: number,
): PhaseDurations {
  const byType = (type: RoastSummary['events'][number]['type']) =>
    summary.events.find((e) => e.type === type);

  const chg = byType('CHARGE');
  const tp = byType('TP');
  const de = byType('DRY_END');
  const fc = byType('FC_START');
  const drop = byType('DROP');

  return {
    chgToTpSec: computeDeltaSec(chg?.timeSec, tp ? tp.timeSec : currentTimeSec),
    tpToDeSec: computeDeltaSec(tp?.timeSec, de ? de.timeSec : currentTimeSec),
    drySec: computeDeltaSec(chg?.timeSec, de ? de.timeSec : currentTimeSec),
    midSec: computeDeltaSec(de?.timeSec, fc ? fc.timeSec : currentTimeSec),
    devSec: computeDeltaSec(fc?.timeSec, drop ? drop.timeSec : currentTimeSec),
  };
}

export interface PhaseAvgRor {
  dry: number | null;
  mid: number | null;
  dev: number | null;
}

function computeSegmentAvgRor(
  start: { timeSec: number; bt: number } | undefined,
  end: { timeSec: number; bt: number } | undefined,
): number | null {
  if (!start || !end) {
    return null;
  }
  const dtSec = end.timeSec - start.timeSec;
  if (!Number.isFinite(dtSec) || dtSec <= 0) {
    return null;
  }
  const rate = (end.bt - start.bt) / (dtSec / 60);
  if (!Number.isFinite(rate)) {
    return null;
  }
  return Math.round(rate * 10) / 10;
}

/**
 * Calculates average RoR (°C/min, rounded to 1 decimal) per phase:
 * - dry: TP -> DRY_END (or currentPoint if DE absent)
 * - mid: DRY_END -> FC_START (or currentPoint if FC absent)
 * - dev: FC_START -> DROP (or currentPoint if DROP absent)
 */
export function calculatePhaseAvgRor(
  summary: Pick<RoastSummary, 'events'>,
  currentPoint?: { timeSec: number; bt: number },
): PhaseAvgRor {
  const byType = (type: RoastSummary['events'][number]['type']) =>
    summary.events.find((e) => e.type === type);

  const tp = byType('TP');
  const de = byType('DRY_END');
  const fc = byType('FC_START');
  const drop = byType('DROP');

  return {
    dry: computeSegmentAvgRor(tp, de ?? currentPoint),
    mid: computeSegmentAvgRor(de, fc ?? currentPoint),
    dev: computeSegmentAvgRor(fc, drop ?? currentPoint),
  };
}

export interface ReferenceDeviation {
  deltaBtC: number | null;
  deltaTimeSec: number | null;
}

/**
 * Linearly interpolates reference BT at `timeSec`.
 * - Skips invalid/non-finite points.
 * - Returns exact `p.bt` when `timeSec === p.timeSec` (even if `p.gapBefore === true`).
 * - Returns `null` when out of range or when `timeSec` falls strictly inside a `gapBefore: true` segment.
 */
export function interpolateReferenceBtAt(
  refPoints: readonly RoastPoint[],
  timeSec: number,
): number | null {
  if (!Number.isFinite(timeSec) || refPoints.length === 0) {
    return null;
  }

  const valid: RoastPoint[] = [];
  for (let i = 0; i < refPoints.length; i += 1) {
    const p = refPoints[i];
    if (p && Number.isFinite(p.timeSec) && Number.isFinite(p.bt)) {
      valid.push(p);
    }
  }

  if (valid.length === 0) {
    return null;
  }
  if (timeSec < valid[0].timeSec || timeSec > valid[valid.length - 1].timeSec) {
    return null;
  }

  for (let i = 0; i < valid.length; i += 1) {
    const p = valid[i];
    if (p.timeSec === timeSec) {
      return p.bt;
    }
    if (i > 0) {
      const prev = valid[i - 1];
      if (prev.timeSec < timeSec && timeSec < p.timeSec) {
        if (p.gapBefore) {
          return null;
        }
        const dt = p.timeSec - prev.timeSec;
        if (dt <= 0) {
          return null;
        }
        const ratio = (timeSec - prev.timeSec) / dt;
        return prev.bt + ratio * (p.bt - prev.bt);
      }
    }
  }

  return null;
}

/**
 * Estimates when the reference curve reached `targetBt` during the rising post-TP phase
 * (`refTpTimeSec` up to `refDropTimeSec` if present).
 * - Never crosses a `gapBefore: true` segment.
 * - Prevents division by zero on flat segments (`p2.bt === p1.bt`).
 */
export function estimateReferenceTimeAtBt(
  refPoints: readonly RoastPoint[],
  targetBt: number,
  refTpTimeSec: number | null | undefined,
  refDropTimeSec?: number | null,
): number | null {
  if (
    refTpTimeSec === null ||
    refTpTimeSec === undefined ||
    !Number.isFinite(refTpTimeSec) ||
    !Number.isFinite(targetBt)
  ) {
    return null;
  }

  const rising: RoastPoint[] = [];
  for (let i = 0; i < refPoints.length; i += 1) {
    const p = refPoints[i];
    if (!p || !Number.isFinite(p.timeSec) || !Number.isFinite(p.bt)) {
      continue;
    }
    if (p.timeSec < refTpTimeSec) {
      continue;
    }
    if (
      refDropTimeSec !== null &&
      refDropTimeSec !== undefined &&
      Number.isFinite(refDropTimeSec) &&
      p.timeSec > refDropTimeSec
    ) {
      continue;
    }
    rising.push(p);
  }

  if (rising.length < 2) {
    return null;
  }

  for (let i = 1; i < rising.length; i += 1) {
    const p1 = rising[i - 1];
    const p2 = rising[i];
    if (p2.gapBefore) {
      continue;
    }
    if (p2.bt === p1.bt) {
      if (targetBt === p1.bt) {
        return p1.timeSec;
      }
      continue;
    }
    if (p2.bt > p1.bt && targetBt >= p1.bt && targetBt <= p2.bt) {
      const ratio = (targetBt - p1.bt) / (p2.bt - p1.bt);
      return p1.timeSec + ratio * (p2.timeSec - p1.timeSec);
    }
  }

  return null;
}

/**
 * Computes deviation of live BT and roast pace vs the active reference curve.
 * - `deltaBtC`: positive = hotter than reference, negative = cooler.
 * - `deltaTimeSec`: computed only when `hasTp === true`; negative = ahead/faster than reference.
 */
export function computeReferenceDeviation(params: {
  elapsedSec: number;
  liveBt: number | null;
  hasTp: boolean;
  refPoints: readonly RoastPoint[];
  refTpTimeSec: number | null | undefined;
  refDropTimeSec?: number | null;
}): ReferenceDeviation {
  const { elapsedSec, liveBt, hasTp, refPoints, refTpTimeSec, refDropTimeSec } =
    params;

  if (
    liveBt === null ||
    !Number.isFinite(liveBt) ||
    !Number.isFinite(elapsedSec) ||
    refPoints.length === 0
  ) {
    return { deltaBtC: null, deltaTimeSec: null };
  }

  const refBtAt = interpolateReferenceBtAt(refPoints, elapsedSec);
  const deltaBtC =
    refBtAt !== null ? Math.round((liveBt - refBtAt) * 10) / 10 : null;

  let deltaTimeSec: number | null = null;
  if (hasTp) {
    const refTimeAtBt = estimateReferenceTimeAtBt(
      refPoints,
      liveBt,
      refTpTimeSec,
      refDropTimeSec,
    );
    if (refTimeAtBt !== null) {
      deltaTimeSec = Math.round(elapsedSec - refTimeAtBt);
    }
  }

  return { deltaBtC, deltaTimeSec };
}

/**
 * Builds a stepped series `{ x: timeSec, y: value }` for a single modulator channel,
 * sorted stably by `timeSec`, and extends the last value horizontally to `endTimeSec`
 * when `endTimeSec > last.x`. Returns `[]` if there are no valid events for the channel.
 */
export function buildModulatorStepSeries(
  events: readonly ModulatorEvent[],
  channel: ModulatorChannel,
  endTimeSec: number,
): Array<{ x: number; y: number }> {
  if (!Array.isArray(events) || events.length === 0) {
    return [];
  }

  const filtered: Array<{ x: number; y: number; idx: number }> = [];
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!ev || ev.channel !== channel) {
      continue;
    }
    if (
      !Number.isFinite(ev.timeSec) ||
      ev.timeSec < 0 ||
      !Number.isFinite(ev.value) ||
      ev.value < 0
    ) {
      continue;
    }
    filtered.push({ x: ev.timeSec, y: ev.value, idx: i });
  }

  if (filtered.length === 0) {
    return [];
  }

  filtered.sort((a, b) => (a.x !== b.x ? a.x - b.x : a.idx - b.idx));

  const series: Array<{ x: number; y: number }> = filtered.map((p) => ({
    x: p.x,
    y: p.y,
  }));

  const last = series[series.length - 1];
  if (Number.isFinite(endTimeSec) && endTimeSec > last.x) {
    series.push({ x: endTimeSec, y: last.y });
  }

  return series;
}

