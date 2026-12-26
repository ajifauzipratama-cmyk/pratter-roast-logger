export type RoastState = 'IDLE' | 'ROASTING' | 'FINISHED';

export type RoastEventType = 'CHARGE' | 'TP' | 'DRY_END' | 'FC_START' | 'DROP';

export type RoastAnomaly = 'CRASH' | 'FLICK' | null;

export interface RoastEvent {
  type: RoastEventType;
  label: string;
  timeSec: number;
  bt: number;
  et: number | null;
  auto?: boolean;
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
}

export interface ProjectionPoint {
  timeSec: number;
  bt: number;
}

export interface FcPrediction {
  targetBt: number;
  etaSec: number;
  targetTimeSec: number;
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
  autoDropEnabled: boolean;
  enableEt: boolean;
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
  fcPrediction: FcPrediction | null;
  dtrTarget: DtrTargetInfo | null;
  anomaly: RoastAnomaly;
  anomalyReason: string | null;
  nextAction: 'CHARGE' | 'DRY_END' | 'FC_START' | 'DROP' | 'NEW_ROAST';
  canUndo: boolean;
  autoDroppedThisSample: boolean;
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
}

const DEFAULT_FC_TARGET_BT = 195.0;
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

export class RoastEngine {
  private options: RoastEngineOptions;

  private state: RoastState = 'IDLE';
  private chargeTimestampMs: number | null = null;
  private lastTimestampMs: number | null = null;
  private lastBt: number | null = null;
  private lastEt: number | null = null;
  private lastRor: number | null = null;
  private elapsedSec = 0;

  private points: RoastPoint[] = [];
  private rawRorHistory: Array<{ timeSec: number; value: number }> = [];
  private events: RoastEvent[] = [];
  private notes: RoastNote[] = [];
  private noteSeq = 1;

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

  constructor(options: Partial<RoastEngineOptions> = {}) {
    this.options = {
      targetDtrPct: clamp(options.targetDtrPct ?? 18, 5, 40),
      rorWindowSec: options.rorWindowSec === 60 ? 60 : 30,
      autoDropEnabled: Boolean(options.autoDropEnabled),
      enableEt: Boolean(options.enableEt),
    };
  }

  updateOptions(next: Partial<RoastEngineOptions>): void {
    if (next.targetDtrPct !== undefined) {
      this.options.targetDtrPct = clamp(next.targetDtrPct, 5, 40);
    }
    if (next.rorWindowSec !== undefined) {
      this.options.rorWindowSec = next.rorWindowSec === 60 ? 60 : 30;
    }
    if (next.autoDropEnabled !== undefined) {
      this.options.autoDropEnabled = Boolean(next.autoDropEnabled);
    }
    if (next.enableEt !== undefined) {
      this.options.enableEt = Boolean(next.enableEt);
    }
  }

  private getEvent(type: RoastEventType): RoastEvent | undefined {
    return this.events.find((e) => e.type === type);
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
    this.lastTimestampMs = timestampMs;
    this.lastBt = bt;
    this.lastEt = this.options.enableEt ? et : null;

    let autoDroppedThisSample = false;

    if (this.state === 'ROASTING' && this.chargeTimestampMs !== null) {
      const timeSec = Math.max(0, (timestampMs - this.chargeTimestampMs) / 1000);
      this.elapsedSec = timeSec;

      const ror = this.computeSmoothedRor(timeSec, bt);
      this.lastRor = ror;

      this.points.push({
        timeSec: round1(timeSec),
        bt: round1(bt),
        et: this.lastEt !== null ? round1(this.lastEt) : null,
        ror: ror !== null ? round1(ror) : null,
      });

      this.updateAutoTp(timeSec, bt, this.lastEt);

      // Optional Auto-Drop beta: only if enabled, >3 min elapsed, and sharp >5°C drop in <=3s
      if (this.options.autoDropEnabled && timeSec > 180 && this.points.length >= 2) {
        const recentWindow = this.points.filter(
          (p) => timeSec - p.timeSec <= 3.0 && p.timeSec < timeSec,
        );
        if (recentWindow.length > 0) {
          const maxRecentBt = Math.max(...recentWindow.map((p) => p.bt));
          if (maxRecentBt - bt > 5.0) {
            this.recordDrop(true);
            autoDroppedThisSample = true;
          }
        }
      }
    }

    return this.buildSnapshot(autoDroppedThisSample);
  }

