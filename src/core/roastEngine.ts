export type RoastState = 'IDLE' | 'ROASTING' | 'COOLING' | 'FINISHED';

export type RoastEventType = 'CHARGE' | 'TP' | 'DRY_END' | 'FC_START' | 'DROP';

export type RoastEventSource = 'manual' | 'auto';

export type RoastAnomaly = 'CRASH' | 'FLICK' | null;

export interface RoastEvent {
  type: RoastEventType;
  label: string;
  timeSec: number;
  bt: number;
  et: number | null;
  source?: RoastEventSource;
  auto?: boolean;
}

export interface AutoEventNotice {
  id: number;
  type: RoastEventType | 'COOL_END';
  label: string;
  bt: number | null;
  timeSec: number;
}

export interface RoastNote {
  id: string;
  timeSec: number;
  bt: number;
  text: string;
}

export interface RoastPoint {
  timeSec: number;
  bt: number;
  et: number | null;
  ror: number | null;
  gapBefore?: boolean;
}

export interface ProjectionPoint {
  timeSec: number;
  bt: number;
}

export type DePredictionSource = 'baseline' | 'ror' | 'waiting' | null;

export interface DePrediction {
  etaDeSec: number | null;
  predictedDeSec: number | null;
  targetDeTempC: number;
  source: Exclude<DePredictionSource, null>;
  points: ProjectionPoint[];
}

export interface FcPrediction {
  targetBt: number;
  targetFcTempC: number;
  etaSec: number;
  etaFcSec: number;
  targetTimeSec: number;
  predictedFcSec: number;
  points: ProjectionPoint[];
}

export interface DtrTargetInfo {
  targetDtrPct: number;
  targetDropTimeSec: number;
  remainingSec: number;
  projectedDropBt: number;
  points: ProjectionPoint[];
}

export interface PhaseMetrics {
  drySec: number | null;
  midSec: number | null;
  devSec: number | null;
  dryPct: number | null;
  midPct: number | null;
  devPct: number | null;
}

export interface RoastEngineOptions {
  targetDtrPct: number;
  rorWindowSec: 30 | 60;
  enableEt: boolean;
  // v0.3.1-stage3 Auto-Events options
  autoChargeEnabled: boolean;
  autoChargeMinPreheatC: number;
  autoChargeDropC: number;
  autoChargeWindowSec: number;
  autoDryEndEnabled: boolean;
  autoDryEndTempC: number;
  autoFcReminderEnabled: boolean;
  autoFcReminderTempC: number;
  autoFcEnabled: boolean;
  autoFcTempC: number;
  autoDropEnabled: boolean;
  autoDropRequireFc: boolean;
  autoDropMinSec: number;
  autoDropDropC: number;
  autoDropWindowSec: number;
  autoDropPeakLookbackSec: number;
  autoEndDelaySec: number;
}

export interface BbpSummary {
  durationSec: number;
  startTempC: number | null;
  minTempC: number | null;
  minTempAtSec: number | null;
  recoverySec: number | null;
  chargeTempC: number | null;
}

export interface ActiveBbpState {
  startMs: number;
  durationSec: number;
  startTempC: number | null;
  minTempC: number | null;
  minTempAtSec: number | null;
  recoverySec: number | null;
}

export type ModulatorChannel = 'gas' | 'airflow' | 'drum';

export interface ModulatorEvent {
  id: string;
  channel: ModulatorChannel;
  value: number;
  timeSec: number;
  timestampMs: number;
}

export interface ModulatorPresets {
  gas: number[];
  airflow: number[];
  drum: number[];
}

export interface CurrentModulators {
  gas: number | null;
  airflow: number | null;
  drum: number | null;
}

export interface ReferenceBatchMeta {
  referenceBatchId: string;
  referenceBatchLabel: string;
  referenceChargeTempC: number | null;
}

export interface RoastSnapshot {
  state: RoastState;
  elapsedSec: number;
  bt: number | null;
  et: number | null;
  ror: number | null;
  lastTimestampMs: number | null;
  events: RoastEvent[];
  notes: RoastNote[];
  points: RoastPoint[];
  phases: PhaseMetrics;
  etaDeSec: number | null;
  predictedDeSec: number | null;
  targetDeTempC: number;
  dePredictionSource: DePredictionSource;
  dePredictionPoints: ProjectionPoint[];
  dePrediction: DePrediction | null;
  fcPrediction: FcPrediction | null;
  dtrTarget: DtrTargetInfo | null;
  anomaly: RoastAnomaly;
  anomalyReason: string | null;
  nextAction:
    | 'CHARGE'
    | 'DRY_END'
    | 'FC_START'
    | 'DROP'
    | 'COOL_END'
    | 'NEW_ROAST';
  canUndo: boolean;
  autoDroppedThisSample: boolean;
  lastAutoEvent: AutoEventNotice | null;
  fcReminderActive: boolean;
  fcReminderTriggeredThisSample: boolean;
  coolingRemainingSec: number | null;
  activeBbp: ActiveBbpState | null;
  lockedBbp: BbpSummary | null;
  modulators: ModulatorEvent[];
  currentModulators: CurrentModulators;
}

export interface RoastSummary {
  version: string;
  exportedAtIso: string;
  targetDtrPct: number;
  rorWindowSec: 30 | 60;
  enableEt: boolean;
  durationSec: number;
  events: RoastEvent[];
  phases: PhaseMetrics;
  notes: RoastNote[];
  samples15s: RoastPoint[];
  bbp?: BbpSummary;
  referenceBatchId?: string;
  referenceBatchLabel?: string;
  referenceChargeTempC?: number | null;
}

export interface RoastEngineSnapshot {
  schemaVersion: 1;
  state: RoastState;
  startTimestampMs: number | null;
  dropTimestampMs: number | null;
  lastTimestampMs: number | null;
  elapsedSec: number;
  coolingRemainingSec: number | null;
  lastBt: number | null;
  lastEt: number | null;
  lastRor: number | null;
  points: RoastPoint[];
  rawRorHistory: Array<{ timeSec: number; value: number }>;
  events: RoastEvent[];
  notes: RoastNote[];
  noteSeq: number;
  autoEventSeq: number;
  suppressedAutoEvents: RoastEventType[];
  fcReminderActive: boolean;
  tpConfirmed: boolean;
  tpMinBt: number | null;
  tpMinEt: number | null;
  tpMinTimeSec: number;
  tpHasDroppedEnough: boolean;
  tpRiseCount: number;
  postFcPeakRor: number | null;
  postFcHasDeclined: boolean;
  postGapStartTimeSec?: number | null;
  recoveryGraceUntilTimeSec?: number | null;
  lockedBbp?: BbpSummary | null;
  referenceMeta?: ReferenceBatchMeta | null;
  modulators?: ModulatorEvent[];
  modSeq?: number;
  options: RoastEngineOptions;
}

interface IdleSample {
  timestampMs: number;
  bt: number;
  et: number | null;
}

interface ActiveBbpInternal {
  startMs: number;
  lastMs: number;
  startTempC: number | null;
  minTempC: number | null;
  minTempAtSec: number | null;
}

const DEFAULT_FC_TARGET_BT = 195.0;
const IDLE_BUFFER_MAX_MS = 15_000;
const BBP_MAX_DURATION_SEC = 2700; // 45 minutes max
const TP_MIN_DROP_FROM_CHARGE = 3.0;
const TP_RISE_CONFIRM_DELTA = 0.8;
const TP_RISE_CONFIRM_SAMPLES = 3;
const TP_MIN_ELAPSED_SEC = 5;
const ROR_MA_SAMPLES = 5;

const EVENT_LABELS: Record<RoastEventType, string> = {
  CHARGE: 'CHARGE',
  TP: 'TP',
  DRY_END: 'DE',
  FC_START: 'FC',
  DROP: 'DROP',
};

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

/**
 * Pure smoothed RoR calculation (delta window + clamp [-40, 45] + 5-sample SMA).
 * Reused by both live RoastEngine and clean-room profile importers so RoR formulas live in one place.
 */
export function computeSmoothedRorSample(
  points: readonly RoastPoint[],
  rawRorHistory: Array<{ timeSec: number; value: number }>,
  timeSec: number,
  bt: number,
  windowSec: 30 | 60,
  minSampleTime = 0,
): number | null {
  const segElapsed = timeSec - minSampleTime;
  const targetPastTime = timeSec - windowSec;
  let refPoint: RoastPoint | null = null;

  if (points.length > 0 && segElapsed >= 10) {
    if (segElapsed >= windowSec) {
      let bestDiff = Number.POSITIVE_INFINITY;
      for (let i = 0; i < points.length; i += 1) {
        const p = points[i];
        if (p.timeSec < minSampleTime) {
          continue;
        }
        const diff = Math.abs(p.timeSec - targetPastTime);
        if (diff <= bestDiff) {
          bestDiff = diff;
          refPoint = p;
        }
      }
    } else {
      for (let i = 0; i < points.length; i += 1) {
        const p = points[i];
        if (p.timeSec >= minSampleTime) {
          if (timeSec - p.timeSec >= 10) {
            refPoint = p;
          }
          break;
        }
      }
    }
  }

  if (!refPoint) {
    return null;
  }

  const dt = timeSec - refPoint.timeSec;
  if (!Number.isFinite(dt) || dt < 5) {
    return null;
  }

  const rawRor = ((bt - refPoint.bt) / dt) * 60;
  const clampedRor = clamp(rawRor, -40, 45);
  rawRorHistory.push({ timeSec, value: clampedRor });

  const slice = rawRorHistory.slice(-ROR_MA_SAMPLES);
  let sum = 0;
  for (let i = 0; i < slice.length; i += 1) {
    sum += slice[i].value;
  }
  return sum / slice.length;
}

