import type { ReadFunctionCode } from './modbus.ts';
import type { ModulatorPresets } from './roastEngine.ts';

export type PresetId =
  | 'generic-modbus-pid'
  | 'generic-plc-readonly'
  | 'custom';

export type BaudRate = 4800 | 9600 | 19200 | 38400;
export type SerialParity = 'none' | 'even' | 'odd';
export type SerialStopBits = 1 | 2;
export type TempDivider = 1 | 10 | 100;
export type RorWindowSec = 30 | 60;

export interface ModbusConfig {
  presetId: PresetId;
  baudRate: BaudRate;
  dataBits: 8;
  parity: SerialParity;
  stopBits: SerialStopBits;
  fc: ReadFunctionCode;
  btSlaveId: number;
  btRegister: number;
  etSlaveId: number;
  etRegister: number;
  divider: TempDivider;
  pollIntervalMs: number;
  timeoutMs: number;
  turnaroundDelayMs: number;
  signed: boolean;
  // Stage 3 logger & offline Smart Assist settings (backward-compatible defaults)
  enableEt: boolean;
  targetDtrPct: number;
  rorWindowSec: RorWindowSec;
  audioAlertEnabled: boolean;
  // v0.3.1-stage3 Auto-Events settings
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
  // Quick-Tap Modulators presets (0-100)
  modulatorPresets: ModulatorPresets;
}

export interface PresetDefinition {
  id: PresetId;
  label: string;
  description: string;
  config: ModbusConfig | null;
}

const STORAGE_KEY = 'pratter-roast-logger.modbus-config.v1';

export const DEFAULT_MODULATOR_PRESETS: ModulatorPresets = {
  gas: [0, 20, 40, 60, 80, 100],
  airflow: [0, 25, 50, 75, 100],
  drum: [40, 50, 60],
};

function cloneModulatorPresets(presets: ModulatorPresets): ModulatorPresets {
  return {
    gas: [...presets.gas],
    airflow: [...presets.airflow],
    drum: [...presets.drum],
  };
}

/**
 * Sanitizes an array of modulator preset values (finite 0..100, deduplicated, sorted ascending).
 * Never returns an empty array: falls back to `fallback` when empty or all invalid.
 */
export function sanitizeModulatorPresetArray(
  raw: unknown,
  fallback: readonly number[],
): number[] {
  if (!Array.isArray(raw)) {
    return [...fallback];
  }
  const unique = new Set<number>();
  for (const item of raw) {
    const num = typeof item === 'number' ? item : Number(item);
    if (Number.isFinite(num) && num >= 0 && num <= 100) {
      unique.add(Math.round(num * 10) / 10);
    }
  }
  if (unique.size === 0) {
    return [...fallback];
  }
  return Array.from(unique).sort((a, b) => a - b);
}

/**
 * Parses a comma-separated modulator preset string (e.g. "0, 20, 40, 60, 80, 100").
 * Never returns an empty array: falls back to `fallback` when empty or invalid.
 */
export function parseModulatorPresetString(
  raw: string,
  fallback: readonly number[],
): number[] {
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (parts.length === 0) {
    return [...fallback];
  }
  return sanitizeModulatorPresetArray(parts, fallback);
}

const DEFAULT_AUTO_EVENTS = {
  autoChargeEnabled: true,
  autoChargeMinPreheatC: 130,
  autoChargeDropC: 4.0,
  autoChargeWindowSec: 4,
  autoDryEndEnabled: true,
  autoDryEndTempC: 150,
  autoFcReminderEnabled: true,
  autoFcReminderTempC: 193,
  autoFcEnabled: false,
  autoFcTempC: 195,
  autoDropEnabled: true,
  autoDropRequireFc: true,
  autoDropMinSec: 180,
  autoDropDropC: 5.0,
  autoDropWindowSec: 5,
  autoDropPeakLookbackSec: 20,
  autoEndDelaySec: 15,
};

