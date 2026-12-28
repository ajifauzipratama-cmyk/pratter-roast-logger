import type {
  RuntimePlatform,
  SerialDeviceInfo,
} from '../platform/types.ts';
import {
  MODBUS_PRESETS,
  formatSerialLine,
  type ModbusConfig,
  type PresetId,
} from '../core/profiles.ts';
import type {
  ConnectionState,
  DiagnosticCounters,
  HexLogEntry,
  LogDirection,
  TemperatureReading,
} from '../hardware/serial.ts';

const MAX_LOG_LINES = 200;

export interface DiagnosticViewHandlers {
  onBackToLogger: () => void;
  onScanDevices: () => void;
  onRequestPermission: (device: SerialDeviceInfo) => void;
  onConnectDevice: (device: SerialDeviceInfo) => void;
  onDisconnectDevice: () => void;
  onTogglePolling: () => void;
  onToggleKeepAwake: () => void;
  onPresetSelect: (presetId: PresetId) => void;
  onOpenSettings: () => void;
  onResetCounters: () => void;
}

export interface DiagnosticViewController {
  setScanBusy: (busy: boolean) => void;
  setKeepAwakeState: (active: boolean, busy?: boolean) => void;
  setConfig: (config: ModbusConfig) => void;
  setConnectionState: (state: ConnectionState, activeDeviceId: string | null) => void;
  setReading: (reading: TemperatureReading | null) => void;
  setCounters: (counters: DiagnosticCounters) => void;
  renderDevices: (devices: SerialDeviceInfo[]) => void;
  showDeviceMessage: (text: string, tone?: 'neutral' | 'info' | 'error') => void;
  appendLog: (entry: HexLogEntry) => void;
  appendSystemLog: (text: string, direction?: LogDirection) => void;
}

function formatHexId(value: number): string {
  return `0x${value.toString(16).toUpperCase().padStart(4, '0')}`;
}

function getVendorLabel(vendorId: number): string {
  switch (vendorId) {
    case 1027:
      return 'FTDI';
    case 6790:
      return 'WCH CH340/CH341';
    case 4292:
      return 'Silicon Labs CP210x';
    case 1659:
      return 'Prolific PL2303';
    default:
      return 'Unknown / Custom USB-Serial';
  }
}

function formatTimeMs(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function createMetaRow(label: string, value: string): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'flex items-baseline justify-between gap-2 text-xs';

  const keyEl = document.createElement('span');
  keyEl.className = 'text-zinc-400';
  keyEl.textContent = label;

  const valEl = document.createElement('span');
  valEl.className = 'font-mono-tech text-right text-zinc-100 break-all';
  valEl.textContent = value;

  row.append(keyEl, valEl);
  return row;
}

function directionColorClass(direction: LogDirection): string {
  switch (direction) {
    case 'TX':
      return 'text-amber-300';
    case 'RX':
      return 'text-emerald-300';
    case 'ERR':
      return 'text-red-300';
    case 'SYS':
      return 'text-sky-300';
  }
}

function badgeClassForState(state: ConnectionState): string {
  switch (state) {
    case 'POLLING':
      return 'font-mono-tech rounded border border-emerald-500/50 bg-emerald-950/70 px-2.5 py-0.5 text-xs font-bold text-emerald-300';
    case 'CONNECTED':
      return 'font-mono-tech rounded border border-cyan-500/50 bg-cyan-950/70 px-2.5 py-0.5 text-xs font-bold text-cyan-300';
    case 'CONNECTING':
    case 'RECONNECTING':
      return 'font-mono-tech rounded border border-amber-500/50 bg-amber-950/70 px-2.5 py-0.5 text-xs font-bold text-amber-300';
    case 'DISCONNECTED':
      return 'font-mono-tech rounded border border-zinc-600 bg-zinc-900 px-2.5 py-0.5 text-xs font-bold text-zinc-300';
  }
}

function createInlineTempDisplay(colorClass: string): {
  root: HTMLDivElement;
  numEl: HTMLSpanElement;
} {
  const root = document.createElement('div');
  root.className = `temp-readout-inline font-mono-tech mt-1 font-bold tracking-tight ${colorClass}`;

  const numEl = document.createElement('span');
  numEl.className = 'text-4xl sm:text-5xl';
  numEl.textContent = '---.-';

  const unitEl = document.createElement('span');
  unitEl.className = 'text-lg opacity-80 sm:text-xl';
  unitEl.textContent = '°C';

  root.append(numEl, unitEl);
  return { root, numEl };
}