/**
 * Pure phase duration & percentage calculation from roast events.
 */
export function computePhaseMetrics(
  events: readonly RoastEvent[],
  fallbackElapsedSec: number,
  isIdle = false,
): PhaseMetrics {
  const drop = events.find((e) => e.type === 'DROP');
  const totalSec = drop ? drop.timeSec : fallbackElapsedSec;
  const de = events.find((e) => e.type === 'DRY_END');
  const fc = events.find((e) => e.type === 'FC_START');

  if (totalSec <= 0 || isIdle) {
    return {
      drySec: null,
      midSec: null,
      devSec: null,
      dryPct: null,
      midPct: null,
      devPct: null,
    };
  }

  const drySec = de ? de.timeSec : totalSec;
  const midSec = de
    ? fc
      ? Math.max(0, fc.timeSec - de.timeSec)
      : Math.max(0, totalSec - de.timeSec)
    : null;
  const devSec = fc ? Math.max(0, totalSec - fc.timeSec) : null;

  return {
    drySec: round1(drySec),
    midSec: midSec !== null ? round1(midSec) : null,
    devSec: devSec !== null ? round1(devSec) : null,
    dryPct: round1((drySec / totalSec) * 100),
    midPct: midSec !== null ? round1((midSec / totalSec) * 100) : null,
    devPct: devSec !== null ? round1((devSec / totalSec) * 100) : null,
  };
}

/**
 * Pure 15-second bucket-threshold downsampling (works reliably for 1 Hz, 3 s, or jittered sampling).
 * Always keeps the final point if it was not already captured by a bucket boundary.
 */
export function downsamplePoints15s(
  points: readonly RoastPoint[],
): RoastPoint[] {
  const samples15s: RoastPoint[] = [];
  let nextBucket = 0;
  for (const pt of points) {
    if (pt.timeSec >= nextBucket) {
      samples15s.push({ ...pt });
      while (nextBucket <= pt.timeSec) {
        nextBucket += 15;
      }
    }
  }
  if (points.length > 0) {
    const last = points[points.length - 1];
    const prev = samples15s[samples15s.length - 1];
    if (!prev || prev.timeSec !== last.timeSec) {
      samples15s.push({ ...last });
    }
  }
  return samples15s;
}

export class RoastEngine {
  private options: RoastEngineOptions;

  private state: RoastState = 'IDLE';
  private chargeTimestampMs: number | null = null;
  private dropTimestampMs: number | null = null;
  private lastTimestampMs: number | null = null;
  private lastBt: number | null = null;
  private lastEt: number | null = null;
  private lastRor: number | null = null;
  private elapsedSec = 0;

  private idleBuffer: IdleSample[] = [];
  private points: RoastPoint[] = [];
  private rawRorHistory: Array<{ timeSec: number; value: number }> = [];
  private events: RoastEvent[] = [];
  private notes: RoastNote[] = [];
  private modulators: ModulatorEvent[] = [];
  private noteSeq = 1;
  private modSeq = 1;
  private autoEventSeq = 1;

  // Anti-retrigger guard after UNDO
  private suppressedAutoEvents: Set<RoastEventType> = new Set();

  // Semi-auto FC reminder state
  private fcReminderActive = false;

  // Persistent local-history baseline for DE prediction (never cleared on stop/new roast)
  private baselineDeSec: number | null = null;

  // Active reference metadata (persisted across stop/new roast until changed/cleared)
  private activeReferenceMeta: ReferenceBatchMeta | null = null;
  private batchReferenceMeta: ReferenceBatchMeta | null = null;

  // Between Batch Protocol (BBP) state
  private activeBbp: ActiveBbpInternal | null = null;
  private lockedBbp: BbpSummary | null = null;

  // Auto-TP state
  private tpConfirmed = false;
  private tpMinBt = Number.POSITIVE_INFINITY;
  private tpMinEt: number | null = null;
  private tpMinTimeSec = 0;
  private tpHasDroppedEnough = false;
  private tpRiseCount = 0;

  // Post-FC anomaly trackers
  private postFcPeakRor: number | null = null;
  private postFcHasDeclined = false;
  private flickStartTimeSec: number | null = null;
  private flickStartRor: number | null = null;
  private prevPostFcRor: number | null = null;

  // USB gap & grace period trackers (prevent false Auto-Drop/CRASH/FLICK across disconnect gaps)
  private postGapStartTimeSec: number | null = null;
  private recoveryGraceUntilTimeSec: number | null = null;

  constructor(options: Partial<RoastEngineOptions> = {}) {
    this.options = {
      targetDtrPct: clamp(options.targetDtrPct ?? 18, 5, 40),
      rorWindowSec: options.rorWindowSec === 60 ? 60 : 30,
      enableEt: Boolean(options.enableEt),
      autoChargeEnabled: options.autoChargeEnabled ?? true,
      autoChargeMinPreheatC: clamp(options.autoChargeMinPreheatC ?? 130, 80, 250),
      autoChargeDropC: clamp(options.autoChargeDropC ?? 4.0, 2, 15),
      autoChargeWindowSec: clamp(options.autoChargeWindowSec ?? 4, 2, 10),
      autoDryEndEnabled: options.autoDryEndEnabled ?? true,
      autoDryEndTempC: clamp(options.autoDryEndTempC ?? 150, 120, 180),
      autoFcReminderEnabled: options.autoFcReminderEnabled ?? true,
      autoFcReminderTempC: clamp(options.autoFcReminderTempC ?? 193, 170, 215),
      autoFcEnabled: options.autoFcEnabled ?? false,
      autoFcTempC: clamp(options.autoFcTempC ?? 195, 175, 220),
      autoDropEnabled: options.autoDropEnabled ?? true,
      autoDropRequireFc: options.autoDropRequireFc ?? true,
      autoDropMinSec: clamp(options.autoDropMinSec ?? 180, 60, 900),
      autoDropDropC: clamp(options.autoDropDropC ?? 5.0, 2, 20),
      autoDropWindowSec: clamp(options.autoDropWindowSec ?? 5, 1, 10),
      autoDropPeakLookbackSec: clamp(options.autoDropPeakLookbackSec ?? 20, 5, 45),
      autoEndDelaySec: clamp(options.autoEndDelaySec ?? 15, 0, 300),
    };
  }

  updateOptions(next: Partial<RoastEngineOptions>): void {
    if (next.targetDtrPct !== undefined) {
      this.options.targetDtrPct = clamp(next.targetDtrPct, 5, 40);
    }
    if (next.rorWindowSec !== undefined) {
      this.options.rorWindowSec = next.rorWindowSec === 60 ? 60 : 30;
    }
    if (next.enableEt !== undefined) {
      this.options.enableEt = Boolean(next.enableEt);
    }
    if (next.autoChargeEnabled !== undefined) {
      this.options.autoChargeEnabled = Boolean(next.autoChargeEnabled);
    }
    if (next.autoChargeMinPreheatC !== undefined) {
      this.options.autoChargeMinPreheatC = clamp(next.autoChargeMinPreheatC, 80, 250);
    }
    if (next.autoChargeDropC !== undefined) {
      this.options.autoChargeDropC = clamp(next.autoChargeDropC, 2, 15);
    }
    if (next.autoChargeWindowSec !== undefined) {
      this.options.autoChargeWindowSec = clamp(next.autoChargeWindowSec, 2, 10);
    }
    if (next.autoDryEndEnabled !== undefined) {
      this.options.autoDryEndEnabled = Boolean(next.autoDryEndEnabled);
    }
    if (next.autoDryEndTempC !== undefined) {
      this.options.autoDryEndTempC = clamp(next.autoDryEndTempC, 120, 180);
    }
    if (next.autoFcReminderEnabled !== undefined) {
      this.options.autoFcReminderEnabled = Boolean(next.autoFcReminderEnabled);
    }
    if (next.autoFcReminderTempC !== undefined) {
      this.options.autoFcReminderTempC = clamp(next.autoFcReminderTempC, 170, 215);
    }
    if (next.autoFcEnabled !== undefined) {
      this.options.autoFcEnabled = Boolean(next.autoFcEnabled);
    }
    if (next.autoFcTempC !== undefined) {
      this.options.autoFcTempC = clamp(next.autoFcTempC, 175, 220);
    }
    if (next.autoDropEnabled !== undefined) {
      this.options.autoDropEnabled = Boolean(next.autoDropEnabled);
    }
    if (next.autoDropRequireFc !== undefined) {
      this.options.autoDropRequireFc = Boolean(next.autoDropRequireFc);
    }
    if (next.autoDropMinSec !== undefined) {
      this.options.autoDropMinSec = clamp(next.autoDropMinSec, 60, 900);
    }
    if (next.autoDropDropC !== undefined) {
      this.options.autoDropDropC = clamp(next.autoDropDropC, 2, 20);
    }
    if (next.autoDropWindowSec !== undefined) {
      this.options.autoDropWindowSec = clamp(next.autoDropWindowSec, 1, 10);
    }
    if (next.autoDropPeakLookbackSec !== undefined) {
      this.options.autoDropPeakLookbackSec = clamp(next.autoDropPeakLookbackSec, 5, 45);
    }
    if (next.autoEndDelaySec !== undefined) {
      this.options.autoEndDelaySec = clamp(next.autoEndDelaySec, 0, 300);
    }
  }