export const PRESET_BASIC_AUTONICS: ModbusConfig = {
  presetId: 'generic-modbus-pid',
  baudRate: 9600,
  dataBits: 8,
  parity: 'none',
  stopBits: 2,
  fc: 4,
  btSlaveId: 1,
  btRegister: 1000,
  etSlaveId: 2,
  etRegister: 1000,
  divider: 10,
  pollIntervalMs: 1000,
  timeoutMs: 400,
  turnaroundDelayMs: 80,
  signed: true,
  enableEt: false,
  targetDtrPct: 18,
  rorWindowSec: 30,
  audioAlertEnabled: true,
  ...DEFAULT_AUTO_EVENTS,
  modulatorPresets: cloneModulatorPresets(DEFAULT_MODULATOR_PRESETS),
};

export const PRESET_PLC_READONLY: ModbusConfig = {
  presetId: 'generic-plc-readonly',
  baudRate: 9600,
  dataBits: 8,
  parity: 'none',
  stopBits: 1,
  fc: 4,
  btSlaveId: 1,
  btRegister: 1000,
  etSlaveId: 1,
  etRegister: 1001,
  divider: 10,
  pollIntervalMs: 1000,
  timeoutMs: 400,
  turnaroundDelayMs: 80,
  signed: true,
  enableEt: true,
  targetDtrPct: 18,
  rorWindowSec: 30,
  audioAlertEnabled: true,
  ...DEFAULT_AUTO_EVENTS,
  modulatorPresets: cloneModulatorPresets(DEFAULT_MODULATOR_PRESETS),
};

export const MODBUS_PRESETS: readonly PresetDefinition[] = [
  {
    id: 'generic-modbus-pid',
    label: 'Generic Modbus RTU (PID)',
    description: '9600 8N2 · FC04 · BT Slave 1 (1000) · Single-Sensor default',
    config: PRESET_BASIC_AUTONICS,
  },
  {
    id: 'generic-plc-readonly',
    label: 'Generic PLC (Read-Only)',
    description: '9600 8N1 · FC04 · Slave 1 · BT 1000 / ET 1001',
    config: PRESET_PLC_READONLY,
  },
  {
    id: 'custom',
    label: 'Custom',
    description: 'Konfigurasi bebas (tetap READ-ONLY FC 03/04)',
    config: null,
  },
];

function cloneConfig(config: ModbusConfig): ModbusConfig {
  return {
    ...config,
    modulatorPresets: cloneModulatorPresets(config.modulatorPresets),
  };
}

function clampInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(num)));
}

function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(num * 10) / 10));
}

function readBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Strictly validates a Modbus RTU Slave ID (integer 1..247).
 * Rejects 0 (broadcast), negatives, floats, NaN/Infinity, booleans, null/undefined,
 * empty/whitespace strings, and non-digit strings — returning `fallback` instead.
 */
export function sanitizeSlaveId(value: unknown, fallback: number): number {
  if (typeof value === 'number') {
    if (Number.isInteger(value) && value >= 1 && value <= 247) {
      return value;
    }
    return fallback;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      return fallback;
    }
    const parsed = Number(trimmed);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 247) {
      return parsed;
    }
    return fallback;
  }
  return fallback;
}

