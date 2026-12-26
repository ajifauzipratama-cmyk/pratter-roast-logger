import type { ReadFunctionCode } from './modbus.ts';

export type PresetId =
  | 'pratter-basic-autonics'
  | 'pratter-plc-readonly'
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
  autoDropEnabled: boolean;
}

export interface PresetDefinition {
  id: PresetId;
  label: string;
  description: string;
  config: ModbusConfig | null;
}

const STORAGE_KEY = 'pratter-roast-logger.modbus-config.v1';

export const PRESET_BASIC_AUTONICS: ModbusConfig = {
  presetId: 'pratter-basic-autonics',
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
  autoDropEnabled: false,
};

export const PRESET_PLC_READONLY: ModbusConfig = {
  presetId: 'pratter-plc-readonly',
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
  autoDropEnabled: false,
};

export const MODBUS_PRESETS: readonly PresetDefinition[] = [
  {
    id: 'pratter-basic-autonics',
    label: 'Pratter Basic (Autonics)',
    description: '9600 8N2 · FC04 · BT Slave 1 (1000) · Single-Sensor default',
    config: PRESET_BASIC_AUTONICS,
  },
  {
    id: 'pratter-plc-readonly',
    label: 'Pratter PLC (Read-Only)',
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
  return { ...config };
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

export function getPresetConfig(
  presetId: PresetId,
  current?: ModbusConfig,
): ModbusConfig {
  const base =
    presetId === 'pratter-basic-autonics'
      ? cloneConfig(PRESET_BASIC_AUTONICS)
      : presetId === 'pratter-plc-readonly'
        ? cloneConfig(PRESET_PLC_READONLY)
        : {
            ...(current
              ? cloneConfig(current)
              : cloneConfig(PRESET_BASIC_AUTONICS)),
            presetId: 'custom' as const,
          };

  // Preserve user logger / Smart Assist preferences when switching hardware presets.
  if (current && presetId !== 'custom') {
    base.targetDtrPct = current.targetDtrPct;
    base.rorWindowSec = current.rorWindowSec;
    base.audioAlertEnabled = current.audioAlertEnabled;
    base.autoDropEnabled = current.autoDropEnabled;
  }

  return base;
}

export function sanitizeConfig(raw: unknown): ModbusConfig {
  const base = PRESET_BASIC_AUTONICS;
  if (!raw || typeof raw !== 'object') {
    return cloneConfig(base);
  }

  const input = raw as Record<string, unknown>;

  const presetId: PresetId =
    input.presetId === 'pratter-basic-autonics' ||
    input.presetId === 'pratter-plc-readonly' ||
    input.presetId === 'custom'
      ? input.presetId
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
    input.rorWindowSec === 60 ? 60 : input.rorWindowSec === 30 ? 30 : base.rorWindowSec;

  return {
    presetId,
    baudRate,
    dataBits: 8,
    parity,
    stopBits,
    fc,
    btSlaveId: clampInt(input.btSlaveId, 1, 247, base.btSlaveId),
    btRegister: clampInt(input.btRegister, 0, 65535, base.btRegister),
    etSlaveId: clampInt(input.etSlaveId, 1, 247, base.etSlaveId),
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
    signed: typeof input.signed === 'boolean' ? input.signed : base.signed,
    enableEt:
      typeof input.enableEt === 'boolean' ? input.enableEt : base.enableEt,
    targetDtrPct: clampNumber(input.targetDtrPct, 5, 40, base.targetDtrPct),
    rorWindowSec,
    audioAlertEnabled:
      typeof input.audioAlertEnabled === 'boolean'
        ? input.audioAlertEnabled
        : base.audioAlertEnabled,
    autoDropEnabled:
      typeof input.autoDropEnabled === 'boolean'
        ? input.autoDropEnabled
        : base.autoDropEnabled,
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