  /**
   * Sets average DE duration (seconds) from recent local LIVE batches.
   * Deliberately NOT reset on stopRoast(), resetForNewRoast(), or CHARGE.
   */
  setBaselineDeSec(sec: number | null): void {
    this.baselineDeSec =
      sec !== null && Number.isFinite(sec) && sec > 0 ? round1(sec) : null;
  }

  /**
   * Sets active reference metadata copied onto newly started batches at CHARGE.
   * Persists across stopRoast() and resetForNewRoast() until explicitly changed or cleared.
   */
  setActiveReferenceMeta(meta: ReferenceBatchMeta | null): void {
    this.activeReferenceMeta = meta ? { ...meta } : null;
  }

  clearBbp(): void {
    this.activeBbp = null;
  }

  getActiveBbpState(): ActiveBbpState | null {
    if (!this.activeBbp) {
      return null;
    }
    const durationSec = Math.max(
      0,
      round1((this.activeBbp.lastMs - this.activeBbp.startMs) / 1000),
    );
    const recoverySec =
      this.activeBbp.minTempAtSec !== null
        ? Math.max(0, round1(durationSec - this.activeBbp.minTempAtSec))
        : null;
    return {
      startMs: this.activeBbp.startMs,
      durationSec,
      startTempC: this.activeBbp.startTempC,
      minTempC: this.activeBbp.minTempC,
      minTempAtSec: this.activeBbp.minTempAtSec,
      recoverySec,
    };
  }

  restoreActiveBbp(
    saved: {
      startMs: number;
      startTempC: number | null;
      minTempC: number | null;
      minTempAtSec: number | null;
    },
    nowMs: number,
  ): boolean {
    if (
      !Number.isFinite(saved.startMs) ||
      !Number.isFinite(nowMs) ||
      nowMs < saved.startMs
    ) {
      this.activeBbp = null;
      return false;
    }
    const elapsedSec = (nowMs - saved.startMs) / 1000;
    if (elapsedSec > BBP_MAX_DURATION_SEC) {
      this.activeBbp = null;
      return false;
    }
    this.activeBbp = {
      startMs: saved.startMs,
      lastMs: nowMs,
      startTempC:
        saved.startTempC !== null && Number.isFinite(saved.startTempC)
          ? round1(saved.startTempC)
          : null,
      minTempC:
        saved.minTempC !== null &&
        Number.isFinite(saved.minTempC) &&
        saved.minTempC > 0
          ? round1(saved.minTempC)
          : null,
      minTempAtSec:
        saved.minTempAtSec !== null &&
        Number.isFinite(saved.minTempAtSec) &&
        saved.minTempAtSec >= 0 &&
        saved.minTempAtSec <= elapsedSec
          ? round1(saved.minTempAtSec)
          : null,
    };
    return true;
  }

  private startBbp(dropTimestampMs: number, dropBt: number): void {
    this.activeBbp = {
      startMs: dropTimestampMs,
      lastMs: dropTimestampMs,
      startTempC: round1(dropBt),
      minTempC: null,
      minTempAtSec: null,
    };
  }

  private updateBbpFromReading(timestampMs: number, bt: number): void {
    if (!this.activeBbp) {
      return;
    }
    if (!Number.isFinite(bt) || bt <= 0) {
      return;
    }
    const elapsedSec = Math.max(0, (timestampMs - this.activeBbp.startMs) / 1000);
    if (elapsedSec > BBP_MAX_DURATION_SEC) {
      this.activeBbp = null;
      return;
    }
    if (timestampMs > this.activeBbp.lastMs) {
      this.activeBbp.lastMs = timestampMs;
    }
    if (this.activeBbp.minTempC === null || bt < this.activeBbp.minTempC) {
      this.activeBbp.minTempC = round1(bt);
      this.activeBbp.minTempAtSec = round1(elapsedSec);
    }
  }

  private lockBbpForCharge(chargeTimestampMs: number, chargeBt: number): void {
    this.lockedBbp = null;
    if (!this.activeBbp) {
      return;
    }
    const rawDur = (chargeTimestampMs - this.activeBbp.startMs) / 1000;
    const durationSec = round1(rawDur);
    if (durationSec > 0 && durationSec <= BBP_MAX_DURATION_SEC) {
      const validMinAt =
        this.activeBbp.minTempAtSec !== null &&
        this.activeBbp.minTempAtSec >= 0 &&
        this.activeBbp.minTempAtSec <= durationSec
          ? this.activeBbp.minTempAtSec
          : null;
      const validMinC = validMinAt !== null ? this.activeBbp.minTempC : null;
      const recoverySec =
        validMinAt !== null ? Math.max(0, round1(durationSec - validMinAt)) : null;
      this.lockedBbp = {
        durationSec,
        startTempC: this.activeBbp.startTempC,
        minTempC: validMinC,
        minTempAtSec: validMinAt,
        recoverySec,
        chargeTempC: round1(chargeBt),
      };
    }
    this.activeBbp = null;
  }

  private captureReferenceMetaForBatch(): void {
    this.batchReferenceMeta = this.activeReferenceMeta
      ? { ...this.activeReferenceMeta }
      : null;
  }

  private getEvent(type: RoastEventType): RoastEvent | undefined {
    return this.events.find((e) => e.type === type);
  }

  private createAutoNotice(
    type: RoastEventType | 'COOL_END',
    label: string,
    bt: number | null,
    timeSec: number,
  ): AutoEventNotice {
    return {
      id: this.autoEventSeq++,
      type,
      label,
      bt: bt !== null ? round1(bt) : null,
      timeSec: round1(timeSec),
    };
  }

  private resetTpTracker(): void {
    this.tpConfirmed = false;
    this.tpMinBt = Number.POSITIVE_INFINITY;
    this.tpMinEt = null;
    this.tpMinTimeSec = 0;
    this.tpHasDroppedEnough = false;
    this.tpRiseCount = 0;
  }

  private resetPostFcTrackers(): void {
    this.postFcPeakRor = null;
    this.postFcHasDeclined = false;
    this.flickStartTimeSec = null;
    this.flickStartRor = null;
    this.prevPostFcRor = null;
  }