export function getPresetConfig(
  presetId: PresetId,
  current?: ModbusConfig,
): ModbusConfig {
  const base =
    presetId === 'generic-modbus-pid'
      ? cloneConfig(PRESET_BASIC_AUTONICS)
      : presetId === 'generic-plc-readonly'
        ? cloneConfig(PRESET_PLC_READONLY)
        : {
            ...(current
              ? cloneConfig(current)
              : cloneConfig(PRESET_BASIC_AUTONICS)),
            presetId: 'custom' as const,
          };

  // Preserve user logger / Smart Assist / Auto-Events / modulator presets when switching hardware presets.
  if (current && presetId !== 'custom') {
    base.targetDtrPct = current.targetDtrPct;
    base.rorWindowSec = current.rorWindowSec;
    base.audioAlertEnabled = current.audioAlertEnabled;
    base.autoChargeEnabled = current.autoChargeEnabled;
    base.autoChargeMinPreheatC = current.autoChargeMinPreheatC;
    base.autoChargeDropC = current.autoChargeDropC;
    base.autoChargeWindowSec = current.autoChargeWindowSec;
    base.autoDryEndEnabled = current.autoDryEndEnabled;
    base.autoDryEndTempC = current.autoDryEndTempC;
    base.autoFcReminderEnabled = current.autoFcReminderEnabled;
    base.autoFcReminderTempC = current.autoFcReminderTempC;
    base.autoFcEnabled = current.autoFcEnabled;
    base.autoFcTempC = current.autoFcTempC;
    base.autoDropEnabled = current.autoDropEnabled;
    base.autoDropRequireFc = current.autoDropRequireFc;
    base.autoDropMinSec = current.autoDropMinSec;
    base.autoDropDropC = current.autoDropDropC;
    base.autoDropWindowSec = current.autoDropWindowSec;
    base.autoDropPeakLookbackSec = current.autoDropPeakLookbackSec;
    base.autoEndDelaySec = current.autoEndDelaySec;
    base.modulatorPresets = cloneModulatorPresets(current.modulatorPresets);
  }

  return base;
}

