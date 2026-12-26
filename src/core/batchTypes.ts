import type {
  RoastEngineSnapshot,
  RoastPoint,
  RoastSummary,
} from './roastEngine.ts';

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

export interface BatchRecord {
  id: string;
  schemaVersion: 1;
  appVersion: 'v0.4.0-stage4a';
  createdAtIso: string;
  updatedAtIso: string;
  sourceMode: 'LIVE' | 'MOCK';
  meta: BatchMetadata;
  summary: RoastSummary;
  points: RoastPoint[];
}

export interface BatchListItem {
  id: string;
  createdAtIso: string;
  updatedAtIso: string;
  sourceMode: 'LIVE' | 'MOCK';
  meta: BatchMetadata;
  summary: RoastSummary;
}

export interface ActiveSessionDraft {
  key: 'active_session';
  savedAtIso: string;
  sourceMode: 'LIVE' | 'MOCK';
  snapshot: RoastEngineSnapshot;
}