  pushReading(reading: {
    bt: number;
    et: number | null;
    timestampMs: number;
  }): RoastSnapshot {
    const { bt, et, timestampMs } = reading;
    const prevTimestampMs = this.lastTimestampMs;
    const prevBt = this.lastBt;
    this.lastTimestampMs = timestampMs;
    this.lastBt = bt;
    this.lastEt = this.options.enableEt ? et : null;

    let autoDroppedThisSample = false;
    let lastAutoEvent: AutoEventNotice | null = null;
    let fcReminderTriggeredThisSample = false;

    if (this.state === 'IDLE') {
      // Keep 15s rolling buffer for Auto-Charge backdate
      this.idleBuffer.push({ timestampMs, bt, et: this.lastEt });
      const cutoff = timestampMs - IDLE_BUFFER_MAX_MS;
      while (this.idleBuffer.length > 0 && this.idleBuffer[0].timestampMs < cutoff) {
        this.idleBuffer.shift();
      }

      const autoChargeNotice = this.tryAutoCharge(timestampMs, bt);
      if (autoChargeNotice) {
        lastAutoEvent = autoChargeNotice;
      } else {
        // Update BBP only when Auto-Charge did NOT lock it onto the new batch
        this.updateBbpFromReading(timestampMs, bt);
      }
    } else if (this.state === 'ROASTING' && this.chargeTimestampMs !== null) {
      const timeSec = Math.max(0, (timestampMs - this.chargeTimestampMs) / 1000);
      this.elapsedSec = timeSec;

      const isGap =
        prevTimestampMs !== null &&
        this.points.length > 0 &&
        (timestampMs - prevTimestampMs) / 1000 > 3.0;

      if (isGap) {
        this.postGapStartTimeSec = timeSec;
        this.recoveryGraceUntilTimeSec = timeSec + 15;
        this.rawRorHistory = [];
        this.flickStartTimeSec = null;
        this.flickStartRor = null;
        this.prevPostFcRor = null;
      }

      const ror = this.computeSmoothedRor(timeSec, bt);
      this.lastRor = ror;

      this.points.push({
        timeSec: round1(timeSec),
        bt: round1(bt),
        et: this.lastEt !== null ? round1(this.lastEt) : null,
        ror: ror !== null ? round1(ror) : null,
        ...(isGap ? { gapBefore: true } : {}),
      });

      this.updateAutoTp(timeSec, bt, this.lastEt);

      const isRisingOrFlat = prevBt !== null && bt >= prevBt;

      // Auto-Dry End (only after TP, before DE/FC)
      if (
        this.options.autoDryEndEnabled &&
        this.tpConfirmed &&
        !this.getEvent('DRY_END') &&
        !this.getEvent('FC_START') &&
        !this.suppressedAutoEvents.has('DRY_END') &&
        isRisingOrFlat &&
        bt >= this.options.autoDryEndTempC
      ) {
        this.insertEventSorted({
          type: 'DRY_END',
          label: EVENT_LABELS.DRY_END,
          timeSec: round1(timeSec),
          bt: round1(bt),
          et: this.lastEt !== null ? round1(this.lastEt) : null,
          source: 'auto',
          auto: true,
        });
        lastAutoEvent = this.createAutoNotice(
          'DRY_END',
          'AUTO DRY END',
          bt,
          timeSec,
        );
      }

      // Semi-auto FC Reminder (visual + 1x voice, does NOT mark FC_START)
      if (
        this.options.autoFcReminderEnabled &&
        this.tpConfirmed &&
        !this.getEvent('FC_START') &&
        !this.fcReminderActive &&
        isRisingOrFlat &&
        bt >= this.options.autoFcReminderTempC
      ) {
        this.fcReminderActive = true;
        fcReminderTriggeredThisSample = true;
      }

      // Optional Auto-FC Start (default OFF)
      if (
        this.options.autoFcEnabled &&
        this.tpConfirmed &&
        !this.getEvent('FC_START') &&
        !this.suppressedAutoEvents.has('FC_START') &&
        isRisingOrFlat &&
        bt >= this.options.autoFcTempC
      ) {
        this.recordFcStartInternal(timeSec, bt, this.lastEt, 'auto');
        lastAutoEvent = this.createAutoNotice(
          'FC_START',
          'AUTO FC',
          bt,
          timeSec,
        );
      }

      // Auto-Drop + Backdate to peak within window
      const dropNotice = this.tryAutoDrop(timestampMs, timeSec, bt);
      if (dropNotice) {
        autoDroppedThisSample = true;
        lastAutoEvent = dropNotice;
      }
    } else if (
      this.state === 'COOLING' &&
      this.chargeTimestampMs !== null &&
      this.dropTimestampMs !== null
    ) {
      this.lastRor = null;
      // Keep drawing cooling tail, while keeping `elapsedSec` LOCKED at DROP time.
      const tailTimeSec = Math.max(0, (timestampMs - this.chargeTimestampMs) / 1000);
      this.points.push({
        timeSec: round1(tailTimeSec),
        bt: round1(bt),
        et: this.lastEt !== null ? round1(this.lastEt) : null,
        ror: null,
      });

      this.updateBbpFromReading(timestampMs, bt);

      const coolingElapsedSec = (timestampMs - this.dropTimestampMs) / 1000;
      if (coolingElapsedSec >= this.options.autoEndDelaySec) {
        this.state = 'FINISHED';
        lastAutoEvent = this.createAutoNotice(
          'COOL_END',
          'SESI SELESAI',
          bt,
          this.elapsedSec,
        );
      }
    } else if (this.state === 'FINISHED') {
      this.lastRor = null;
      this.updateBbpFromReading(timestampMs, bt);
    }

    return this.buildSnapshot({
      autoDroppedThisSample,
      lastAutoEvent,
      fcReminderTriggeredThisSample,
    });
  }

  private tryAutoCharge(
    currentTimestampMs: number,
    currentBt: number,
  ): AutoEventNotice | null {
    if (
      !this.options.autoChargeEnabled ||
      this.suppressedAutoEvents.has('CHARGE') ||
      this.idleBuffer.length < 2
    ) {
      return null;
    }

    const windowMs = this.options.autoChargeWindowSec * 1000;
    let peakIdx = -1;
    let peakSample: IdleSample | null = null;

    for (let i = 0; i < this.idleBuffer.length; i += 1) {
      const sample = this.idleBuffer[i];
      if (sample.timestampMs >= currentTimestampMs) {
        continue;
      }
      const ageMs = currentTimestampMs - sample.timestampMs;
      if (ageMs <= windowMs) {
        if (!peakSample || sample.bt > peakSample.bt) {
          peakSample = sample;
          peakIdx = i;
        }
      }
    }

    if (!peakSample || peakIdx === -1) {
      return null;
    }

    if (peakSample.bt < this.options.autoChargeMinPreheatC) {
      return null;
    }

    if (peakSample.bt - currentBt < this.options.autoChargeDropC) {
      return null;
    }

    // Backdate CHARGE to peak sample and replay intermediate buffer readings
    const replaySamples = this.idleBuffer.slice(peakIdx);
    this.idleBuffer = [];
    this.suppressedAutoEvents.delete('DRY_END');
    this.suppressedAutoEvents.delete('FC_START');
    this.suppressedAutoEvents.delete('DROP');

    this.lockBbpForCharge(peakSample.timestampMs, peakSample.bt);
    this.captureReferenceMetaForBatch();

    this.state = 'ROASTING';
    this.chargeTimestampMs = peakSample.timestampMs;
    this.dropTimestampMs = null;
    this.elapsedSec = 0;
    this.lastRor = null;
    this.fcReminderActive = false;
    this.points = [];
    this.rawRorHistory = [];
    this.notes = [];
    this.modulators = [];
    this.modSeq = 1;
    this.resetTpTracker();
    this.resetPostFcTrackers();
    this.postGapStartTimeSec = null;
    this.recoveryGraceUntilTimeSec = null;

    this.events = [
      {
        type: 'CHARGE',
        label: EVENT_LABELS.CHARGE,
        timeSec: 0,
        bt: round1(peakSample.bt),
        et: peakSample.et !== null ? round1(peakSample.et) : null,
        source: 'auto',
        auto: true,
      },
    ];

    for (const sample of replaySamples) {
      const timeSec = Math.max(0, (sample.timestampMs - peakSample.timestampMs) / 1000);
      this.elapsedSec = timeSec;
      const ror = this.computeSmoothedRor(timeSec, sample.bt);
      this.lastRor = ror;
      this.points.push({
        timeSec: round1(timeSec),
        bt: round1(sample.bt),
        et: sample.et !== null ? round1(sample.et) : null,
        ror: ror !== null ? round1(ror) : null,
      });
      this.updateAutoTp(timeSec, sample.bt, sample.et);
    }

    return this.createAutoNotice('CHARGE', 'AUTO CHARGE', peakSample.bt, 0);
  }

