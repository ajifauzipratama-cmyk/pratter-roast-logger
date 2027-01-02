import type {
  ActiveBbpState,
  BbpSummary,
  CurrentModulators,
  ModulatorChannel,
  ModulatorEvent,
  ModulatorPresets,
  ReferenceBatchMeta,
  RoastEngineSnapshot,
  RoastPoint,
  RoastSummary,
} from './roastEngine.ts';

export type {
  ActiveBbpState,
  BbpSummary,
  CurrentModulators,
  ModulatorChannel,
  ModulatorEvent,
  ModulatorPresets,
  ReferenceBatchMeta,
};

export type RoastLevel =
  | ''
  | 'Light'
  | 'Light-Medium'
  | 'Medium'
  | 'Medium-Dark'
  | 'Dark';

export const ROAST_LEVEL_OPTIONS: readonly RoastLevel[] = [
  '',
  'Light',
  'Light-Medium',
  'Medium',
  'Medium-Dark',
  'Dark',
];

export interface BatchMetadata {
  batchCode: string;
  beanName: string;
  originProcess: string;
  machineProfile: string;
  greenWeightG: number | null;
  roastedWeightG: number | null;
  weightLossPct: number | null;
  roastLevel: RoastLevel;
  rating: number | null;
  cuppingNotes: string;
}

export type BatchSourceMode = 'LIVE' | 'MOCK' | 'IMPORT';

export interface BatchRecord {
  id: string;
  schemaVersion: 1;
  appVersion: string;
  createdAtIso: string;
  updatedAtIso: string;
  sourceMode: BatchSourceMode;
  meta: BatchMetadata;
  summary: RoastSummary;
  points: RoastPoint[];
  referenceBatchId?: string;
  referenceBatchLabel?: string;
  referenceChargeTempC?: number | null;
  bbp?: BbpSummary;
  modulators?: ModulatorEvent[];
}

export interface BatchListItem {
  id: string;
  createdAtIso: string;
  updatedAtIso: string;
  sourceMode: BatchSourceMode;
  meta: BatchMetadata;
  summary: RoastSummary;
  referenceBatchId?: string;
  referenceBatchLabel?: string;
  bbp?: BbpSummary;
}

export interface ActiveSessionDraft {
  key: 'active_session';
  savedAtIso: string;
  sourceMode: 'LIVE' | 'MOCK';
  snapshot: RoastEngineSnapshot;
}

export interface PersistedActiveBbp {
  mode: 'LIVE' | 'MOCK';
  startMs: number;
  startTempC: number | null;
  minTempC: number | null;
  minTempAtSec: number | null;
}