export function createDiagnosticView(
  root: HTMLElement,
  options: {
    version: string;
    isAndroidNative: boolean;
    platformLabel?: string;
    requiresUsbPermission?: boolean;
    runtime?: RuntimePlatform;
    initialConfig: ModbusConfig;
    handlers: DiagnosticViewHandlers;
  },
): DiagnosticViewController {
  const {
    version,
    isAndroidNative,
    platformLabel,
    requiresUsbPermission = true,
    runtime,
    handlers,
  } = options;

  let currentConnectionState: ConnectionState = 'DISCONNECTED';
  let currentActiveDeviceId: string | null = null;
  let currentDevices: SerialDeviceInfo[] = [];
  let currentConfig: ModbusConfig = { ...options.initialConfig };
  let logPaused = false;
  const logEntries: HexLogEntry[] = [];

  const shell = document.createElement('main');
  shell.className =
    'safe-area-shell mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-4 bg-[#0b0d10] text-zinc-100';

  // ==================== HEADER ====================
  const header = document.createElement('header');
  header.className =
    'rounded-lg border border-[#2a323e] bg-[#13171d] px-4 py-3.5 shadow-sm';

  const headerRow = document.createElement('div');
  headerRow.className = 'flex flex-wrap items-center justify-between gap-3';

  const leftHead = document.createElement('div');
  leftHead.className = 'flex flex-wrap items-center gap-3';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className =
    'cursor-pointer rounded-md border border-sky-500/60 bg-sky-500/15 px-3 py-1.5 text-xs font-bold text-sky-300 transition hover:bg-sky-500/25';
  backBtn.textContent = '← Kembali ke Logger';
  backBtn.addEventListener('click', () => handlers.onBackToLogger());

  const titleWrap = document.createElement('div');
  const title = document.createElement('h1');
  title.className = 'text-lg font-bold tracking-wide text-zinc-100';
  title.textContent = 'Diagnostik USB & Modbus HEX';

  const subtitle = document.createElement('p');
  subtitle.className = 'text-xs text-zinc-400';
  subtitle.textContent =
    'Polling & sesi roasting tetap berjalan saat membuka layar ini.';
  titleWrap.append(title, subtitle);

  leftHead.append(backBtn, titleWrap);

  const badgeRow = document.createElement('div');
  badgeRow.className = 'flex flex-wrap items-center gap-2';

  const readOnlyBadge = document.createElement('span');
  readOnlyBadge.className =
    'font-mono-tech rounded border border-emerald-500/60 bg-emerald-950/70 px-2.5 py-0.5 text-xs font-bold tracking-wide text-emerald-300';
  readOnlyBadge.textContent = 'READ-ONLY (FC 03/04)';

  const versionBadge = document.createElement('span');
  versionBadge.className =
    'font-mono-tech rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-xs text-zinc-300';
  versionBadge.textContent = version;

  const platformBadge = document.createElement('span');
  platformBadge.className = isAndroidNative
    ? 'font-mono-tech rounded border border-cyan-500/40 bg-cyan-950/60 px-2 py-0.5 text-xs font-semibold text-cyan-300'
    : 'font-mono-tech rounded border border-amber-500/40 bg-amber-950/60 px-2 py-0.5 text-xs font-semibold text-amber-300';
  platformBadge.textContent =
    platformLabel ?? (isAndroidNative ? 'Android Native' : 'Web Preview');

  const keepAwakeBtn = document.createElement('button');
  keepAwakeBtn.type = 'button';
  keepAwakeBtn.className =
    'font-mono-tech cursor-pointer rounded border border-zinc-600 bg-[#1a2029] px-2.5 py-1 text-xs font-semibold text-zinc-200 transition hover:border-amber-500/60 hover:text-amber-300 disabled:opacity-50';
  keepAwakeBtn.textContent = 'KeepAwake: OFF';
  keepAwakeBtn.addEventListener('click', () => handlers.onToggleKeepAwake());

  badgeRow.append(readOnlyBadge, versionBadge, platformBadge, keepAwakeBtn);
  headerRow.append(leftHead, badgeRow);
  header.append(headerRow);

  // ==================== MAIN GRID ====================
  const grid = document.createElement('div');
  grid.className = 'grid flex-1 grid-cols-1 gap-4 lg:grid-cols-12';

  const leftCol = document.createElement('div');
  leftCol.className = 'flex flex-col gap-4 lg:col-span-7';

  const rightCol = document.createElement('div');
  rightCol.className = 'flex flex-col gap-4 lg:col-span-5';

  // ==================== TEMPERATURE PANEL ====================
  const tempSection = document.createElement('section');
  tempSection.className =
    'rounded-lg border border-[#2a323e] bg-[#13171d] p-4 shadow-sm';

  const tempTop = document.createElement('div');
  tempTop.className = 'mb-3 flex flex-wrap items-center justify-between gap-2';

  const tempLabelWrap = document.createElement('div');
  tempLabelWrap.className = 'flex flex-wrap items-center gap-2';

  const tempHeading = document.createElement('h2');
  tempHeading.className =
    'text-xs font-semibold uppercase tracking-wider text-zinc-400';
  tempHeading.textContent = 'Pembacaan Suhu Langsung';

  const stateBadge = document.createElement('span');
  stateBadge.className = badgeClassForState('DISCONNECTED');
  stateBadge.textContent = 'DISCONNECTED';

  tempLabelWrap.append(tempHeading, stateBadge);

  const lastUpdateEl = document.createElement('span');
  lastUpdateEl.className = 'font-mono-tech text-xs text-zinc-400';
  lastUpdateEl.textContent = 'Update: --:--:--.---';

  tempTop.append(tempLabelWrap, lastUpdateEl);

  const tempCards = document.createElement('div');
  tempCards.className = 'grid grid-cols-1 gap-3 sm:grid-cols-2';

  // BT card
  const btCard = document.createElement('div');
  btCard.className =
    'rounded-lg border border-sky-500/35 bg-[#0f1318] p-4';
  const btLabel = document.createElement('div');
  btLabel.className = 'flex items-center justify-between gap-2 text-xs font-bold tracking-wider text-sky-400';
  const btTitleSpan = document.createElement('span');
  btTitleSpan.textContent = 'BT (BEAN TEMP)';
  const btAddrBadge = document.createElement('span');
  btAddrBadge.className =
    'font-mono-tech rounded border border-sky-500/40 bg-sky-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300';
  btAddrBadge.textContent = 'ID=1 · @1000';
  btLabel.append(btTitleSpan, btAddrBadge);
  const btDisplay = createInlineTempDisplay('text-sky-300');
  const btRawEl = document.createElement('div');
  btRawEl.className = 'font-mono-tech mt-1.5 text-xs text-zinc-400';
  btRawEl.textContent = 'RAW: --';
  btCard.append(btLabel, btDisplay.root, btRawEl);

  // ET card
  const etCard = document.createElement('div');
  etCard.className =
    'rounded-lg border border-rose-500/35 bg-[#0f1318] p-4';
  const etLabel = document.createElement('div');
  etLabel.className = 'flex items-center justify-between gap-2 text-xs font-bold tracking-wider text-rose-400';
  const etTitleSpan = document.createElement('span');
  etTitleSpan.textContent = 'ET (EXHAUST TEMP)';
  const etAddrBadge = document.createElement('span');
  etAddrBadge.className =
    'font-mono-tech rounded border border-rose-500/40 bg-rose-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300';
  etAddrBadge.textContent = 'OFF';
  etLabel.append(etTitleSpan, etAddrBadge);
  const etDisplay = createInlineTempDisplay('text-rose-300');
  const etRawEl = document.createElement('div');
  etRawEl.className = 'font-mono-tech mt-1.5 text-xs text-zinc-400';
  etRawEl.textContent = 'RAW: --';
  etCard.append(etLabel, etDisplay.root, etRawEl);

  tempCards.append(btCard, etCard);

  // Polling control bar
  const pollRow = document.createElement('div');
  pollRow.className = 'mt-3.5 flex flex-wrap items-center justify-between gap-2';

  const pollBtn = document.createElement('button');
  pollBtn.type = 'button';
  pollBtn.disabled = true;
  pollBtn.className =
    'cursor-pointer rounded-md bg-emerald-500 px-5 py-2.5 text-sm font-bold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-zinc-700 disabled:text-zinc-400';
  pollBtn.textContent = 'Start Polling';
  pollBtn.addEventListener('click', () => handlers.onTogglePolling());

  const mappingSummary = document.createElement('div');
  mappingSummary.className = 'font-mono-tech text-xs text-zinc-400';

  pollRow.append(pollBtn, mappingSummary);
  tempSection.append(tempTop, tempCards, pollRow);

  // ==================== PRESET BAR ====================
  const presetSection = document.createElement('section');
  presetSection.className =
    'rounded-lg border border-[#2a323e] bg-[#13171d] p-4';

  const presetRow = document.createElement('div');
  presetRow.className = 'flex flex-wrap items-end justify-between gap-3';

  const presetSelectWrap = document.createElement('div');
  presetSelectWrap.className = 'min-w-[220px] flex-1';

  const presetLabel = document.createElement('label');
  presetLabel.htmlFor = 'diag-preset-select';
  presetLabel.className =
    'mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400';
  presetLabel.textContent = 'Preset Mesin';

  const presetSelect = document.createElement('select');
  presetSelect.id = 'diag-preset-select';
  presetSelect.className =
    'font-mono-tech w-full rounded-md border border-zinc-700 bg-[#0d1117] px-3 py-2 text-sm text-zinc-100 focus:border-amber-500 focus:outline-none';
  for (const preset of MODBUS_PRESETS) {
    const opt = document.createElement('option');
    opt.value = preset.id;
    opt.textContent = preset.label;
    presetSelect.append(opt);
  }
  presetSelect.addEventListener('change', () => {
    handlers.onPresetSelect(presetSelect.value as PresetId);
  });

  presetSelectWrap.append(presetLabel, presetSelect);

  const settingsBtn = document.createElement('button');
  settingsBtn.type = 'button';
  settingsBtn.className =
    'cursor-pointer rounded-md border border-amber-500/60 bg-amber-500/15 px-4 py-2 text-sm font-semibold text-amber-300 transition hover:bg-amber-500/25';
  settingsBtn.textContent = 'Settings';
  settingsBtn.addEventListener('click', () => handlers.onOpenSettings());

  presetRow.append(presetSelectWrap, settingsBtn);

  const serialSummaryEl = document.createElement('p');
  serialSummaryEl.className = 'font-mono-tech mt-2.5 text-xs text-zinc-400';

  presetSection.append(presetRow, serialSummaryEl);

  // ==================== COUNTERS + HEX LOG ====================
  const diagSection = document.createElement('section');
  diagSection.className =
    'flex flex-1 flex-col rounded-lg border border-[#2a323e] bg-[#13171d] p-4';

  const counterHeader = document.createElement('div');
  counterHeader.className = 'mb-2.5 flex flex-wrap items-center justify-between gap-2';

  const counterHeading = document.createElement('h2');
  counterHeading.className =
    'text-xs font-semibold uppercase tracking-wider text-zinc-400';
  counterHeading.textContent = 'Statistik & Raw Hex TX/RX';

  const resetCounterBtn = document.createElement('button');
  resetCounterBtn.type = 'button';
  resetCounterBtn.className =
    'cursor-pointer rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-500 hover:text-zinc-100';
  resetCounterBtn.textContent = 'Reset Counter';
  resetCounterBtn.addEventListener('click', () => handlers.onResetCounters());

  counterHeader.append(counterHeading, resetCounterBtn);

  const counterGrid = document.createElement('div');
  counterGrid.className = 'mb-3 grid grid-cols-3 gap-2 sm:grid-cols-6';

  const counterValues: Record<keyof DiagnosticCounters, HTMLDivElement> = {
    tx: document.createElement('div'),
    rx: document.createElement('div'),
    crcOk: document.createElement('div'),
    crcErr: document.createElement('div'),
    timeout: document.createElement('div'),
    exception: document.createElement('div'),
  };

  const counterMeta: Array<{
    key: keyof DiagnosticCounters;
    label: string;
    color: string;
  }> = [
    { key: 'tx', label: 'TX', color: 'text-amber-300' },
    { key: 'rx', label: 'RX', color: 'text-cyan-300' },
    { key: 'crcOk', label: 'CRC OK', color: 'text-emerald-300' },
    { key: 'crcErr', label: 'CRC ERR', color: 'text-red-300' },
    { key: 'timeout', label: 'TIMEOUT', color: 'text-orange-300' },
    { key: 'exception', label: 'EXC', color: 'text-rose-300' },
  ];

  for (const item of counterMeta) {
    const box = document.createElement('div');
    box.className =
      'rounded border border-zinc-800 bg-[#0d1117] px-2 py-1.5 text-center';
    const lbl = document.createElement('div');
    lbl.className = 'text-[10px] font-semibold tracking-wider text-zinc-400';
    lbl.textContent = item.label;
    const val = counterValues[item.key];
    val.className = `font-mono-tech text-base font-bold ${item.color}`;
    val.textContent = '0';
    box.append(lbl, val);
    counterGrid.append(box);
  }

  const logToolbar = document.createElement('div');
  logToolbar.className = 'mb-2 flex flex-wrap items-center justify-between gap-2';

  const logCountEl = document.createElement('span');
  logCountEl.className = 'font-mono-tech text-[11px] text-zinc-400';
  logCountEl.textContent = `0 / ${MAX_LOG_LINES} baris`;

  const logBtnRow = document.createElement('div');
  logBtnRow.className = 'flex items-center gap-1.5';

  const pauseBtn = document.createElement('button');
  pauseBtn.type = 'button';
  pauseBtn.className =
    'cursor-pointer rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:border-amber-500/60 hover:text-amber-300';
  pauseBtn.textContent = 'Pause';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className =
    'cursor-pointer rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:border-cyan-500/60 hover:text-cyan-300';
  copyBtn.textContent = 'Copy Log';

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className =
    'cursor-pointer rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:border-zinc-500 hover:text-white';
  clearBtn.textContent = 'Bersihkan';

  logBtnRow.append(pauseBtn, copyBtn, clearBtn);
  logToolbar.append(logCountEl, logBtnRow);

  const logContainer = document.createElement('div');
  logContainer.className =
    'font-mono-tech h-64 overflow-y-auto rounded-md border border-zinc-800 bg-[#080a0d] p-2.5 text-[11px] leading-relaxed lg:h-72';
  logContainer.setAttribute('aria-live', 'off');

  function renderLogLine(entry: HexLogEntry): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'whitespace-pre-wrap break-words';

    const ts = document.createElement('span');
    ts.className = 'text-zinc-500';
    ts.textContent = `[${entry.timestamp}] `;

    const dir = document.createElement('span');
    dir.className = `font-bold ${directionColorClass(entry.direction)}`;
    dir.textContent = `${entry.direction.padEnd(3, ' ')} `;

    const msg = document.createElement('span');
    msg.className =
      entry.direction === 'ERR' ? 'text-red-200' : 'text-zinc-200';
    msg.textContent = entry.text;

    row.append(ts, dir, msg);
    return row;
  }

  function flushLogView(): void {
    const frag = document.createDocumentFragment();
    for (const entry of logEntries) {
      frag.append(renderLogLine(entry));
    }
    logContainer.replaceChildren(frag);
    logCountEl.textContent = `${logEntries.length} / ${MAX_LOG_LINES} baris${logPaused ? ' (PAUSED)' : ''}`;
    if (!logPaused) {
      logContainer.scrollTop = logContainer.scrollHeight;
    }
  }

  pauseBtn.addEventListener('click', () => {
    logPaused = !logPaused;
    pauseBtn.textContent = logPaused ? 'Resume' : 'Pause';
    pauseBtn.className = logPaused
      ? 'cursor-pointer rounded border border-amber-500/60 bg-amber-950/60 px-2.5 py-1 text-xs font-semibold text-amber-300'
      : 'cursor-pointer rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 hover:border-amber-500/60 hover:text-amber-300';
    if (!logPaused) {
      flushLogView();
    } else {
      logCountEl.textContent = `${logEntries.length} / ${MAX_LOG_LINES} baris (PAUSED)`;
    }
  });

  copyBtn.addEventListener('click', async () => {
    const text = logEntries
      .map((e) => `[${e.timestamp}] ${e.direction.padEnd(3, ' ')} ${e.text}`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      const original = copyBtn.textContent;
      copyBtn.textContent = 'Tersalin!';
      setTimeout(() => {
        copyBtn.textContent = original;
      }, 1200);
    } catch {
      appendSystemLog('Clipboard tidak tersedia pada WebView/browser ini.', 'ERR');
    }
  });

  clearBtn.addEventListener('click', () => {
    logEntries.length = 0;
    flushLogView();
    appendSystemLog('Log dibersihkan.', 'SYS');
  });

  diagSection.append(counterHeader, counterGrid, logToolbar, logContainer);

  // ==================== USB DEVICES PANEL ====================
  const usbSection = document.createElement('section');
  usbSection.className =
    'flex flex-1 flex-col rounded-lg border border-[#2a323e] bg-[#13171d] p-4';

  const usbTop = document.createElement('div');
  usbTop.className = 'mb-3 flex flex-wrap items-center justify-between gap-2';

  const usbTitleWrap = document.createElement('div');
  const usbTitle = document.createElement('h2');
  usbTitle.className =
    'text-xs font-semibold uppercase tracking-wider text-zinc-400';
  usbTitle.textContent = 'Perangkat USB-to-RS485 (OTG)';
  const usbCount = document.createElement('span');
  usbCount.className = 'font-mono-tech text-xs text-zinc-400';
  usbCount.textContent = '0 perangkat';
  usbTitleWrap.append(usbTitle, usbCount);

  const scanBtn = document.createElement('button');
  scanBtn.type = 'button';
  scanBtn.className =
    'cursor-pointer rounded-md bg-amber-500 px-3.5 py-2 text-xs font-bold text-zinc-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50';
  scanBtn.textContent = 'Scan USB Devices';
  scanBtn.addEventListener('click', () => handlers.onScanDevices());

  usbTop.append(usbTitleWrap, scanBtn);

  const devicesContainer = document.createElement('div');
  devicesContainer.className = 'flex flex-col gap-3';

  usbSection.append(usbTop, devicesContainer);

  leftCol.append(tempSection, presetSection, diagSection);
  rightCol.append(usbSection);
  grid.append(leftCol, rightCol);

  shell.append(header, grid);
  root.replaceChildren(shell);

  function showDeviceMessage(
    text: string,
    tone: 'neutral' | 'info' | 'error' = 'neutral',
  ): void {
    devicesContainer.replaceChildren();
    const box = document.createElement('div');
    const toneClass =
      tone === 'error'
        ? 'border-red-500/40 bg-red-950/40 text-red-200'
        : tone === 'info'
          ? 'border-amber-500/40 bg-amber-950/30 text-amber-200'
          : 'border-zinc-800 bg-[#0f1318] text-zinc-400';
    box.className = `rounded-md border p-3 text-xs leading-relaxed ${toneClass}`;
    box.textContent = text;
    devicesContainer.append(box);
  }

  function appendLog(entry: HexLogEntry): void {
    logEntries.push(entry);
    if (logEntries.length > MAX_LOG_LINES) {
      logEntries.shift();
    }

    if (logPaused) {
      logCountEl.textContent = `${logEntries.length} / ${MAX_LOG_LINES} baris (PAUSED)`;
      return;
    }

    logContainer.append(renderLogLine(entry));
    while (logContainer.childElementCount > MAX_LOG_LINES) {
      logContainer.firstElementChild?.remove();
    }
    logCountEl.textContent = `${logEntries.length} / ${MAX_LOG_LINES} baris`;
    logContainer.scrollTop = logContainer.scrollHeight;
  }

  function appendSystemLog(text: string, direction: LogDirection = 'SYS'): void {
    appendLog({
      timestamp: formatTimeMs(new Date()),
      direction,
      text,
    });
  }

  function setConfig(cfg: ModbusConfig): void {
    currentConfig = { ...cfg };
    presetSelect.value = cfg.presetId;
    serialSummaryEl.textContent = `${formatSerialLine(cfg)} · DIV /${cfg.divider} · ${cfg.signed ? 'int16' : 'uint16'} · Poll ${cfg.pollIntervalMs}ms · TO ${cfg.timeoutMs}ms`;
    btAddrBadge.textContent = `ID=${cfg.btSlaveId} · @${cfg.btRegister}`;
    etAddrBadge.textContent = cfg.enableEt
      ? `ID=${cfg.etSlaveId} · @${cfg.etRegister}`
      : 'OFF';
    mappingSummary.textContent = cfg.enableEt
      ? `BT ID=${cfg.btSlaveId}:@${cfg.btRegister} | ET ID=${cfg.etSlaveId}:@${cfg.etRegister} (${cfg.btSlaveId !== cfg.etSlaveId ? 'Dual-PID' : 'Single-ID'})`
      : `BT ID=${cfg.btSlaveId}:@${cfg.btRegister} | ET: OFF`;

    etCard.classList.toggle('opacity-50', !cfg.enableEt);
    if (!cfg.enableEt) {
      etDisplay.numEl.textContent = '---.-';
      etRawEl.className = 'font-mono-tech mt-1.5 text-xs text-zinc-400';
      etRawEl.textContent = 'NONAKTIF (Single-Sensor BT)';
    } else if (etRawEl.textContent === 'NONAKTIF (Single-Sensor BT)') {
      etRawEl.className = 'font-mono-tech mt-1.5 text-xs text-zinc-400';
      etRawEl.textContent = 'RAW: --';
    }
  }

  function renderDevices(devices: SerialDeviceInfo[]): void {
    currentDevices = devices.map((d) => ({ ...d }));
    usbCount.textContent = `${devices.length} perangkat`;
    devicesContainer.replaceChildren();

    if (devices.length === 0) {
      showDeviceMessage(
        'Tidak ada adapter USB-to-Serial terdeteksi. Pastikan kabel OTG terpasang dan chip adapter didukung (FTDI, CH340/CH341, CP210x, PL2303).',
        'neutral',
      );
      return;
    }

    for (const device of devices) {
      const isThisActive =
        currentActiveDeviceId === device.deviceId &&
        currentConnectionState !== 'DISCONNECTED';

      const card = document.createElement('article');
      card.className = isThisActive
        ? 'rounded-md border border-emerald-500/50 bg-[#172126] p-3.5'
        : 'rounded-md border border-zinc-700 bg-[#1a2029] p-3.5';

      const cardTop = document.createElement('div');
      cardTop.className = 'mb-2 flex flex-wrap items-center justify-between gap-2';

      const nameEl = document.createElement('h3');
      nameEl.className = 'font-mono-tech text-xs font-bold text-amber-400 break-all';
      nameEl.textContent = device.deviceName || `Device ${device.deviceId}`;

      const permBadge = document.createElement('span');
      if (!requiresUsbPermission) {
        permBadge.className =
          'font-mono-tech rounded border border-emerald-500/40 bg-emerald-950/60 px-2 py-0.5 text-[10px] font-semibold text-emerald-300';
        permBadge.textContent = 'SIAP';
      } else {
        permBadge.className = device.hasPermission
          ? 'font-mono-tech rounded border border-emerald-500/40 bg-emerald-950/60 px-2 py-0.5 text-[10px] font-semibold text-emerald-300'
          : 'font-mono-tech rounded border border-zinc-600 bg-zinc-900 px-2 py-0.5 text-[10px] text-zinc-300';
        permBadge.textContent = device.hasPermission ? 'IZIN: AKTIF' : 'IZIN: BELUM';
      }

      cardTop.append(nameEl, permBadge);

      const meta = document.createElement('div');
      meta.className = 'space-y-1 border-t border-zinc-700/70 pt-2';
      meta.append(
        createMetaRow('deviceId', device.deviceId),
        createMetaRow(
          'vendorId',
          device.vendorId !== null
            ? `${device.vendorId} (${formatHexId(device.vendorId)}) — ${getVendorLabel(device.vendorId)}`
            : '--',
        ),
        createMetaRow(
          'productId',
          device.productId !== null
            ? `${device.productId} (${formatHexId(device.productId)})`
            : '--',
        ),
        createMetaRow('driverType', device.driverType),
        createMetaRow('portCount', String(device.portCount)),
      );

      const actionRow = document.createElement('div');
      actionRow.className = 'mt-3 flex flex-wrap items-center gap-2';

      if (requiresUsbPermission) {
        const reqBtn = document.createElement('button');
        reqBtn.type = 'button';
        reqBtn.disabled = device.hasPermission;
        reqBtn.className = device.hasPermission
          ? 'cursor-not-allowed rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-500'
          : 'cursor-pointer rounded-md border border-amber-500/60 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-300 transition hover:bg-amber-500/25';
        reqBtn.textContent = 'Request Permission';
        reqBtn.addEventListener('click', () => handlers.onRequestPermission(device));
        actionRow.append(reqBtn);
      }

      const connBtn = document.createElement('button');
      connBtn.type = 'button';
      if (isThisActive) {
        connBtn.className =
          'cursor-pointer rounded-md border border-red-500/60 bg-red-950/60 px-3 py-1.5 text-xs font-semibold text-red-200 transition hover:bg-red-900/60';
        connBtn.textContent = 'Disconnect';
        connBtn.disabled = currentConnectionState === 'CONNECTING';
        connBtn.addEventListener('click', () => handlers.onDisconnectDevice());
      } else {
        const canConnect =
          (!requiresUsbPermission || device.hasPermission) &&
          currentConnectionState !== 'CONNECTING';
        connBtn.disabled = !canConnect;
        connBtn.className = canConnect
          ? 'cursor-pointer rounded-md bg-cyan-500 px-3 py-1.5 text-xs font-bold text-zinc-950 transition hover:bg-cyan-400'
          : 'cursor-not-allowed rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-500';
        connBtn.textContent = 'Connect';
        connBtn.addEventListener('click', () => handlers.onConnectDevice(device));
      }

      actionRow.append(connBtn);
      card.append(cardTop, meta, actionRow);
      devicesContainer.append(card);
    }
  }

  function setConnectionState(
    state: ConnectionState,
    activeDeviceId: string | null,
  ): void {
    currentConnectionState = state;
    currentActiveDeviceId = activeDeviceId;

    stateBadge.className = badgeClassForState(state);
    stateBadge.textContent = state;

    if (state === 'POLLING') {
      pollBtn.disabled = false;
      pollBtn.textContent = 'Stop Polling';
      pollBtn.className =
        'cursor-pointer rounded-md bg-red-500 px-5 py-2.5 text-sm font-bold text-zinc-950 transition hover:bg-red-400';
    } else if (state === 'CONNECTED') {
      pollBtn.disabled = false;
      pollBtn.textContent = 'Start Polling';
      pollBtn.className =
        'cursor-pointer rounded-md bg-emerald-500 px-5 py-2.5 text-sm font-bold text-zinc-950 transition hover:bg-emerald-400';
    } else {
      pollBtn.disabled = true;
      pollBtn.textContent = 'Start Polling';
      pollBtn.className =
        'cursor-not-allowed rounded-md bg-zinc-700 px-5 py-2.5 text-sm font-bold text-zinc-400';
    }

    if (currentDevices.length > 0) {
      renderDevices(currentDevices);
    }
  }

  function setReading(reading: TemperatureReading | null): void {
    const normalRawClass = 'font-mono-tech mt-1.5 text-xs text-zinc-400';
    if (!reading) {
      btDisplay.numEl.textContent = '---.-';
      btRawEl.textContent = 'RAW: --';
      etDisplay.numEl.textContent = '---.-';
      etRawEl.className = normalRawClass;
      etRawEl.textContent = currentConfig.enableEt
        ? 'RAW: --'
        : 'NONAKTIF (Single-Sensor BT)';
      lastUpdateEl.textContent = 'Update: --:--:--.---';
      return;
    }

    btDisplay.numEl.textContent =
      reading.bt !== null ? reading.bt.toFixed(1) : '---.-';
    btRawEl.textContent =
      reading.btRaw !== null
        ? `RAW: ${reading.btRaw} (0x${(reading.btRaw & 0xffff).toString(16).toUpperCase().padStart(4, '0')})`
        : 'RAW: --';

    if (currentConfig.enableEt) {
      etDisplay.numEl.textContent =
        reading.et !== null ? reading.et.toFixed(1) : '---.-';
      if (reading.etRaw !== null) {
        etRawEl.className = normalRawClass;
        etRawEl.textContent = `RAW: ${reading.etRaw} (0x${(reading.etRaw & 0xffff).toString(16).toUpperCase().padStart(4, '0')})`;
      } else if (reading.bt !== null) {
        etRawEl.className = 'font-mono-tech mt-1.5 text-xs text-amber-300/90';
        etRawEl.textContent = `RAW: -- (ET ID=${currentConfig.etSlaveId} timeout/gagal)`;
      } else {
        etRawEl.className = normalRawClass;
        etRawEl.textContent = 'RAW: --';
      }
    } else {
      etDisplay.numEl.textContent = '---.-';
      etRawEl.className = normalRawClass;
      etRawEl.textContent = 'NONAKTIF (Single-Sensor BT)';
    }

    lastUpdateEl.textContent = `Update: ${formatTimeMs(reading.timestamp)}`;
  }

  function setCounters(counters: DiagnosticCounters): void {
    counterValues.tx.textContent = String(counters.tx);
    counterValues.rx.textContent = String(counters.rx);
    counterValues.crcOk.textContent = String(counters.crcOk);
    counterValues.crcErr.textContent = String(counters.crcErr);
    counterValues.timeout.textContent = String(counters.timeout);
    counterValues.exception.textContent = String(counters.exception);
  }

  function setKeepAwakeState(active: boolean, busy = false): void {
    keepAwakeBtn.disabled = busy;
    keepAwakeBtn.textContent = active ? 'KeepAwake: ON' : 'KeepAwake: OFF';
    keepAwakeBtn.className = active
      ? 'font-mono-tech cursor-pointer rounded border border-emerald-500/60 bg-emerald-950/60 px-2.5 py-1 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-900/60 disabled:opacity-50'
      : 'font-mono-tech cursor-pointer rounded border border-zinc-600 bg-[#1a2029] px-2.5 py-1 text-xs font-semibold text-zinc-200 transition hover:border-amber-500/60 hover:text-amber-300 disabled:opacity-50';
  }

  setConfig(options.initialConfig);
  if (runtime === 'desktop') {
    showDeviceMessage(
      'Sambungkan adapter USB-to-RS485 (COM port), lalu tekan "Scan USB Devices".',
      'neutral',
    );
  } else if (isAndroidNative) {
    showDeviceMessage(
      'Sambungkan adapter USB-to-RS485 melalui kabel OTG, lalu tekan "Scan USB Devices".',
      'neutral',
    );
  } else {
    showDeviceMessage(
      'Mode Web Preview: USB Serial OTG hanya aktif di APK Android native. Kembali ke Logger dan klik badge LIVE -> MOCK untuk simulasi kurva roasting lengkap.',
      'info',
    );
  }

  return {
    setScanBusy(busy: boolean) {
      scanBtn.disabled = busy;
      scanBtn.textContent = busy ? 'Scanning...' : 'Scan USB Devices';
    },
    setKeepAwakeState,
    setConfig,
    setConnectionState,
    setReading,
    setCounters,
    renderDevices,
    showDeviceMessage,
    appendLog,
    appendSystemLog,
  };
}