  private tryAutoDrop(
    currentTimestampMs: number,
    currentTimeSec: number,
    currentBt: number,
  ): AutoEventNotice | null {
    if (
      !this.options.autoDropEnabled ||
      this.suppressedAutoEvents.has('DROP') ||
      currentTimeSec < this.options.autoDropMinSec
    ) {
      return null;
    }

    if (this.options.autoDropRequireFc && !this.getEvent('FC_START')) {
      return null;
    }

    if (this.chargeTimestampMs === null || this.points.length < 2) {
      return null;
    }

    // Never compare pre-gap BT against post-gap BT (prevents false Auto-Drop on USB reconnect).
    let effectiveMinSampleTime = this.postGapStartTimeSec ?? 0;
    for (let i = this.points.length - 1; i >= 0; i -= 1) {
      const pt = this.points[i];
      if (pt.gapBefore) {
        if (pt.timeSec > effectiveMinSampleTime) {
          effectiveMinSampleTime = pt.timeSec;
        }
        break;
      }
    }
    if (
      effectiveMinSampleTime > 0 &&
      currentTimeSec - effectiveMinSampleTime < this.options.autoDropWindowSec
    ) {
      return null;
    }

    const fcEv = this.getEvent('FC_START');
    const tpEv = this.getEvent('TP');

    // Step A: Primary short-window trigger (+0.5s jitter tolerance for ms rounding)
    const shortWindowLimitSec = this.options.autoDropWindowSec + 0.5;
    let windowPeak: RoastPoint | null = null;
    for (let i = 0; i < this.points.length; i += 1) {
      const pt = this.points[i];
      if (pt.timeSec < effectiveMinSampleTime || pt.timeSec >= currentTimeSec) {
        continue;
      }
      if (currentTimeSec - pt.timeSec <= shortWindowLimitSec) {
        if (!windowPeak || pt.bt > windowPeak.bt) {
          windowPeak = pt;
        }
      }
    }
    const shortWindowTriggered =
      windowPeak !== null &&
      windowPeak.bt - currentBt >= this.options.autoDropDropC;

    // Step B: Lookback peak & gradual-drop fallback (never before FC_START, TP, or any gapBefore)
    const lowerBound = Math.max(
      0,
      effectiveMinSampleTime,
      currentTimeSec - this.options.autoDropPeakLookbackSec,
      fcEv ? fcEv.timeSec : 0,
      tpEv ? tpEv.timeSec : 0,
    );

    let lookbackPeak: RoastPoint | null = null;
    for (let i = 0; i < this.points.length; i += 1) {
      const pt = this.points[i];
      if (pt.timeSec < lowerBound || pt.timeSec >= currentTimeSec) {
        continue;
      }
      if (!lookbackPeak || pt.bt >= lookbackPeak.bt) {
        lookbackPeak = pt;
      }
    }

    const gradualFallbackThreshold = Math.max(
      12,
      this.options.autoDropDropC * 1.8,
    );
    const hasPostTp = this.tpConfirmed || Boolean(tpEv);
    const gradualTriggered =
      hasPostTp &&
      lookbackPeak !== null &&
      lookbackPeak.bt - currentBt >= gradualFallbackThreshold;

    if (!shortWindowTriggered && !gradualTriggered) {
      return null;
    }

    const chosenPeak = lookbackPeak ?? windowPeak;
    if (!chosenPeak) {
      return null;
    }

    // Step C: Backdate DROP, elapsedSec, phases/DTR%, and cooling delay to chosenPeak
    const dropTimeSec = round1(chosenPeak.timeSec);
    const dropTimestampMs = this.chargeTimestampMs + Math.round(dropTimeSec * 1000);
    this.dropTimestampMs = dropTimestampMs;
    this.elapsedSec = dropTimeSec;

    this.insertEventSorted({
      type: 'DROP',
      label: EVENT_LABELS.DROP,
      timeSec: dropTimeSec,
      bt: round1(chosenPeak.bt),
      et: chosenPeak.et !== null ? round1(chosenPeak.et) : null,
      source: 'auto',
      auto: true,
    });

    // Step D: Clear false post-peak CRASH/FLICK trackers & stale RoR triggered during dump slope
    this.resetPostFcTrackers();
    this.lastRor = null;
    this.startBbp(dropTimestampMs, chosenPeak.bt);

    const coolingElapsedSec = (currentTimestampMs - dropTimestampMs) / 1000;
    if (this.options.autoEndDelaySec > 0 && coolingElapsedSec < this.options.autoEndDelaySec) {
      this.state = 'COOLING';
    } else {
      this.state = 'FINISHED';
    }

    return this.createAutoNotice('DROP', 'AUTO DROP', chosenPeak.bt, dropTimeSec);
  }

  private computeSmoothedRor(timeSec: number, bt: number): number | null {
    return computeSmoothedRorSample(
      this.points,
      this.rawRorHistory,
      timeSec,
      bt,
      this.options.rorWindowSec,
      this.postGapStartTimeSec ?? 0,
    );
  }

  private updateAutoTp(timeSec: number, bt: number, et: number | null): void {
    if (this.tpConfirmed || this.getEvent('TP')) {
      return;
    }
    const charge = this.getEvent('CHARGE');
    if (!charge) {
      return;
    }

    if (!this.tpHasDroppedEnough) {
      if (charge.bt - bt >= TP_MIN_DROP_FROM_CHARGE) {
        this.tpHasDroppedEnough = true;
        this.tpMinBt = bt;
        this.tpMinEt = et;
        this.tpMinTimeSec = timeSec;
        this.tpRiseCount = 0;
      }
      return;
    }

    if (bt < this.tpMinBt) {
      this.tpMinBt = bt;
      this.tpMinEt = et;
      this.tpMinTimeSec = timeSec;
      this.tpRiseCount = 0;
      return;
    }

    if (
      this.tpMinTimeSec >= TP_MIN_ELAPSED_SEC &&
      bt - this.tpMinBt >= TP_RISE_CONFIRM_DELTA
    ) {
      this.tpRiseCount += 1;
      if (this.tpRiseCount >= TP_RISE_CONFIRM_SAMPLES) {
        this.tpConfirmed = true;
        this.insertEventSorted({
          type: 'TP',
          label: EVENT_LABELS.TP,
          timeSec: round1(this.tpMinTimeSec),
          bt: round1(this.tpMinBt),
          et: this.tpMinEt !== null ? round1(this.tpMinEt) : null,
          source: 'auto',
          auto: true,
        });
      }
    } else {
      this.tpRiseCount = 0;
    }
  }

  private insertEventSorted(event: RoastEvent): void {
    this.events.push(event);
    this.events.sort((a, b) => a.timeSec - b.timeSec);
  }

  private recordFcStartInternal(
    timeSec: number,
    bt: number,
    et: number | null,
    source: RoastEventSource,
  ): void {
    this.fcReminderActive = false;
    this.resetPostFcTrackers();
    if (this.lastRor !== null) {
      this.postFcPeakRor = this.lastRor;
      this.prevPostFcRor = this.lastRor;
    }
    this.insertEventSorted({
      type: 'FC_START',
      label: EVENT_LABELS.FC_START,
      timeSec: round1(timeSec),
      bt: round1(bt),
      et: et !== null ? round1(et) : null,
      source,
      auto: source === 'auto',
    });
  }

  markCharge(): boolean {
    if (this.state !== 'IDLE') {
      return false;
    }
    if (this.lastBt === null || this.lastTimestampMs === null) {
      return false;
    }

    this.lockBbpForCharge(this.lastTimestampMs, this.lastBt);
    this.captureReferenceMetaForBatch();

    this.suppressedAutoEvents.clear();
    this.idleBuffer = [];
    this.state = 'ROASTING';
    this.chargeTimestampMs = this.lastTimestampMs;
    this.dropTimestampMs = null;
    this.elapsedSec = 0;
    this.lastRor = null;
    this.fcReminderActive = false;
    this.points = [
      {
        timeSec: 0,
        bt: round1(this.lastBt),
        et: this.lastEt !== null ? round1(this.lastEt) : null,
        ror: null,
      },
    ];
    this.rawRorHistory = [];
    this.events = [
      {
        type: 'CHARGE',
        label: EVENT_LABELS.CHARGE,
        timeSec: 0,
        bt: round1(this.lastBt),
        et: this.lastEt !== null ? round1(this.lastEt) : null,
        source: 'manual',
        auto: false,
      },
    ];
    this.notes = [];
    this.modulators = [];
    this.modSeq = 1;
    this.resetTpTracker();
    this.resetPostFcTrackers();
    this.postGapStartTimeSec = null;
    this.recoveryGraceUntilTimeSec = null;
    return true;
  }

  markDryEnd(): boolean {
    if (this.state !== 'ROASTING' || this.getEvent('DRY_END')) {
      return false;
    }
    if (this.lastBt === null) {
      return false;
    }
    this.insertEventSorted({
      type: 'DRY_END',
      label: EVENT_LABELS.DRY_END,
      timeSec: round1(this.elapsedSec),
      bt: round1(this.lastBt),
      et: this.lastEt !== null ? round1(this.lastEt) : null,
      source: 'manual',
      auto: false,
    });
    return true;
  }

  markFcStart(): boolean {
    if (this.state !== 'ROASTING' || this.getEvent('FC_START')) {
      return false;
    }
    if (this.lastBt === null) {
      return false;
    }
    this.recordFcStartInternal(this.elapsedSec, this.lastBt, this.lastEt, 'manual');
    return true;
  }

  markDrop(nowMs?: number): boolean {
    if (this.state !== 'ROASTING' || this.lastBt === null || this.lastTimestampMs === null) {
      return false;
    }
    if (nowMs !== undefined && this.chargeTimestampMs !== null) {
      this.elapsedSec = Math.max(this.elapsedSec, (nowMs - this.chargeTimestampMs) / 1000);
      this.dropTimestampMs = nowMs;
    } else {
      this.dropTimestampMs = this.lastTimestampMs;
    }
    const dropTimeSec = round1(this.elapsedSec);
    this.elapsedSec = dropTimeSec;
    this.insertEventSorted({
      type: 'DROP',
      label: EVENT_LABELS.DROP,
      timeSec: dropTimeSec,
      bt: round1(this.lastBt),
      et: this.lastEt !== null ? round1(this.lastEt) : null,
      source: 'manual',
      auto: false,
    });
    this.resetPostFcTrackers();
    this.lastRor = null;
    this.startBbp(this.dropTimestampMs, this.lastBt);
    this.state = this.options.autoEndDelaySec > 0 ? 'COOLING' : 'FINISHED';
    return true;
  }

