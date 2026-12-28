import type { BatchMetadata } from './batchTypes.ts';
import type { RoastSummary } from './roastEngine.ts';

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
