import type { BatchMetadata } from './batchTypes.ts';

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