export function sanitizeConfig(raw: unknown): ModbusConfig {
  const base = PRESET_BASIC_AUTONICS;
  if (!raw || typeof raw !== 'object') {
    return cloneConfig(base);
  }

  const input = raw as Record<string, unknown>;

  // Migrate legacy preset IDs cleanly without losing saved user settings.
  const presetId: PresetId =
    input.presetId === 'generic-modbus-pid' ||
    input.presetId === 'pratter-basic-autonics'
      ? 'generic-modbus-pid'
      : input.presetId === 'generic-plc-readonly' ||
          input.presetId === 'pratter-plc-readonly'
        ? 'generic-plc-readonly'
        : input.presetId === 'custom'
          ? 'custom'
          : base.presetId;

  const baudRate: BaudRate =
    input.baudRate === 4800 ||
    input.baudRate === 9600 ||
    input.baudRate === 19200 ||
    input.baudRate === 38400
      ? input.baudRate
      : base.baudRate;

  const parity: SerialParity =
    input.parity === 'none' || input.parity === 'even' || input.parity === 'odd'
      ? input.parity
      : base.parity;

  const stopBits: SerialStopBits =
    input.stopBits === 1 || input.stopBits === 2 ? input.stopBits : base.stopBits;

  // Hard-coded READ-ONLY guard: only FC 3 or 4 permitted in config.
  const fc: ReadFunctionCode =
    input.fc === 3 || input.fc === 4 ? input.fc : base.fc;

  const divider: TempDivider =
    input.divider === 1 || input.divider === 10 || input.divider === 100
      ? input.divider
      : base.divider;

  const rorWindowSec: RorWindowSec =
    input.rorWindowSec === 60
      ? 60
      : input.rorWindowSec === 30
        ? 30
        : base.rorWindowSec;

  const rawModPresets =
    input.modulatorPresets && typeof input.modulatorPresets === 'object'
      ? (input.modulatorPresets as Record<string, unknown>)
      : {};

  const modulatorPresets: ModulatorPresets = {
    gas: sanitizeModulatorPresetArray(
      rawModPresets.gas,
      DEFAULT_MODULATOR_PRESETS.gas,
    ),
    airflow: sanitizeModulatorPresetArray(
      rawModPresets.airflow,
      DEFAULT_MODULATOR_PRESETS.airflow,
    ),
    drum: sanitizeModulatorPresetArray(
      rawModPresets.drum,
      DEFAULT_MODULATOR_PRESETS.drum,
    ),
  };

  const btSlaveId = sanitizeSlaveId(input.btSlaveId, base.btSlaveId);
  const etSlaveId = sanitizeSlaveId(input.etSlaveId, btSlaveId);

  return {
    presetId,
    baudRate,
    dataBits: 8,
    parity,
    stopBits,
    fc,
    btSlaveId,
    btRegister: clampInt(input.btRegister, 0, 65535, base.btRegister),
    etSlaveId,
    etRegister: clampInt(input.etRegister, 0, 65535, base.etRegister),
    divider,
    pollIntervalMs: clampInt(
      input.pollIntervalMs,
      250,
      10000,
      base.pollIntervalMs,
    ),
    timeoutMs: clampInt(input.timeoutMs, 100, 3000, base.timeoutMs),
    turnaroundDelayMs: clampInt(
      input.turnaroundDelayMs,
      20,
      1000,
      base.turnaroundDelayMs,
    ),
    signed: readBool(input.signed, base.signed),
    enableEt: readBool(input.enableEt, base.enableEt),
    targetDtrPct: clampNumber(input.targetDtrPct, 5, 40, base.targetDtrPct),
    rorWindowSec,
    audioAlertEnabled: readBool(input.audioAlertEnabled, base.audioAlertEnabled),
    autoChargeEnabled: readBool(input.autoChargeEnabled, base.autoChargeEnabled),
    autoChargeMinPreheatC: clampNumber(
      input.autoChargeMinPreheatC,
      80,
      250,
      base.autoChargeMinPreheatC,
    ),
    autoChargeDropC: clampNumber(
      input.autoChargeDropC,
      2,
      15,
      base.autoChargeDropC,
    ),
    autoChargeWindowSec: clampInt(
      input.autoChargeWindowSec,
      2,
      10,
      base.autoChargeWindowSec,
    ),
    autoDryEndEnabled: readBool(input.autoDryEndEnabled, base.autoDryEndEnabled),
    autoDryEndTempC: clampNumber(
      input.autoDryEndTempC,
      120,
      180,
      base.autoDryEndTempC,
    ),
    autoFcReminderEnabled: readBool(
      input.autoFcReminderEnabled,
      base.autoFcReminderEnabled,
    ),
    autoFcReminderTempC: clampNumber(
      input.autoFcReminderTempC,
      170,
      215,
      base.autoFcReminderTempC,
    ),
    autoFcEnabled: readBool(input.autoFcEnabled, base.autoFcEnabled),
    autoFcTempC: clampNumber(input.autoFcTempC, 175, 220, base.autoFcTempC),
    autoDropEnabled: readBool(input.autoDropEnabled, base.autoDropEnabled),
    autoDropRequireFc: readBool(input.autoDropRequireFc, base.autoDropRequireFc),
    autoDropMinSec: clampInt(
      input.autoDropMinSec,
      60,
      900,
      base.autoDropMinSec,
    ),
    autoDropDropC: clampNumber(input.autoDropDropC, 2, 20, base.autoDropDropC),
    autoDropWindowSec: clampInt(
      input.autoDropWindowSec,
      1,
      10,
      base.autoDropWindowSec,
    ),
    autoDropPeakLookbackSec: clampInt(
      input.autoDropPeakLookbackSec,
      5,
      45,
      base.autoDropPeakLookbackSec,
    ),
    autoEndDelaySec: clampInt(
      input.autoEndDelaySec,
      0,
      300,
      base.autoEndDelaySec,
    ),
    modulatorPresets,
  };
}

export function formatSerialLine(config: ModbusConfig): string {
  const parityChar =
    config.parity === 'none' ? 'N' : config.parity === 'even' ? 'E' : 'O';
  const fcLabel = `FC0${config.fc}`;
  const sensorLabel = config.enableEt ? 'BT+ET' : 'BT Only';
  return `${config.baudRate} ${config.dataBits}${parityChar}${config.stopBits} · ${fcLabel} · ${sensorLabel}`;
}

export function loadConfig(): ModbusConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return cloneConfig(PRESET_BASIC_AUTONICS);
    }
    return sanitizeConfig(JSON.parse(raw));
  } catch {
    return cloneConfig(PRESET_BASIC_AUTONICS);
  }
}

export function saveConfig(config: ModbusConfig): ModbusConfig {
  const clean = sanitizeConfig(config);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota or private-mode errors safely.
  }
  return clean;
}