  /**
   * Advances ROASTING timer, COOLING countdown, and active BBP timer strictly from wall-clock elapsed time
   * when no USB readings are arriving (without inserting fake/0°C readings or going backward).
   */
  syncWallClock(nowMs: number): RoastSnapshot {
    let lastAutoEvent: AutoEventNotice | null = null;
    let coolingRemainingOverride: number | null | undefined;

    if (this.state === 'ROASTING' && this.chargeTimestampMs !== null) {
      const wallSec = Math.max(this.elapsedSec, (nowMs - this.chargeTimestampMs) / 1000);
      this.elapsedSec = wallSec;
    } else if (this.state === 'COOLING' && this.dropTimestampMs !== null) {
      const coolingElapsedSec = (nowMs - this.dropTimestampMs) / 1000;
      if (coolingElapsedSec >= this.options.autoEndDelaySec) {
        this.state = 'FINISHED';
        coolingRemainingOverride = 0;
        lastAutoEvent = this.createAutoNotice(
          'COOL_END',
          'SESI SELESAI',
          this.lastBt,
          this.elapsedSec,
        );
      } else {
        coolingRemainingOverride = Math.max(
          0,
          Math.ceil(this.options.autoEndDelaySec - coolingElapsedSec),
        );
      }
    }

    // Advance active BBP monotonically (never negative or backward, e.g. under MOCK 5x/10x)
    if (this.activeBbp && this.state !== 'ROASTING' && Number.isFinite(nowMs)) {
      const effectiveMs = Math.max(this.activeBbp.lastMs, nowMs);
      const bbpElapsedSec = (effectiveMs - this.activeBbp.startMs) / 1000;
      if (bbpElapsedSec > BBP_MAX_DURATION_SEC) {
        this.activeBbp = null;
      } else {
        this.activeBbp.lastMs = effectiveMs;
      }
    }

    const snap = this.buildSnapshot({
      autoDroppedThisSample: false,
      lastAutoEvent,
      fcReminderTriggeredThisSample: false,
    });
    if (coolingRemainingOverride !== undefined) {
      snap.coolingRemainingSec = coolingRemainingOverride;
    }
    return snap;
  }

  finishCooling(): boolean {
    if (this.state !== 'COOLING') {
      return false;
    }
    this.state = 'FINISHED';
    return true;
  }

  stopRoast(): void {
    // STOP never starts a BBP timer; only DROP starts BBP.
    this.state = 'IDLE';
    this.chargeTimestampMs = null;
    this.dropTimestampMs = null;
    this.elapsedSec = 0;
    this.lastRor = null;
    this.idleBuffer = [];
    this.points = [];
    this.rawRorHistory = [];
    this.events = [];
    this.notes = [];
    this.modulators = [];
    this.modSeq = 1;
    this.fcReminderActive = false;
    this.suppressedAutoEvents.clear();
    this.resetTpTracker();
    this.resetPostFcTrackers();
    this.postGapStartTimeSec = null;
    this.recoveryGraceUntilTimeSec = null;
    this.lockedBbp = null;
    this.batchReferenceMeta = null;
  }

  resetForNewRoast(): void {
    // Keep `activeBbp` running across NEW ROAST into preheat of next batch!
    const preservedBbp = this.activeBbp;
    this.stopRoast();
    this.activeBbp = preservedBbp;
  }

  /**
   * Logs a quick-tap modulator change (Gas / Airflow / Drum) during ROASTING.
   * - Uses `elapsedSec` consistent with session clock (MOCK 1x/5x/10x safe).
   * - Pass `nowMs` only when LIVE USB is disconnected so wall-clock delta is respected.
   * - Ignores consecutive duplicate values on the same channel.
   */
  logModulator(
    channel: ModulatorChannel,
    value: number,
    nowMs?: number,
  ): ModulatorEvent | null {
    if (this.state !== 'ROASTING' || !Number.isFinite(value)) {
      return null;
    }
    const clampedVal = clamp(round1(value), 0, 100);

    // Anti-consecutive-duplicate check on same channel
    for (let i = this.modulators.length - 1; i >= 0; i -= 1) {
      if (this.modulators[i].channel === channel) {
        if (this.modulators[i].value === clampedVal) {
          return null;
        }
        break;
      }
    }

    let timeSec = this.elapsedSec;
    let timestampMs = this.lastTimestampMs ?? Date.now();
    if (nowMs !== undefined && Number.isFinite(nowMs) && this.chargeTimestampMs !== null) {
      timeSec = Math.max(this.elapsedSec, (nowMs - this.chargeTimestampMs) / 1000);
      this.elapsedSec = timeSec;
      timestampMs = nowMs;
    }

    const ev: ModulatorEvent = {
      id: `mod-${this.modSeq++}`,
      channel,
      value: clampedVal,
      timeSec: round1(timeSec),
      timestampMs,
    };
    this.modulators.push(ev);
    return ev;
  }

  /**
   * Undoes the most recent modulator event only, without affecting main roast events.
   */
  undoLastModulator(): ModulatorEvent | null {
    if (this.modulators.length === 0) {
      return null;
    }
    return this.modulators.pop() ?? null;
  }

  getModulators(): ModulatorEvent[] {
    return this.modulators.map((m) => ({ ...m }));
  }

  getCurrentModulators(): CurrentModulators {
    const out: CurrentModulators = { gas: null, airflow: null, drum: null };
    for (let i = this.modulators.length - 1; i >= 0; i -= 1) {
      const m = this.modulators[i];
      if (out[m.channel] === null) {
        out[m.channel] = m.value;
        if (out.gas !== null && out.airflow !== null && out.drum !== null) {
          break;
        }
      }
    }
    return out;
  }

  addNote(text: string): RoastNote | null {
    const trimmed = text.trim();
    if (!trimmed) {
      return null;
    }
    const note: RoastNote = {
      id: `note-${this.noteSeq++}`,
      timeSec: round1(this.elapsedSec),
      bt: this.lastBt !== null ? round1(this.lastBt) : 0,
      text: trimmed,
    };
    this.notes.push(note);
    return note;
  }

  /**
   * Safely undoes the latest manual/auto event without deleting notes.
   * Marks the undone event in `suppressedAutoEvents` to prevent immediate re-trigger.
   */
  undoLastEvent(): RoastEventType | null {
    // Safety guard: never reopen a session that has no DROP (e.g. stopped via STOP).
    if (this.state === 'FINISHED' && !this.getEvent('DROP')) {
      return null;
    }

    const manualOrder: RoastEventType[] = ['DROP', 'FC_START', 'DRY_END', 'CHARGE'];
    for (const type of manualOrder) {
      const idx = this.events.findIndex((e) => e.type === type);
      if (idx === -1) {
        continue;
      }
      this.events.splice(idx, 1);
      this.suppressedAutoEvents.add(type);

      if (type === 'DROP') {
        this.dropTimestampMs = null;
        this.activeBbp = null;
        this.state = 'ROASTING';
        if (this.chargeTimestampMs !== null && this.lastTimestampMs !== null) {
          this.elapsedSec = Math.max(
            0,
            (this.lastTimestampMs - this.chargeTimestampMs) / 1000,
          );
        }
      } else if (type === 'FC_START') {
        this.fcReminderActive = false;
        this.resetPostFcTrackers();
      } else if (type === 'CHARGE') {
        // Keep notes as requested by spec; clear curve, TP tracker, locked BBP & batch ref meta.
        this.state = 'IDLE';
        this.chargeTimestampMs = null;
        this.dropTimestampMs = null;
        this.elapsedSec = 0;
        this.lastRor = null;
        this.idleBuffer = [];
        this.points = [];
        this.rawRorHistory = [];
        this.events = [];
        this.modulators = [];
        this.modSeq = 1;
        this.fcReminderActive = false;
        this.resetTpTracker();
        this.resetPostFcTrackers();
        this.postGapStartTimeSec = null;
        this.recoveryGraceUntilTimeSec = null;
        this.lockedBbp = null;
        this.batchReferenceMeta = null;
      }

      return type;
    }
    return null;
  }

  private computePhases(): PhaseMetrics {
    return computePhaseMetrics(
      this.events,
      this.elapsedSec,
      this.state === 'IDLE',
    );
  }