  private computeSmoothedRor(timeSec: number, bt: number): number | null {
    const windowSec = this.options.rorWindowSec;
    // Find sample closest to `timeSec - windowSec` (allow fallback down to 10s once roast gets going)
    const targetPastTime = timeSec - windowSec;
    let refPoint: RoastPoint | null = null;

    if (this.points.length > 0) {
      if (timeSec >= windowSec) {
        let bestDiff = Number.POSITIVE_INFINITY;
        for (let i = 0; i < this.points.length; i += 1) {
          const p = this.points[i];
          const diff = Math.abs(p.timeSec - targetPastTime);
          if (diff <= bestDiff) {
            bestDiff = diff;
            refPoint = p;
          }
        }
      } else if (timeSec >= 10) {
        // Early ramp window so RoR appears smoothly before full 30s/60s elapsed
        const earliest = this.points[0];
        if (timeSec - earliest.timeSec >= 10) {
          refPoint = earliest;
        }
      }
    }

    if (!refPoint) {
      return null;
    }

    const dt = timeSec - refPoint.timeSec;
    if (dt < 5) {
      return null;
    }

    const rawRor = ((bt - refPoint.bt) / dt) * 60;
    const clampedRor = clamp(rawRor, -40, 45);
    this.rawRorHistory.push({ timeSec, value: clampedRor });

    const slice = this.rawRorHistory.slice(-ROR_MA_SAMPLES);
    let sum = 0;
    for (let i = 0; i < slice.length; i += 1) {
      sum += slice[i].value;
    }
    return sum / slice.length;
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

  markCharge(): boolean {
    if (this.state !== 'IDLE') {
      return false;
    }
    if (this.lastBt === null || this.lastTimestampMs === null) {
      return false;
    }

    this.state = 'ROASTING';
    this.chargeTimestampMs = this.lastTimestampMs;
    this.elapsedSec = 0;
    this.lastRor = null;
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
      },
    ];
    this.notes = [];
    this.resetTpTracker();
    this.resetPostFcTrackers();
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
    this.resetPostFcTrackers();
    if (this.lastRor !== null) {
      this.postFcPeakRor = this.lastRor;
      this.prevPostFcRor = this.lastRor;
    }
    this.insertEventSorted({
      type: 'FC_START',
      label: EVENT_LABELS.FC_START,
      timeSec: round1(this.elapsedSec),
      bt: round1(this.lastBt),
      et: this.lastEt !== null ? round1(this.lastEt) : null,
    });
    return true;
  }

  private recordDrop(auto = false): boolean {
    if (this.state !== 'ROASTING' || this.lastBt === null) {
      return false;
    }
    this.state = 'FINISHED';
    this.insertEventSorted({
      type: 'DROP',
      label: EVENT_LABELS.DROP,
      timeSec: round1(this.elapsedSec),
      bt: round1(this.lastBt),
      et: this.lastEt !== null ? round1(this.lastEt) : null,
      auto,
    });
    return true;
  }

  markDrop(): boolean {
    return this.recordDrop(false);
  }

  stopRoast(): void {
    this.state = 'IDLE';
    this.chargeTimestampMs = null;
    this.elapsedSec = 0;
    this.lastRor = null;
    this.points = [];
    this.rawRorHistory = [];
    this.events = [];
    this.notes = [];
    this.resetTpTracker();
    this.resetPostFcTrackers();
  }

  resetForNewRoast(): void {
    this.stopRoast();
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
   * Safely undoes the latest manual event without deleting notes.
   */
  undoLastEvent(): RoastEventType | null {
    const manualOrder: RoastEventType[] = ['DROP', 'FC_START', 'DRY_END', 'CHARGE'];
    for (const type of manualOrder) {
      const idx = this.events.findIndex((e) => e.type === type);
      if (idx === -1) {
        continue;
      }
      this.events.splice(idx, 1);

      if (type === 'DROP') {
        this.state = 'ROASTING';
      } else if (type === 'FC_START') {
        this.resetPostFcTrackers();
      } else if (type === 'CHARGE') {
        // Keep notes as requested by spec; clear curve & TP tracker.
        this.state = 'IDLE';
        this.chargeTimestampMs = null;
        this.elapsedSec = 0;
        this.lastRor = null;
        this.points = [];
        this.rawRorHistory = [];
        this.events = [];
        this.resetTpTracker();
        this.resetPostFcTrackers();
      }

      return type;
    }
    return null;
  }

  private computePhases(): PhaseMetrics {
    const drop = this.getEvent('DROP');
    const totalSec = drop ? drop.timeSec : this.elapsedSec;
    const de = this.getEvent('DRY_END');
    const fc = this.getEvent('FC_START');

    if (totalSec <= 0 || this.state === 'IDLE') {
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
    const midSec = de ? (fc ? Math.max(0, fc.timeSec - de.timeSec) : Math.max(0, totalSec - de.timeSec)) : null;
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

  private computeFcPrediction(): FcPrediction | null {
    if (this.state !== 'ROASTING' || this.getEvent('FC_START')) {
      return null;
    }
    if (this.lastBt === null || this.lastRor === null) {
      return null;
    }
    if (this.lastBt < 150 || this.lastRor <= 1.0) {
      return null;
    }
    const deltaBt = DEFAULT_FC_TARGET_BT - this.lastBt;
    if (deltaBt <= 0) {
      return {
        targetBt: DEFAULT_FC_TARGET_BT,
        etaSec: 0,
        targetTimeSec: round1(this.elapsedSec),
        points: [],
      };
    }
    const etaSec = (deltaBt / this.lastRor) * 60;
    const targetTimeSec = this.elapsedSec + etaSec;

    return {
      targetBt: DEFAULT_FC_TARGET_BT,
      etaSec: Math.round(etaSec),
      targetTimeSec: round1(targetTimeSec),
      points: [
        { timeSec: round1(this.elapsedSec), bt: round1(this.lastBt) },
        { timeSec: round1(targetTimeSec), bt: DEFAULT_FC_TARGET_BT },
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
    const btNow = this.lastBt ?? fc.bt;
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

    const ror = this.lastRor;
    const timeSec = this.elapsedSec;

    // Track post-FC peak & decline for Flick detection
    if (this.postFcPeakRor === null || ror > this.postFcPeakRor) {
      this.postFcPeakRor = ror;
    }
    if (this.postFcPeakRor - ror >= 0.5) {
      this.postFcHasDeclined = true;
    }

    // 1. CRASH detection: sharp drop >= 4.5°C/m in last 30s OR RoR < 1.5°C/m
    const recent30 = this.points.filter(
      (p) => p.timeSec >= Math.max(fc.timeSec, timeSec - 30) && p.ror !== null,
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

    // 2. FLICK detection: after decline post-FC, RoR rises >= 1.0°C/m consistently for >= 15s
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

  private getNextAction(): RoastSnapshot['nextAction'] {
    if (this.state === 'IDLE') {
      return 'CHARGE';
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

  private buildSnapshot(autoDroppedThisSample = false): RoastSnapshot {
    const { anomaly, reason } = this.computeAnomaly();
    const hasManualEvent = this.events.some(
      (e) =>
        e.type === 'CHARGE' ||
        e.type === 'DRY_END' ||
        e.type === 'FC_START' ||
        e.type === 'DROP',
    );

    return {
      state: this.state,
      elapsedSec: round1(this.elapsedSec),
      bt: this.lastBt !== null ? round1(this.lastBt) : null,
      et: this.lastEt !== null ? round1(this.lastEt) : null,
      ror: this.lastRor !== null ? round1(this.lastRor) : null,
      lastTimestampMs: this.lastTimestampMs,
      events: this.events.map((e) => ({ ...e })),
      notes: this.notes.map((n) => ({ ...n })),
      points: this.points.map((p) => ({ ...p })),
      phases: this.computePhases(),
      fcPrediction: this.computeFcPrediction(),
      dtrTarget: this.computeDtrTarget(),
      anomaly,
      anomalyReason: reason,
      nextAction: this.getNextAction(),
      canUndo: hasManualEvent,
      autoDroppedThisSample,
    };
  }

  getSnapshot(): RoastSnapshot {
    return this.buildSnapshot(false);
  }

  /**
   * Produces a compact Stage-4-ready JSON summary (events, phases, notes, 15s samples).
   */
  getRoastSummary(): RoastSummary {
    const drop = this.getEvent('DROP');
    const durationSec = round1(drop ? drop.timeSec : this.elapsedSec);

    const samples15s: RoastPoint[] = [];
    let nextBucket = 0;
    for (const pt of this.points) {
      if (pt.timeSec >= nextBucket) {
        samples15s.push({ ...pt });
        nextBucket += 15;
      }
    }
    if (this.points.length > 0) {
      const last = this.points[this.points.length - 1];
      const prev = samples15s[samples15s.length - 1];
      if (!prev || prev.timeSec !== last.timeSec) {
        samples15s.push({ ...last });
      }
    }

    return {
      version: 'v0.3.0-stage3',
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
  }
}