  private computeDePrediction(): {
    etaDeSec: number | null;
    predictedDeSec: number | null;
    targetDeTempC: number;
    dePredictionSource: DePredictionSource;
    dePredictionPoints: ProjectionPoint[];
    dePrediction: DePrediction | null;
  } {
    const targetDeTempC = this.options.autoDryEndTempC;
    const empty = {
      etaDeSec: null,
      predictedDeSec: null,
      targetDeTempC,
      dePredictionSource: null as DePredictionSource,
      dePredictionPoints: [] as ProjectionPoint[],
      dePrediction: null as DePrediction | null,
    };

    if (
      this.state !== 'ROASTING' ||
      this.getEvent('DRY_END') ||
      this.getEvent('FC_START')
    ) {
      return empty;
    }

    const tpEv = this.getEvent('TP');
    const postTp = this.tpConfirmed || Boolean(tpEv);
    // Clear DE prediction cleanly once BT >= targetDeTempC post-TP so it never overlaps FC prediction.
    if (postTp && this.lastBt !== null && this.lastBt >= targetDeTempC) {
      return empty;
    }

    const baseElapsed = round1(this.elapsedSec);
    const baselineFallback = () => {
      if (this.baselineDeSec !== null && this.baselineDeSec > this.elapsedSec) {
        const predictedDeSec = round1(this.baselineDeSec);
        const etaDeSec = Math.max(0, Math.round(predictedDeSec - baseElapsed));
        return {
          etaDeSec,
          predictedDeSec,
          targetDeTempC,
          dePredictionSource: 'baseline' as const,
          dePredictionPoints: [] as ProjectionPoint[],
          dePrediction: {
            etaDeSec,
            predictedDeSec,
            targetDeTempC,
            source: 'baseline' as const,
            points: [] as ProjectionPoint[],
          },
        };
      }
      return {
        etaDeSec: null,
        predictedDeSec: null,
        targetDeTempC,
        dePredictionSource: 'waiting' as const,
        dePredictionPoints: [] as ProjectionPoint[],
        dePrediction: {
          etaDeSec: null,
          predictedDeSec: null,
          targetDeTempC,
          source: 'waiting' as const,
          points: [] as ProjectionPoint[],
        },
      };
    };

    // Before TP (descending BT): never extrapolate negative RoR.
    if (!tpEv) {
      return baselineFallback();
    }

    // Post-TP (BT < targetDeTempC): extrapolate only when >= 15s post-TP and RoR >= 2°C/min.
    if (
      this.lastBt === null ||
      this.lastRor === null ||
      this.elapsedSec - tpEv.timeSec < 15 ||
      this.lastRor < 2
    ) {
      return baselineFallback();
    }

    const etaDeSec = Math.round(((targetDeTempC - this.lastBt) / this.lastRor) * 60);
    if (etaDeSec < 0 || etaDeSec > 900) {
      return baselineFallback();
    }

    const predictedDeSec = round1(baseElapsed + etaDeSec);
    const points: ProjectionPoint[] = [
      { timeSec: baseElapsed, bt: round1(this.lastBt) },
      { timeSec: predictedDeSec, bt: targetDeTempC },
    ];
    return {
      etaDeSec,
      predictedDeSec,
      targetDeTempC,
      dePredictionSource: 'ror',
      dePredictionPoints: points,
      dePrediction: {
        etaDeSec,
        predictedDeSec,
        targetDeTempC,
        source: 'ror',
        points,
      },
    };
  }

  private computeFcPrediction(): FcPrediction | null {
    if (this.state !== 'ROASTING' || this.getEvent('FC_START')) {
      return null;
    }
    if (!this.tpConfirmed && !this.getEvent('TP')) {
      return null;
    }
    if (this.lastBt === null || this.lastRor === null) {
      return null;
    }
    const targetDeTempC = this.options.autoDryEndTempC;
    const pastDe =
      Boolean(this.getEvent('DRY_END')) || this.lastBt >= targetDeTempC;
    if (!pastDe || this.lastRor <= 1.0) {
      return null;
    }

    const targetFcTempC = this.options.autoFcEnabled
      ? this.options.autoFcTempC
      : DEFAULT_FC_TARGET_BT;
    const baseElapsed = round1(this.elapsedSec);
    const deltaBt = targetFcTempC - this.lastBt;

    if (deltaBt <= 0) {
      return {
        targetBt: targetFcTempC,
        targetFcTempC,
        etaSec: 0,
        etaFcSec: 0,
        targetTimeSec: baseElapsed,
        predictedFcSec: baseElapsed,
        points: [],
      };
    }

    const etaFcSec = Math.max(0, Math.round((deltaBt / this.lastRor) * 60));
    if (etaFcSec > 1200) {
      return null;
    }
    const predictedFcSec = round1(baseElapsed + etaFcSec);

    return {
      targetBt: targetFcTempC,
      targetFcTempC,
      etaSec: etaFcSec,
      etaFcSec,
      targetTimeSec: predictedFcSec,
      predictedFcSec,
      points: [
        { timeSec: baseElapsed, bt: round1(this.lastBt) },
        { timeSec: predictedFcSec, bt: targetFcTempC },
      ],
    };
  }

  private computeDtrTarget(): DtrTargetInfo | null {
    const fc = this.getEvent('FC_START');
    if (!fc) {
      return null;
    }

    const targetDtrPct = this.options.targetDtrPct;
    const targetDropTimeSec = fc.timeSec / (1 - targetDtrPct / 100);
    const refSec = this.getEvent('DROP')?.timeSec ?? this.elapsedSec;
    const remainingSec = targetDropTimeSec - refSec;
    const btNow = this.getEvent('DROP')?.bt ?? this.lastBt ?? fc.bt;
    const rorNow = this.lastRor ?? 0;
    const projectedDropBt =
      remainingSec > 0 ? btNow + rorNow * (remainingSec / 60) : btNow;

    const points: ProjectionPoint[] =
      this.state === 'ROASTING' && remainingSec > 0
        ? [
            { timeSec: round1(refSec), bt: round1(btNow) },
            {
              timeSec: round1(targetDropTimeSec),
              bt: round1(projectedDropBt),
            },
          ]
        : [];

    return {
      targetDtrPct,
      targetDropTimeSec: round1(targetDropTimeSec),
      remainingSec: Math.round(remainingSec),
      projectedDropBt: round1(projectedDropBt),
      points,
    };
  }

  private computeAnomaly(): { anomaly: RoastAnomaly; reason: string | null } {
    const fc = this.getEvent('FC_START');
    if (this.state !== 'ROASTING' || !fc || this.lastRor === null) {
      return { anomaly: null, reason: null };
    }
    if (
      this.recoveryGraceUntilTimeSec !== null &&
      this.elapsedSec < this.recoveryGraceUntilTimeSec
    ) {
      return { anomaly: null, reason: null };
    }

    const ror = this.lastRor;
    const timeSec = this.elapsedSec;

    if (this.postFcPeakRor === null || ror > this.postFcPeakRor) {
      this.postFcPeakRor = ror;
    }
    if (this.postFcPeakRor - ror >= 0.5) {
      this.postFcHasDeclined = true;
    }

    const minTime = Math.max(fc.timeSec, this.postGapStartTimeSec ?? 0, timeSec - 30);
    const recent30 = this.points.filter(
      (p) => p.timeSec >= minTime && p.ror !== null,
    );
    let maxRor30 = ror;
    for (const p of recent30) {
      if (p.ror !== null && p.ror > maxRor30) {
        maxRor30 = p.ror;
      }
    }

    if (ror < 1.5) {
      this.flickStartTimeSec = null;
      this.flickStartRor = null;
      this.prevPostFcRor = ror;
      return {
        anomaly: 'CRASH',
        reason: `RoR jatuh rendah (${round1(ror)} °C/m < 1.5)`,
      };
    }

    if (maxRor30 - ror >= 4.5) {
      this.flickStartTimeSec = null;
      this.flickStartRor = null;
      this.prevPostFcRor = ror;
      return {
        anomaly: 'CRASH',
        reason: `RoR turun tajam (-${round1(maxRor30 - ror)} °C/m dlm 30s)`,
      };
    }

    if (this.postFcHasDeclined) {
      const prev = this.prevPostFcRor ?? ror;
      if (ror >= prev - 0.05) {
        if (this.flickStartTimeSec === null) {
          this.flickStartTimeSec = timeSec;
          this.flickStartRor = prev;
        }
        const risingSec = timeSec - this.flickStartTimeSec;
        const risingDelta = ror - (this.flickStartRor ?? ror);
        if (risingSec >= 15 && risingDelta >= 1.0) {
          this.prevPostFcRor = ror;
          return {
            anomaly: 'FLICK',
            reason: `RoR berbalik naik (+${round1(risingDelta)} °C/m selama ${Math.round(risingSec)}s)`,
          };
        }
      } else {
        this.flickStartTimeSec = null;
        this.flickStartRor = null;
      }
    }

    this.prevPostFcRor = ror;
    return { anomaly: null, reason: null };
  }

  private getCoolingRemainingSec(): number | null {
    if (
      this.state !== 'COOLING' ||
      this.dropTimestampMs === null ||
      this.lastTimestampMs === null
    ) {
      return null;
    }
    const elapsed = (this.lastTimestampMs - this.dropTimestampMs) / 1000;
    return Math.max(0, Math.ceil(this.options.autoEndDelaySec - elapsed));
  }

  private getNextAction(): RoastSnapshot['nextAction'] {
    if (this.state === 'IDLE') {
      return 'CHARGE';
    }
    if (this.state === 'COOLING') {
      return 'COOL_END';
    }
    if (this.state === 'FINISHED') {
      return 'NEW_ROAST';
    }
    if (!this.getEvent('DRY_END')) {
      return 'DRY_END';
    }
    if (!this.getEvent('FC_START')) {
      return 'FC_START';
    }
    return 'DROP';
  }

  private buildSnapshot(flags: {
    autoDroppedThisSample: boolean;
    lastAutoEvent: AutoEventNotice | null;
    fcReminderTriggeredThisSample: boolean;
  }): RoastSnapshot {
    const { anomaly, reason } = this.computeAnomaly();
    const hasManualEvent = this.events.some(
      (e) =>
        e.type === 'CHARGE' ||
        e.type === 'DRY_END' ||
        e.type === 'FC_START' ||
        e.type === 'DROP',
    );

    const dePred = this.computeDePrediction();

    return {
      state: this.state,
      elapsedSec: round1(this.elapsedSec),
      bt: this.lastBt !== null ? round1(this.lastBt) : null,
      et: this.lastEt !== null ? round1(this.lastEt) : null,
      ror:
        this.state === 'COOLING' || this.state === 'FINISHED'
          ? null
          : this.lastRor !== null
            ? round1(this.lastRor)
            : null,
      lastTimestampMs: this.lastTimestampMs,
      events: this.events.map((e) => ({ ...e })),
      notes: this.notes.map((n) => ({ ...n })),
      points: this.points.map((p) => ({ ...p })),
      phases: this.computePhases(),
      etaDeSec: dePred.etaDeSec,
      predictedDeSec: dePred.predictedDeSec,
      targetDeTempC: dePred.targetDeTempC,
      dePredictionSource: dePred.dePredictionSource,
      dePredictionPoints: dePred.dePredictionPoints,
      dePrediction: dePred.dePrediction,
      fcPrediction: this.computeFcPrediction(),
      dtrTarget: this.computeDtrTarget(),
      anomaly,
      anomalyReason: reason,
      nextAction: this.getNextAction(),
      canUndo: hasManualEvent,
      autoDroppedThisSample: flags.autoDroppedThisSample,
      lastAutoEvent: flags.lastAutoEvent,
      fcReminderActive: this.fcReminderActive,
      fcReminderTriggeredThisSample: flags.fcReminderTriggeredThisSample,
      coolingRemainingSec: this.getCoolingRemainingSec(),
      activeBbp: this.getActiveBbpState(),
      lockedBbp: this.lockedBbp ? { ...this.lockedBbp } : null,
      modulators: this.getModulators(),
      currentModulators: this.getCurrentModulators(),
    };
  }

  getFullPoints(): RoastPoint[] {
    return this.points.map((p) => ({ ...p }));
  }

  exportSnapshot(): RoastEngineSnapshot {
    return {
      schemaVersion: 1,
      state: this.state,
      startTimestampMs: this.chargeTimestampMs,
      dropTimestampMs: this.dropTimestampMs,
      lastTimestampMs: this.lastTimestampMs,
      elapsedSec: round1(this.elapsedSec),
      coolingRemainingSec: this.getCoolingRemainingSec(),
      lastBt: this.lastBt,
      lastEt: this.lastEt,
      lastRor: this.lastRor,
      points: this.points.map((p) => ({ ...p })),
      rawRorHistory: this.rawRorHistory.map((h) => ({ ...h })),
      events: this.events.map((e) => ({ ...e })),
      notes: this.notes.map((n) => ({ ...n })),
      noteSeq: this.noteSeq,
      autoEventSeq: this.autoEventSeq,
      suppressedAutoEvents: Array.from(this.suppressedAutoEvents),
      fcReminderActive: this.fcReminderActive,
      tpConfirmed: this.tpConfirmed,
      tpMinBt: Number.isFinite(this.tpMinBt) ? this.tpMinBt : null,
      tpMinEt: this.tpMinEt,
      tpMinTimeSec: this.tpMinTimeSec,
      tpHasDroppedEnough: this.tpHasDroppedEnough,
      tpRiseCount: this.tpRiseCount,
      postFcPeakRor: this.postFcPeakRor,
      postFcHasDeclined: this.postFcHasDeclined,
      postGapStartTimeSec: this.postGapStartTimeSec,
      recoveryGraceUntilTimeSec: this.recoveryGraceUntilTimeSec,
      lockedBbp: this.lockedBbp ? { ...this.lockedBbp } : null,
      referenceMeta: this.batchReferenceMeta ? { ...this.batchReferenceMeta } : null,
      modulators: this.getModulators(),
      modSeq: this.modSeq,
      options: { ...this.options },
    };
  }

  restoreSnapshot(snap: RoastEngineSnapshot): RoastSnapshot {
    this.options = {
      ...this.options,
      ...snap.options,
    };
    this.state = snap.state;
    this.chargeTimestampMs = snap.startTimestampMs;
    this.dropTimestampMs = snap.dropTimestampMs;
    this.lastTimestampMs = snap.lastTimestampMs;
    this.elapsedSec = snap.elapsedSec;
    this.lastBt = snap.lastBt;
    this.lastEt = snap.lastEt;
    this.lastRor = snap.lastRor;
    this.idleBuffer = [];
    this.points = Array.isArray(snap.points)
      ? snap.points.map((p) => ({ ...p }))
      : [];
    this.rawRorHistory = Array.isArray(snap.rawRorHistory)
      ? snap.rawRorHistory.map((h) => ({ ...h }))
      : [];
    this.events = Array.isArray(snap.events)
      ? snap.events.map((e) => ({ ...e }))
      : [];
    this.notes = Array.isArray(snap.notes)
      ? snap.notes.map((n) => ({ ...n }))
      : [];
    this.modulators = Array.isArray(snap.modulators)
      ? snap.modulators.map((m) => ({ ...m }))
      : [];
    this.noteSeq = Math.max(1, snap.noteSeq || this.notes.length + 1);
    this.modSeq = Math.max(1, snap.modSeq || this.modulators.length + 1);
    this.autoEventSeq = Math.max(1, snap.autoEventSeq || 1);
    this.suppressedAutoEvents = new Set(snap.suppressedAutoEvents ?? []);
    this.fcReminderActive = Boolean(snap.fcReminderActive);
    this.tpConfirmed = Boolean(snap.tpConfirmed);
    this.tpMinBt =
      snap.tpMinBt !== null && Number.isFinite(snap.tpMinBt)
        ? snap.tpMinBt
        : Number.POSITIVE_INFINITY;
    this.tpMinEt = snap.tpMinEt ?? null;
    this.tpMinTimeSec = snap.tpMinTimeSec ?? 0;
    this.tpHasDroppedEnough = Boolean(snap.tpHasDroppedEnough);
    this.tpRiseCount = snap.tpRiseCount ?? 0;
    this.postFcPeakRor = snap.postFcPeakRor ?? null;
    this.postFcHasDeclined = Boolean(snap.postFcHasDeclined);
    this.postGapStartTimeSec = snap.postGapStartTimeSec ?? null;
    this.recoveryGraceUntilTimeSec = snap.recoveryGraceUntilTimeSec ?? null;
    this.lockedBbp = snap.lockedBbp ? { ...snap.lockedBbp } : null;
    this.batchReferenceMeta = snap.referenceMeta ? { ...snap.referenceMeta } : null;
    this.flickStartTimeSec = null;
    this.flickStartRor = null;
    this.prevPostFcRor = this.lastRor;

    // Ensure dropTimestampMs matches coolingRemainingSec consistency when restoring COOLING.
    if (
      this.state === 'COOLING' &&
      this.dropTimestampMs === null &&
      this.lastTimestampMs !== null &&
      snap.coolingRemainingSec !== null
    ) {
      const elapsedCoolingSec = Math.max(
        0,
        this.options.autoEndDelaySec - snap.coolingRemainingSec,
      );
      this.dropTimestampMs = this.lastTimestampMs - elapsedCoolingSec * 1000;
    }

    return this.getSnapshot();
  }

  getSnapshot(): RoastSnapshot {
    return this.buildSnapshot({
      autoDroppedThisSample: false,
      lastAutoEvent: null,
      fcReminderTriggeredThisSample: false,
    });
  }

  getRoastSummary(): RoastSummary {
    const drop = this.getEvent('DROP');
    const durationSec = round1(drop ? drop.timeSec : this.elapsedSec);
    const samples15s = downsamplePoints15s(this.points);

    const summary: RoastSummary = {
      version: 'v0.6.0',
      exportedAtIso: new Date(this.lastTimestampMs ?? Date.now()).toISOString(),
      targetDtrPct: this.options.targetDtrPct,
      rorWindowSec: this.options.rorWindowSec,
      enableEt: this.options.enableEt,
      durationSec,
      events: this.events.map((e) => ({ ...e })),
      phases: this.computePhases(),
      notes: this.notes.map((n) => ({ ...n })),
      samples15s,
    };

    if (this.lockedBbp) {
      summary.bbp = { ...this.lockedBbp };
    }
    if (this.batchReferenceMeta) {
      summary.referenceBatchId = this.batchReferenceMeta.referenceBatchId;
      summary.referenceBatchLabel = this.batchReferenceMeta.referenceBatchLabel;
      summary.referenceChargeTempC = this.batchReferenceMeta.referenceChargeTempC;
    }

    return summary;
  }
}
