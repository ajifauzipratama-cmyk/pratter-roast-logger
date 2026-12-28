import {
  Chart,
  Legend,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
} from 'chart.js';
import type { MockSpeed } from '../hardware/mockSerial.ts';
import type { ConnectionState } from '../hardware/serial.ts';
import {
  buildModulatorStepSeries,
  computeReferenceDeviation,
} from '../core/batchMath.ts';
import type { BatchRecord } from '../core/batchTypes.ts';
import type {
  ModulatorChannel,
  ModulatorPresets,
  RoastEvent,
  RoastPoint,
  RoastSnapshot,
} from '../core/roastEngine.ts';
import {
  createChartScopePlugin,
  type ChartScopePluginState,
  type ScopeProjectionLabel,
} from './chartScopePlugin.ts';

Chart.register(
  LineController,
  LineElement,
  PointElement,
  LinearScale,
  Tooltip,
  Legend,
);

export type SourceMode = 'LIVE' | 'MOCK';
export type ThemeMode = 'dark' | 'light';

const ET_DATASET_LABEL = 'ET (°C)';

export interface LoggerViewHandlers {
  onToggleSource: () => void;
  onSelectMockSpeed: (speed: MockSpeed) => void;
  onSimulateCharge: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onOpenDiagnostics: () => void;
  onOpenHistory: () => void;
  onOpenReport: () => void;
  onReconnect: () => void;
  onClearReference: () => void;
  onClearBbp: () => void;
  onLogModulator: (channel: ModulatorChannel, value: number) => void;
  onUndoModulator: () => void;
  onPrimaryAction: () => void;
  onUndo: () => void;
  onAddNote: (text: string) => void;
  onStopConfirm: () => void;
}

export interface LoggerViewController {
  setTheme: (theme: ThemeMode) => void;
  setSourceStatus: (params: {
    mode: SourceMode;
    connectionState: ConnectionState;
    mockSpeed: MockSpeed;
    roastState: RoastSnapshot['state'];
    autoChargeEnabled: boolean;
    errorMessage: string | null;
  }) => void;
  setEnableEt: (enabled: boolean) => void;
  setTargetDtrPct: (pct: number) => void;
  setModulatorPresets: (presets: ModulatorPresets) => void;
  setReferenceBatch: (ref: BatchRecord | null) => void;
  setSnapshot: (snapshot: RoastSnapshot) => void;
  showToast: (message: string, tone?: 'info' | 'warn' | 'error') => void;
  resizeChart: () => void;
}

function formatClock(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatCountdown(remainingSec: number): string {
  const rounded = Math.round(remainingSec);
  const abs = Math.abs(rounded);
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  const sign = rounded >= 0 ? '-' : '+';
  return `${sign}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function createInlineReadout(
  valueClass: string,
  unitText: string,
  unitClass: string,
): { root: HTMLDivElement; numEl: HTMLSpanElement } {
  const root = document.createElement('div');
  root.className = 'temp-readout-inline font-mono-tech font-bold tracking-tight';

  const numEl = document.createElement('span');
  numEl.className = valueClass;
  numEl.textContent = '---.-';

  const unitEl = document.createElement('span');
  unitEl.className = unitClass;
  unitEl.textContent = unitText;

  root.append(numEl, unitEl);
  return { root, numEl };
}

export function createLoggerView(
  root: HTMLElement,
  options: {
    version: string;
    initialTheme: ThemeMode;
    initialEnableEt: boolean;
    initialTargetDtrPct: number;
    initialModulatorPresets: ModulatorPresets;
    handlers: LoggerViewHandlers;
  },
): LoggerViewController {
  const { version, handlers } = options;
  let currentTheme: ThemeMode = options.initialTheme;
  let enableEt = options.initialEnableEt;
  let targetDtrPct = options.initialTargetDtrPct;
  let modulatorPresets: ModulatorPresets = {
    gas: [...options.initialModulatorPresets.gas],
    airflow: [...options.initialModulatorPresets.airflow],
    drum: [...options.initialModulatorPresets.drum],
  };
  let activeModPopoverChannel: ModulatorChannel | null = null;
  let currentRoastState: RoastSnapshot['state'] = 'IDLE';
  let latestModCount = 0;
  let latestNotes: RoastSnapshot['notes'] = [];

  // Cached active reference curve (populated from memory; zero per-second IndexedDB reads)
  let activeRef: BatchRecord | null = null;
  let refLabel = '';
  let refChargeTempC: number | null = null;
  let refTpTimeSec: number | null = null;
  let refDropTimeSec: number | null = null;
  let refPlottedPoints: RoastPoint[] = [];
  let refMarkerEvents: RoastEvent[] = [];

  const scopeState: ChartScopePluginState = {
    theme: currentTheme,
    mode: 'live',
    events: [],
    phases: {
      drySec: null,
      midSec: null,
      devSec: null,
      dryPct: null,
      midPct: null,
      devPct: null,
    },
    elapsedSec: 0,
    isLiveRoasting: false,
    currentPoint: null,
    projectionEndLabel: null,
    referenceEvents: [],
    modulators: [],
    fillBackground: false,
  };

  const shell = document.createElement('main');
  shell.className =
    'safe-area-shell mx-auto flex min-h-dvh w-full flex-col gap-2.5 lg:h-dvh lg:overflow-hidden';

  // ==================== 1-ROW HEADER ====================
  const header = document.createElement('header');
  header.className =
    'theme-panel flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2';

  const headLeft = document.createElement('div');
  headLeft.className = 'flex flex-wrap items-center gap-2';

  const sourceBtn = document.createElement('button');
  sourceBtn.type = 'button';
  sourceBtn.className =
    'font-mono-tech cursor-pointer rounded-md border px-2.5 py-1 text-xs font-bold tracking-wide transition disabled:cursor-not-allowed disabled:opacity-75';
  sourceBtn.textContent = '● IDLE';
  sourceBtn.title = 'Klik untuk berpindah LIVE / MOCK (terkunci saat ROASTING)';
  sourceBtn.addEventListener('click', () => handlers.onToggleSource());

  const speedGroup = document.createElement('div');
  speedGroup.className = 'hidden items-center gap-1';
  const speedButtons = new Map<MockSpeed, HTMLButtonElement>();
  ([1, 5, 10] as MockSpeed[]).forEach((spd) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className =
      'font-mono-tech cursor-pointer rounded border px-2 py-0.5 text-[11px] font-bold transition';
    btn.textContent = `${spd}x`;
    btn.addEventListener('click', () => handlers.onSelectMockSpeed(spd));
    speedButtons.set(spd, btn);
    speedGroup.append(btn);
  });

  const pourBeansBtn = document.createElement('button');
  pourBeansBtn.type = 'button';
  pourBeansBtn.className =
    'hidden cursor-pointer rounded-md border border-sky-500/60 bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-bold text-sky-300 transition hover:bg-sky-500/25';
  pourBeansBtn.textContent = 'Tuang Biji';
  pourBeansBtn.title = 'Simulasikan penurunan suhu Charge untuk uji Auto-Charge';
  pourBeansBtn.addEventListener('click', () => handlers.onSimulateCharge());

  const coolingPill = document.createElement('span');
  coolingPill.className =
    'font-mono-tech hidden rounded-md border border-cyan-500/60 bg-cyan-950/70 px-2.5 py-0.5 text-[11px] font-bold text-cyan-300';
  coolingPill.textContent = 'COOLING 15s';

  const refIdlePill = document.createElement('div');
  refIdlePill.className =
    'font-mono-tech hidden items-center gap-1.5 rounded-md border border-sky-500/50 bg-sky-500/10 px-2 py-0.5 text-[11px] font-semibold text-sky-300';
  const refIdleText = document.createElement('span');
  refIdleText.className = 'max-w-[200px] truncate';
  const refIdleClearBtn = document.createElement('button');
  refIdleClearBtn.type = 'button';
  refIdleClearBtn.className =
    'cursor-pointer rounded px-1 text-xs font-bold text-sky-200 hover:bg-sky-500/25 hover:text-white';
  refIdleClearBtn.textContent = '×';
  refIdleClearBtn.title = 'Lepas kurva referensi';
  refIdleClearBtn.setAttribute('aria-label', 'Lepas kurva referensi');
  refIdleClearBtn.addEventListener('click', () => handlers.onClearReference());
  refIdlePill.append(refIdleText, refIdleClearBtn);

  const connectUsbShortcutBtn = document.createElement('button');
  connectUsbShortcutBtn.type = 'button';
  connectUsbShortcutBtn.className =
    'hidden cursor-pointer rounded-md border border-amber-500/60 bg-amber-500/15 px-2.5 py-1 text-xs font-bold text-amber-400 transition hover:bg-amber-500/25';
  connectUsbShortcutBtn.textContent = 'Hubungkan USB';
  connectUsbShortcutBtn.addEventListener('click', () => handlers.onOpenDiagnostics());

  const reconnectHeaderBtn = document.createElement('button');
  reconnectHeaderBtn.type = 'button';
  reconnectHeaderBtn.className =
    'hidden cursor-pointer rounded-md border border-red-500/70 bg-amber-500 px-2.5 py-1 text-xs font-bold text-zinc-950 transition hover:bg-amber-400';
  reconnectHeaderBtn.textContent = 'Sambung Ulang';
  reconnectHeaderBtn.addEventListener('click', () => handlers.onReconnect());

  const versionTag = document.createElement('span');
  versionTag.className =
    'font-mono-tech theme-text-muted hidden text-[11px] xl:inline';
  versionTag.textContent = version;

  headLeft.append(
    sourceBtn,
    speedGroup,
    pourBeansBtn,
    coolingPill,
    refIdlePill,
    connectUsbShortcutBtn,
    reconnectHeaderBtn,
    versionTag,
  );

  // Center compact phase metrics
  const headMetrics = document.createElement('div');
  headMetrics.className =
    'font-mono-tech flex flex-wrap items-center gap-3 text-xs font-semibold';

  function createHeaderMetric(label: string, accentClass: string): {
    wrap: HTMLDivElement;
    val: HTMLSpanElement;
  } {
    const wrap = document.createElement('div');
    wrap.className = 'flex items-baseline gap-1 whitespace-nowrap';
    const lbl = document.createElement('span');
    lbl.className = 'theme-text-muted text-[10px]';
    lbl.textContent = label;
    const val = document.createElement('span');
    val.className = accentClass;
    val.textContent = '--%';
    wrap.append(lbl, val);
    return { wrap, val };
  }

  const dryMetric = createHeaderMetric('DRY', 'text-sky-400');
  const midMetric = createHeaderMetric('MID', 'text-amber-400');
  const devMetric = createHeaderMetric('DEV', 'text-emerald-400');

  const etaWrap = document.createElement('div');
  etaWrap.className =
    'theme-inset flex items-baseline gap-1.5 whitespace-nowrap rounded border px-2 py-0.5';
  const etaLabel = document.createElement('span');
  etaLabel.className = 'theme-text-muted text-[10px]';
  etaLabel.textContent = '>FC';
  const etaValue = document.createElement('span');
  etaValue.className = 'text-xs font-bold text-amber-400';
  etaValue.textContent = '--:--';
  etaWrap.append(etaLabel, etaValue);

  const deltaRefBadge = document.createElement('span');
  deltaRefBadge.className =
    'font-mono-tech hidden whitespace-nowrap rounded border border-emerald-500/50 bg-emerald-500/15 px-2 py-0.5 text-xs font-bold text-emerald-300';
  deltaRefBadge.textContent = 'ΔRef --';

  headMetrics.append(dryMetric.wrap, midMetric.wrap, devMetric.wrap, etaWrap, deltaRefBadge);

  // Right shortcuts + main timer
  const headRight = document.createElement('div');
  headRight.className = 'flex items-center gap-1.5';

  const themeBtn = document.createElement('button');
  themeBtn.type = 'button';
  themeBtn.className =
    'theme-elevated cursor-pointer rounded border px-2.5 py-1 text-xs font-semibold transition hover:border-amber-500/60';
  themeBtn.addEventListener('click', () => handlers.onToggleTheme());

  const viewReportBtn = document.createElement('button');
  viewReportBtn.type = 'button';
  viewReportBtn.className =
    'hidden cursor-pointer rounded border border-emerald-500/60 bg-emerald-500/15 px-2.5 py-1 text-xs font-bold text-emerald-400 transition hover:bg-emerald-500/25';
  viewReportBtn.textContent = 'Lihat Laporan';
  viewReportBtn.addEventListener('click', () => handlers.onOpenReport());

  const historyBtn = document.createElement('button');
  historyBtn.type = 'button';
  historyBtn.className =
    'theme-elevated cursor-pointer rounded border px-2.5 py-1 text-xs font-semibold transition hover:border-amber-500/60';
  historyBtn.textContent = 'Riwayat';
  historyBtn.title = 'Buka Riwayat Batch Lokal';
  historyBtn.addEventListener('click', () => handlers.onOpenHistory());

  const settingsBtn = document.createElement('button');
  settingsBtn.type = 'button';
  settingsBtn.className =
    'theme-elevated cursor-pointer rounded border px-2.5 py-1 text-xs font-semibold transition hover:border-amber-500/60';
  settingsBtn.textContent = 'Settings';
  settingsBtn.addEventListener('click', () => handlers.onOpenSettings());

  const hexBtn = document.createElement('button');
  hexBtn.type = 'button';
  hexBtn.className =
    'font-mono-tech theme-elevated cursor-pointer rounded border px-2.5 py-1 text-xs font-bold transition hover:border-cyan-500/60';
  hexBtn.textContent = 'HEX';
  hexBtn.title = 'Buka layar Diagnostik USB & Modbus HEX';
  hexBtn.addEventListener('click', () => handlers.onOpenDiagnostics());

  const timerEl = document.createElement('div');
  timerEl.className =
    'font-mono-tech ml-2 text-2xl font-bold leading-none tracking-tight sm:text-3xl';
  timerEl.textContent = '00:00';

  headRight.append(viewReportBtn, historyBtn, themeBtn, settingsBtn, hexBtn, timerEl);
  header.append(headLeft, headMetrics, headRight);

  // ==================== ERROR BANNER (NON-DESTRUCTIVE) ====================
  const errorBanner = document.createElement('div');
  errorBanner.className =
    'hidden shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-red-500/60 bg-red-950/75 px-3 py-2 text-xs text-red-100';
  errorBanner.setAttribute('role', 'alert');

  const errorText = document.createElement('span');
  errorText.className = 'font-medium';

  const reconnectBtn = document.createElement('button');
  reconnectBtn.type = 'button';
  reconnectBtn.className =
    'cursor-pointer rounded bg-amber-500 px-3 py-1 text-xs font-bold text-zinc-950 hover:bg-amber-400';
  reconnectBtn.textContent = 'Sambung Ulang';
  reconnectBtn.addEventListener('click', () => handlers.onReconnect());

  errorBanner.append(errorText, reconnectBtn);

  // Toast strip for subtle feedback (e.g. Undo / Note added / Auto-drop)
  const toastEl = document.createElement('div');
  toastEl.className =
    'hidden shrink-0 rounded-md border px-3 py-1.5 text-xs font-medium';
  toastEl.setAttribute('aria-live', 'polite');
  let toastTimerId: ReturnType<typeof setTimeout> | null = null;

  function showToast(
    message: string,
    tone: 'info' | 'warn' | 'error' = 'info',
  ): void {
    if (toastTimerId !== null) {
      clearTimeout(toastTimerId);
    }
    toastEl.textContent = message;
    toastEl.className =
      tone === 'error'
        ? 'shrink-0 rounded-md border border-red-500/50 bg-red-950/70 px-3 py-1.5 text-xs font-medium text-red-200'
        : tone === 'warn'
          ? 'shrink-0 rounded-md border border-amber-500/50 bg-amber-950/70 px-3 py-1.5 text-xs font-medium text-amber-200'
          : 'shrink-0 rounded-md border border-sky-500/50 bg-sky-950/70 px-3 py-1.5 text-xs font-medium text-sky-200';
    toastTimerId = setTimeout(() => {
      toastEl.classList.add('hidden');
      toastTimerId = null;
    }, 3200);
  }

  // ==================== CENTER AREA (75% CHART / 25% READOUTS) ====================
  const centerGrid = document.createElement('div');
  centerGrid.className =
    'grid min-h-0 flex-1 grid-cols-1 gap-2.5 lg:grid-cols-12';

  // Left: Full-height Chart (Phase Bar lives inside chartScopePlugin at top of chart)
  const chartCol = document.createElement('section');
  chartCol.className =
    'theme-panel flex min-h-[320px] flex-col rounded-lg border p-2.5 lg:col-span-9 lg:min-h-0';

  const canvasWrap = document.createElement('div');
  canvasWrap.className = 'relative min-h-[280px] flex-1 lg:min-h-0';

  const canvas = document.createElement('canvas');

  // Compact Quick-Tap Modulator Pills (G / A / D) — visible only during ROASTING
  const modPillBar = document.createElement('div');
  modPillBar.className =
    'hidden flex-wrap items-center justify-end gap-1.5 pb-1.5';

  const modPillMeta: Record<
    ModulatorChannel,
    { short: string; label: string; idleCls: string; activeCls: string }
  > = {
    gas: {
      short: 'G',
      label: 'Gas',
      idleCls:
        'font-mono-tech cursor-pointer rounded-md border border-orange-500/50 bg-orange-500/15 px-2.5 py-1 text-[11px] font-bold text-orange-300 transition hover:bg-orange-500/25',
      activeCls:
        'font-mono-tech cursor-pointer rounded-md border border-orange-400 bg-orange-500 px-2.5 py-1 text-[11px] font-bold text-zinc-950',
    },
    airflow: {
      short: 'A',
      label: 'Airflow',
      idleCls:
        'font-mono-tech cursor-pointer rounded-md border border-cyan-500/50 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-bold text-cyan-300 transition hover:bg-cyan-500/25',
      activeCls:
        'font-mono-tech cursor-pointer rounded-md border border-cyan-400 bg-cyan-500 px-2.5 py-1 text-[11px] font-bold text-zinc-950',
    },
    drum: {
      short: 'D',
      label: 'Drum',
      idleCls:
        'font-mono-tech cursor-pointer rounded-md border border-violet-500/50 bg-violet-500/15 px-2.5 py-1 text-[11px] font-bold text-violet-300 transition hover:bg-violet-500/25',
      activeCls:
        'font-mono-tech cursor-pointer rounded-md border border-violet-400 bg-violet-500 px-2.5 py-1 text-[11px] font-bold text-zinc-950',
    },
  };

  const modPillBtns = new Map<ModulatorChannel, HTMLButtonElement>();
  const modPopover = document.createElement('div');
  modPopover.className =
    'theme-panel absolute top-1.5 right-1.5 z-20 hidden max-w-[calc(100%-0.75rem)] flex-wrap items-center gap-1.5 rounded-lg border border-amber-500/60 p-2 shadow-lg';

  const modPopoverTitle = document.createElement('span');
  modPopoverTitle.className =
    'font-mono-tech mr-1 text-[11px] font-bold uppercase tracking-wider text-amber-400';

  const modPresetWrap = document.createElement('div');
  modPresetWrap.className = 'flex flex-wrap items-center gap-1.5';

  const modUndoBtn = document.createElement('button');
  modUndoBtn.type = 'button';
  modUndoBtn.className =
    'font-mono-tech cursor-pointer rounded border border-zinc-600 bg-zinc-900 px-2 py-1 text-[11px] font-bold text-zinc-200 hover:border-amber-500/60 disabled:cursor-not-allowed disabled:opacity-40';
  modUndoBtn.textContent = '↺ Undo';
  modUndoBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    handlers.onUndoModulator();
    closeModPopover();
  });

  const modCloseBtn = document.createElement('button');
  modCloseBtn.type = 'button';
  modCloseBtn.className =
    'cursor-pointer rounded border border-zinc-600/70 px-1.5 py-0.5 text-xs font-bold theme-text-muted hover:text-white';
  modCloseBtn.textContent = '×';
  modCloseBtn.setAttribute('aria-label', 'Tutup panel modulator');
  modCloseBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeModPopover();
  });

  modPopover.append(modPopoverTitle, modPresetWrap, modUndoBtn, modCloseBtn);

  function syncModPillStyles(): void {
    (['gas', 'airflow', 'drum'] as ModulatorChannel[]).forEach((ch) => {
      const btn = modPillBtns.get(ch);
      if (!btn) return;
      btn.className =
        activeModPopoverChannel === ch
          ? modPillMeta[ch].activeCls
          : modPillMeta[ch].idleCls;
    });
  }

  function closeModPopover(): void {
    activeModPopoverChannel = null;
    modPopover.classList.add('hidden');
    modPopover.classList.remove('flex');
    syncModPillStyles();
  }

  function openModPopover(ch: ModulatorChannel): void {
    if (currentRoastState !== 'ROASTING') {
      closeModPopover();
      return;
    }
    if (activeModPopoverChannel === ch) {
      closeModPopover();
      return;
    }
    activeModPopoverChannel = ch;
    modPopoverTitle.textContent = modPillMeta[ch].label;
    modPresetWrap.replaceChildren();
    const values = modulatorPresets[ch];
    for (const v of values) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'font-mono-tech min-h-[38px] min-w-[44px] cursor-pointer rounded-md border border-zinc-500/60 bg-zinc-900/90 px-2.5 py-1 text-xs font-bold text-zinc-100 hover:border-amber-400 hover:bg-amber-500 hover:text-zinc-950';
      btn.textContent = Number.isInteger(v) ? String(v) : v.toFixed(1);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handlers.onLogModulator(ch, v);
        closeModPopover();
      });
      modPresetWrap.append(btn);
    }
    modUndoBtn.disabled = latestModCount === 0;
    modPopover.classList.remove('hidden');
    modPopover.classList.add('flex');
    syncModPillStyles();
  }

  (['gas', 'airflow', 'drum'] as ModulatorChannel[]).forEach((ch) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = modPillMeta[ch].idleCls;
    btn.textContent = `${modPillMeta[ch].short} --`;
    btn.title = `Catat perubahan ${modPillMeta[ch].label}`;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openModPopover(ch);
    });
    modPillBtns.set(ch, btn);
    modPillBar.append(btn);
  });

  canvasWrap.append(canvas, modPopover);
  chartCol.append(modPillBar, canvasWrap);

  // Right: Large Tabular Readouts Panel (25%)
  const sideCol = document.createElement('aside');
  sideCol.className = 'flex flex-col gap-2.5 lg:col-span-3 lg:min-h-0';

  // ET Card (hidden automatically when enableEt === false)
  const etCard = document.createElement('div');
  etCard.className =
    'theme-panel flex flex-col justify-center rounded-lg border px-4 py-3';
  const etLbl = document.createElement('div');
  etLbl.className = 'text-[11px] font-bold tracking-wider text-rose-400';
  etLbl.textContent = 'ET · EXHAUST TEMP';
  const etReadout = createInlineReadout(
    'text-4xl xl:text-5xl text-rose-400',
    '°C',
    'text-lg opacity-80',
  );
  etCard.append(etLbl, etReadout.root);

  // BT Card
  const btCard = document.createElement('div');
  btCard.className =
    'theme-panel flex flex-1 flex-col justify-center rounded-lg border px-4 py-3';
  const btLbl = document.createElement('div');
  btLbl.className = 'text-[11px] font-bold tracking-wider text-sky-400';
  btLbl.textContent = 'BT · BEAN TEMP';
  const btReadout = createInlineReadout(
    'text-5xl xl:text-6xl text-sky-400',
    '°C',
    'text-xl opacity-80',
  );
  btCard.append(btLbl, btReadout.root);

  // RoR Card
  const rorCard = document.createElement('div');
  rorCard.className =
    'theme-panel flex flex-1 flex-col justify-center rounded-lg border px-4 py-3';
  const rorLbl = document.createElement('div');
  rorLbl.className = 'text-[11px] font-bold tracking-wider text-amber-400';
  rorLbl.textContent = 'ΔBT · RoR';
  const rorReadout = createInlineReadout(
    'text-4xl xl:text-5xl text-amber-400',
    '°C/m',
    'text-base opacity-80',
  );
  rorCard.append(rorLbl, rorReadout.root);

  // Dynamic EST. DE Card (visible during ROASTING before DE / BT >= targetDeTempC)
  const estDeCard = document.createElement('div');
  estDeCard.className =
    'theme-panel hidden flex-col justify-center gap-1 rounded-lg border border-sky-500/50 px-4 py-3';
  const estDeTop = document.createElement('div');
  estDeTop.className = 'flex items-center justify-between gap-2';
  const estDeTitle = document.createElement('span');
  estDeTitle.className = 'text-[11px] font-bold tracking-wider text-sky-400';
  estDeTitle.textContent = 'EST. DE';
  estDeTop.append(estDeTitle);

  const estDeClockEl = document.createElement('div');
  estDeClockEl.className = 'font-mono-tech text-3xl font-bold text-sky-400';
  estDeClockEl.textContent = '--:--';

  const estDeSubEl = document.createElement('div');
  estDeSubEl.className = 'font-mono-tech text-xs theme-text-secondary';
  estDeSubEl.textContent = 'Menunggu TP · Target 150 °C';

  estDeCard.append(estDeTop, estDeClockEl, estDeSubEl);

  // Dynamic EST. FC Card (visible during ROASTING post-DE / BT >= targetDeTempC before FC_START)
  const estFcCard = document.createElement('div');
  estFcCard.className =
    'theme-panel hidden flex-col justify-center gap-1 rounded-lg border border-amber-500/50 px-4 py-3';
  const estFcTop = document.createElement('div');
  estFcTop.className = 'flex items-center justify-between gap-2';
  const estFcTitle = document.createElement('span');
  estFcTitle.className = 'text-[11px] font-bold tracking-wider text-amber-400';
  estFcTitle.textContent = 'EST. FC';
  estFcTop.append(estFcTitle);

  const estFcClockEl = document.createElement('div');
  estFcClockEl.className = 'font-mono-tech text-3xl font-bold text-amber-400';
  estFcClockEl.textContent = '--:--';

  const estFcSubEl = document.createElement('div');
  estFcSubEl.className = 'font-mono-tech text-xs theme-text-secondary';
  estFcSubEl.textContent = 'Sisa --:-- · Target 195 °C';

  estFcCard.append(estFcTop, estFcClockEl, estFcSubEl);

  // Dynamic DTR / Target Drop Card (visible prominently after FC_START)
  const dtrCard = document.createElement('div');
  dtrCard.className =
    'hidden flex-col justify-center gap-1 rounded-lg border border-emerald-500/50 bg-emerald-950/35 px-4 py-3';
  const dtrTop = document.createElement('div');
  dtrTop.className = 'flex items-center justify-between gap-2';
  const dtrTitle = document.createElement('span');
  dtrTitle.className = 'text-[11px] font-bold tracking-wider text-emerald-400';
  dtrTitle.textContent = `TARGET DTR ${targetDtrPct}%`;
  const anomalyPill = document.createElement('span');
  anomalyPill.className =
    'font-mono-tech hidden rounded px-2 py-0.5 text-[10px] font-bold';
  dtrTop.append(dtrTitle, anomalyPill);

  const dtrCountdownEl = document.createElement('div');
  dtrCountdownEl.className =
    'font-mono-tech text-3xl font-bold text-emerald-300';
  dtrCountdownEl.textContent = '--:--';

  const dtrSubEl = document.createElement('div');
  dtrSubEl.className = 'font-mono-tech text-xs theme-text-secondary';
  dtrSubEl.textContent = 'Target Drop: --:-- · Proj --.- °C';

  const anomalyReasonEl = document.createElement('div');
  anomalyReasonEl.className = 'hidden text-[11px] font-semibold text-amber-300';

  dtrCard.append(dtrTop, dtrCountdownEl, dtrSubEl, anomalyReasonEl);

  // Dynamic BBP Card (visible when activeBbp !== null and state !== 'ROASTING')
  const bbpCard = document.createElement('div');
  bbpCard.className =
    'theme-panel hidden flex-col justify-center gap-1 rounded-lg border border-cyan-500/50 px-4 py-3';
  const bbpTop = document.createElement('div');
  bbpTop.className = 'flex items-center justify-between gap-2';
  const bbpTitle = document.createElement('span');
  bbpTitle.className = 'text-[11px] font-bold tracking-wider text-cyan-400';
  bbpTitle.textContent = 'BBP · ANTAR BATCH';
  const bbpClearBtn = document.createElement('button');
  bbpClearBtn.type = 'button';
  bbpClearBtn.className =
    'cursor-pointer rounded border border-zinc-600/60 px-1.5 py-0.5 text-[11px] font-bold theme-text-muted hover:border-red-500/60 hover:text-red-300';
  bbpClearBtn.textContent = '×';
  bbpClearBtn.title = 'Lewati / reset timer BBP';
  bbpClearBtn.setAttribute('aria-label', 'Reset timer BBP');
  bbpClearBtn.addEventListener('click', () => handlers.onClearBbp());
  bbpTop.append(bbpTitle, bbpClearBtn);

  const bbpClockEl = document.createElement('div');
  bbpClockEl.className = 'font-mono-tech text-3xl font-bold text-cyan-400';
  bbpClockEl.textContent = 'BBP 00:00';

  const bbpSubEl = document.createElement('div');
  bbpSubEl.className = 'font-mono-tech text-xs theme-text-secondary';
  bbpSubEl.textContent = 'Min -- · Pulih --';

  bbpCard.append(bbpTop, bbpClockEl, bbpSubEl);

  sideCol.append(etCard, btCard, rorCard, bbpCard, estDeCard, estFcCard, dtrCard);
  centerGrid.append(chartCol, sideCol);

  // ==================== SAFE-TOUCH FOOTER (min-h 60px) ====================
  const footer = document.createElement('footer');
  footer.className = 'grid shrink-0 grid-cols-12 gap-2';

  const undoBtn = document.createElement('button');
  undoBtn.type = 'button';
  undoBtn.disabled = true;
  undoBtn.className =
    'theme-panel col-span-3 min-h-[60px] cursor-pointer rounded-lg border px-2 text-sm font-bold transition hover:border-amber-500/60 disabled:cursor-not-allowed disabled:opacity-40 sm:col-span-2';
  undoBtn.textContent = '↺ UNDO';
  undoBtn.addEventListener('click', () => handlers.onUndo());

  const primaryBtn = document.createElement('button');
  primaryBtn.type = 'button';
  primaryBtn.className =
    'col-span-9 min-h-[60px] cursor-pointer rounded-lg bg-sky-500 px-4 text-lg font-extrabold tracking-wide text-zinc-950 transition hover:bg-sky-400 active:scale-[0.99] sm:col-span-6';
  primaryBtn.textContent = 'CHARGE';
  primaryBtn.addEventListener('click', () => handlers.onPrimaryAction());

  const noteBtn = document.createElement('button');
  noteBtn.type = 'button';
  noteBtn.className =
    'theme-panel col-span-6 min-h-[60px] cursor-pointer rounded-lg border px-3 text-sm font-bold transition hover:border-cyan-500/60 sm:col-span-2';
  noteBtn.textContent = '+ NOTE';

  const stopBtn = document.createElement('button');
  stopBtn.type = 'button';
  stopBtn.disabled = true;
  stopBtn.className =
    'col-span-6 min-h-[60px] cursor-pointer rounded-lg border border-red-500/50 bg-red-950/60 px-3 text-sm font-bold text-red-200 transition hover:bg-red-900/70 disabled:cursor-not-allowed disabled:opacity-40 sm:col-span-2';
  stopBtn.textContent = 'STOP';

  footer.append(undoBtn, primaryBtn, noteBtn, stopBtn);

  shell.append(header, errorBanner, toastEl, centerGrid, footer);
  root.replaceChildren(shell);

  // ==================== NOTE SHEET DIALOG ====================
  const noteDialog = document.createElement('dialog');
  noteDialog.className = 'industrial-dialog';
  noteDialog.setAttribute('aria-label', 'Tambah Catatan Sangrai');

  const noteBody = document.createElement('div');
  noteBody.className = 'space-y-3.5 p-5';

  const noteHead = document.createElement('div');
  noteHead.className = 'flex items-center justify-between';
  const noteTitle = document.createElement('h3');
  noteTitle.className = 'text-base font-bold';
  noteTitle.textContent = 'Tambah Catatan Sangrai';
  const noteCloseBtn = document.createElement('button');
  noteCloseBtn.type = 'button';
  noteCloseBtn.className =
    'theme-elevated cursor-pointer rounded border px-2.5 py-1 text-xs font-semibold';
  noteCloseBtn.textContent = 'Tutup';
  noteCloseBtn.addEventListener('click', () => noteDialog.close());
  noteHead.append(noteTitle, noteCloseBtn);

  const chipRow = document.createElement('div');
  chipRow.className = 'grid grid-cols-2 gap-2 sm:grid-cols-4';
  ['Burner -', 'Burner +', 'Airflow +', 'Airflow -'].forEach((label) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className =
      'min-h-[46px] cursor-pointer rounded-md border border-amber-500/50 bg-amber-500/15 px-3 py-2 text-sm font-bold text-amber-400 hover:bg-amber-500/25';
    chip.textContent = label;
    chip.addEventListener('click', () => {
      handlers.onAddNote(label);
      noteDialog.close();
    });
    chipRow.append(chip);
  });

  const noteForm = document.createElement('form');
  noteForm.className = 'flex gap-2';
  const noteInput = document.createElement('input');
  noteInput.type = 'text';
  noteInput.placeholder = 'Catatan custom (mis. Gas 1.5 kPa, aroma roti)...';
  noteInput.className =
    'theme-inset flex-1 rounded-md border px-3 py-2 text-sm focus:border-amber-500 focus:outline-none';
  const noteSaveBtn = document.createElement('button');
  noteSaveBtn.type = 'submit';
  noteSaveBtn.className =
    'cursor-pointer rounded-md bg-amber-500 px-4 py-2 text-sm font-bold text-zinc-950 hover:bg-amber-400';
  noteSaveBtn.textContent = 'Simpan';
  noteForm.append(noteInput, noteSaveBtn);
  noteForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = noteInput.value.trim();
    if (!text) {
      return;
    }
    handlers.onAddNote(text);
    noteInput.value = '';
    noteDialog.close();
  });

  const noteHistory = document.createElement('div');
  noteHistory.className =
    'theme-inset max-h-40 space-y-1.5 overflow-y-auto rounded-md border p-2.5 text-xs';

  function refreshNoteHistory(): void {
    noteHistory.replaceChildren();
    if (latestNotes.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'theme-text-muted';
      empty.textContent = 'Belum ada catatan pada sesi ini.';
      noteHistory.append(empty);
      return;
    }
    for (let i = latestNotes.length - 1; i >= 0; i -= 1) {
      const n = latestNotes[i];
      const row = document.createElement('div');
      row.className = 'font-mono-tech flex items-baseline gap-2';
      const ts = document.createElement('span');
      ts.className = 'theme-text-muted';
      ts.textContent = `${formatClock(n.timeSec)} (${n.bt.toFixed(1)}°)`;
      const txt = document.createElement('span');
      txt.className = 'font-sans';
      txt.textContent = n.text;
      row.append(ts, txt);
      noteHistory.append(row);
    }
  }

  noteBody.append(noteHead, chipRow, noteForm, noteHistory);
  noteDialog.append(noteBody);
  document.body.append(noteDialog);

  noteDialog.addEventListener('click', (e) => {
    if (e.target === noteDialog) {
      noteDialog.close();
    }
  });

  noteBtn.addEventListener('click', () => {
    refreshNoteHistory();
    if (!noteDialog.open) {
      noteDialog.showModal();
    }
  });

  // ==================== STOP CONFIRM DIALOG ====================
  const stopDialog = document.createElement('dialog');
  stopDialog.className = 'industrial-dialog';
  stopDialog.style.width = 'min(92vw, 26rem)';
  const stopBody = document.createElement('div');
  stopBody.className = 'space-y-4 p-5';
  const stopTitle = document.createElement('h3');
  stopTitle.className = 'text-base font-bold';
  stopTitle.textContent = 'Hentikan & Reset Sesi?';
  const stopDesc = document.createElement('p');
  stopDesc.className = 'theme-text-secondary text-sm';
  stopDesc.textContent =
    'Grafik, timer, dan event sangrai yang sedang berjalan akan direset kembali ke IDLE.';
  const stopActions = document.createElement('div');
  stopActions.className = 'flex justify-end gap-2';
  const stopCancelBtn = document.createElement('button');
  stopCancelBtn.type = 'button';
  stopCancelBtn.className =
    'theme-elevated cursor-pointer rounded-md border px-4 py-2 text-sm font-semibold';
  stopCancelBtn.textContent = 'Batal';
  stopCancelBtn.addEventListener('click', () => stopDialog.close());
  const stopOkBtn = document.createElement('button');
  stopOkBtn.type = 'button';
  stopOkBtn.className =
    'cursor-pointer rounded-md bg-red-500 px-4 py-2 text-sm font-bold text-zinc-950 hover:bg-red-400';
  stopOkBtn.textContent = 'Ya, Stop & Reset';
  stopOkBtn.addEventListener('click', () => {
    stopDialog.close();
    handlers.onStopConfirm();
  });
  stopActions.append(stopCancelBtn, stopOkBtn);
  stopBody.append(stopTitle, stopDesc, stopActions);
  stopDialog.append(stopBody);
  document.body.append(stopDialog);

  stopBtn.addEventListener('click', () => {
    if (!stopDialog.open) {
      stopDialog.showModal();
    }
  });

  // ==================== CHART.JS SETUP ====================
  const chart = new Chart(canvas, {
    type: 'line',
    data: {
      datasets: [
        {
          label: 'BT (°C)',
          data: [] as Array<{ x: number; y: number | null }>,
          yAxisID: 'y',
          order: 1,
          borderColor: '#38BDF8',
          backgroundColor: '#38BDF8',
          borderWidth: 2.5,
          pointRadius: 0,
          pointHitRadius: 14,
          pointHoverRadius: 4,
          tension: 0.2,
          spanGaps: false,
          parsing: false,
        },
        {
          label: 'ΔBT (RoR)',
          data: [] as Array<{ x: number; y: number | null }>,
          yAxisID: 'yRor',
          order: 2,
          borderColor: '#F59E0B',
          backgroundColor: '#F59E0B',
          borderWidth: 2,
          pointRadius: 0,
          pointHitRadius: 14,
          pointHoverRadius: 4,
          tension: 0.25,
          spanGaps: false,
          parsing: false,
        },
        {
          label: 'ET (°C)',
          data: [] as Array<{ x: number; y: number | null }>,
          yAxisID: 'y',
          order: 3,
          borderColor: '#F87171',
          backgroundColor: '#F87171',
          borderWidth: 1.8,
          pointRadius: 0,
          pointHitRadius: 14,
          pointHoverRadius: 4,
          tension: 0.2,
          spanGaps: false,
          hidden: !enableEt,
          parsing: false,
        },
        {
          label: 'Proyeksi',
          data: [] as Array<{ x: number; y: number }>,
          yAxisID: 'y',
          order: 4,
          borderColor: '#94A3B8',
          borderDash: [6, 5],
          borderWidth: 1.6,
          pointRadius: 0,
          pointHitRadius: 0,
          pointHoverRadius: 0,
          tension: 0,
          parsing: false,
        },
        {
          label: 'Ref BT',
          data: [] as Array<{ x: number; y: number | null }>,
          yAxisID: 'y',
          order: 10,
          borderColor: 'rgba(56, 189, 248, 0.36)',
          borderDash: [5, 4],
          borderWidth: 1.6,
          pointRadius: 0,
          pointHitRadius: 0,
          pointHoverRadius: 0,
          tension: 0.2,
          spanGaps: false,
          hidden: true,
          parsing: false,
        },
        {
          label: 'Ref ΔBT',
          data: [] as Array<{ x: number; y: number | null }>,
          yAxisID: 'yRor',
          order: 11,
          borderColor: 'rgba(245, 158, 11, 0.24)',
          borderDash: [3, 4],
          borderWidth: 1.2,
          pointRadius: 0,
          pointHitRadius: 0,
          pointHoverRadius: 0,
          tension: 0.25,
          spanGaps: false,
          hidden: true,
          parsing: false,
        },
        {
          label: 'Gas',
          data: [] as Array<{ x: number; y: number }>,
          yAxisID: 'yMod',
          order: 7,
          stepped: 'before',
          borderColor: 'rgba(249, 115, 22, 0.72)',
          backgroundColor: 'rgba(249, 115, 22, 0.72)',
          borderWidth: 1.8,
          pointRadius: 2,
          pointHitRadius: 0,
          pointHoverRadius: 0,
          spanGaps: false,
          parsing: false,
        },
        {
          label: 'Airflow',
          data: [] as Array<{ x: number; y: number }>,
          yAxisID: 'yMod',
          order: 8,
          stepped: 'before',
          borderColor: 'rgba(34, 211, 238, 0.72)',
          backgroundColor: 'rgba(34, 211, 238, 0.72)',
          borderWidth: 1.8,
          pointRadius: 2,
          pointHitRadius: 0,
          pointHoverRadius: 0,
          spanGaps: false,
          parsing: false,
        },
        {
          label: 'Drum',
          data: [] as Array<{ x: number; y: number }>,
          yAxisID: 'yMod',
          order: 9,
          stepped: 'before',
          borderColor: 'rgba(167, 139, 250, 0.72)',
          backgroundColor: 'rgba(167, 139, 250, 0.72)',
          borderWidth: 1.8,
          pointRadius: 2,
          pointHitRadius: 0,
          pointHoverRadius: 0,
          spanGaps: false,
          parsing: false,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: {
        mode: 'nearest',
        intersect: true,
      },
      plugins: {
        legend: {
          display: true,
          position: 'top',
          align: 'start',
          labels: {
            boxWidth: 12,
            boxHeight: 2,
            font: {
              family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              size: 11,
            },
            filter: (item, data) => {
              const ds =
                item.datasetIndex !== undefined
                  ? data.datasets[item.datasetIndex]
                  : undefined;
              if (ds?.label === ET_DATASET_LABEL && !enableEt) {
                return false;
              }
              if ((item.datasetIndex === 4 || item.datasetIndex === 5) && !activeRef) {
                return false;
              }
              if (
                item.datasetIndex !== undefined &&
                item.datasetIndex >= 6 &&
                item.datasetIndex <= 8
              ) {
                return Array.isArray(ds?.data) && ds.data.length > 0;
              }
              return true;
            },
          },
        },
        tooltip: {
          enabled: true,
          filter: (item) =>
            item.datasetIndex !== 3 &&
            item.datasetIndex !== 4 &&
            item.datasetIndex !== 5 &&
            item.datasetIndex !== 6 &&
            item.datasetIndex !== 7 &&
            item.datasetIndex !== 8,
          titleFont: {
            family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          },
          bodyFont: {
            family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          },
          callbacks: {
            title(items) {
              const first = items[0];
              if (!first) return '';
              return `Waktu ${formatClock((first.parsed.x ?? 0) * 60)}`;
            },
          },
        },
      },
      scales: {
        x: {
          type: 'linear',
          min: 0,
          suggestedMax: 12,
          title: {
            display: true,
            text: 'Menit',
            font: { size: 11 },
          },
          ticks: {
            stepSize: 1,
            font: {
              family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              size: 11,
            },
          },
        },
        y: {
          type: 'linear',
          position: 'left',
          min: 0,
          max: 280,
          title: {
            display: true,
            text: 'Suhu (°C)',
            font: { size: 11 },
          },
          ticks: {
            stepSize: 25,
            font: {
              family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              size: 11,
            },
          },
        },
        yRor: {
          type: 'linear',
          position: 'right',
          min: 0,
          max: 35,
          grid: {
            drawOnChartArea: false,
          },
          title: {
            display: true,
            text: 'RoR (°C/m)',
            font: { size: 11 },
          },
          ticks: {
            stepSize: 5,
            font: {
              family: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              size: 11,
            },
          },
        },
        yMod: {
          type: 'linear',
          display: false,
          min: -20,
          max: 400,
        },
      },
    },
    plugins: [createChartScopePlugin(scopeState)],
  });

  function applyChartTheme(theme: ThemeMode): void {
    const isDark = theme === 'dark';
    const gridColor = isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(71, 85, 105, 0.18)';
    const tickColor = isDark ? '#a1a1aa' : '#334155';
    const titleColor = isDark ? '#d4d4d8' : '#1e293b';

    scopeState.theme = theme;

    // Projection and shadow reference line contrast
    chart.data.datasets[3].borderColor = isDark ? '#94A3B8' : '#64748B';
    chart.data.datasets[4].borderColor = isDark
      ? 'rgba(56, 189, 248, 0.36)'
      : 'rgba(2, 132, 199, 0.34)';
    chart.data.datasets[5].borderColor = isDark
      ? 'rgba(245, 158, 11, 0.24)'
      : 'rgba(217, 119, 6, 0.24)';
    chart.data.datasets[6].borderColor = isDark
      ? 'rgba(249, 115, 22, 0.72)'
      : 'rgba(234, 88, 12, 0.78)';
    chart.data.datasets[6].backgroundColor = chart.data.datasets[6].borderColor;
    chart.data.datasets[7].borderColor = isDark
      ? 'rgba(34, 211, 238, 0.72)'
      : 'rgba(8, 145, 178, 0.78)';
    chart.data.datasets[7].backgroundColor = chart.data.datasets[7].borderColor;
    chart.data.datasets[8].borderColor = isDark
      ? 'rgba(167, 139, 250, 0.72)'
      : 'rgba(124, 58, 237, 0.78)';
    chart.data.datasets[8].backgroundColor = chart.data.datasets[8].borderColor;

    const legendLabels = chart.options.plugins?.legend?.labels;
    if (legendLabels) {
      legendLabels.color = titleColor;
    }

    const tooltip = chart.options.plugins?.tooltip;
    if (tooltip) {
      tooltip.backgroundColor = isDark
        ? 'rgba(15, 23, 42, 0.94)'
        : 'rgba(255, 255, 255, 0.96)';
      tooltip.titleColor = isDark ? '#f8fafc' : '#0f172a';
      tooltip.bodyColor = isDark ? '#e2e8f0' : '#1e293b';
      tooltip.borderColor = isDark ? '#334155' : '#cbd5e1';
      tooltip.borderWidth = 1;
    }

    const xScale = chart.options.scales?.x;
    const yScale = chart.options.scales?.y;
    const yRorScale = chart.options.scales?.yRor;

    if (xScale && xScale.grid && xScale.ticks && 'title' in xScale && xScale.title) {
      xScale.grid.color = gridColor;
      xScale.ticks.color = tickColor;
      xScale.title.color = titleColor;
    }
    if (yScale && yScale.grid && yScale.ticks && 'title' in yScale && yScale.title) {
      yScale.grid.color = gridColor;
      yScale.ticks.color = tickColor;
      yScale.title.color = titleColor;
    }
    if (yRorScale && yRorScale.ticks && 'title' in yRorScale && yRorScale.title) {
      yRorScale.ticks.color = isDark ? '#fbbf24' : '#b45309';
      yRorScale.title.color = isDark ? '#fbbf24' : '#b45309';
    }

    chart.update('none');
  }

  function setTheme(theme: ThemeMode): void {
    currentTheme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    themeBtn.textContent = theme === 'dark' ? '☀ Light' : '☾ Dark';
    applyChartTheme(theme);
  }

  function getEtDatasetIndex(): number {
    return chart.data.datasets.findIndex((d) => d.label === ET_DATASET_LABEL);
  }

  function setEnableEt(enabled: boolean): void {
    enableEt = enabled;
    etCard.classList.toggle('hidden', !enabled);
    etCard.classList.toggle('flex', enabled);
    const etIdx = getEtDatasetIndex();
    if (etIdx !== -1) {
      chart.data.datasets[etIdx].hidden = !enabled;
      chart.setDatasetVisibility(etIdx, enabled);
      if (!enabled) {
        chart.data.datasets[etIdx].data = [];
      }
    }
    chart.update('none');
  }

  function setTargetDtrPct(pct: number): void {
    targetDtrPct = pct;
    dtrTitle.textContent = `TARGET DTR ${pct}%`;
  }

  function setModulatorPresets(presets: ModulatorPresets): void {
    modulatorPresets = {
      gas: [...presets.gas],
      airflow: [...presets.airflow],
      drum: [...presets.drum],
    };
    if (activeModPopoverChannel) {
      const ch = activeModPopoverChannel;
      closeModPopover();
      openModPopover(ch);
    }
  }

  function setReferenceBatch(ref: BatchRecord | null): void {
    activeRef = ref;
    if (!ref) {
      refLabel = '';
      refChargeTempC = null;
      refTpTimeSec = null;
      refDropTimeSec = null;
      refPlottedPoints = [];
      refMarkerEvents = [];
      scopeState.referenceEvents = [];
      chart.data.datasets[4].data = [];
      chart.data.datasets[5].data = [];
      chart.data.datasets[4].hidden = true;
      chart.data.datasets[5].hidden = true;
      refIdlePill.classList.add('hidden');
      refIdlePill.classList.remove('flex');
      deltaRefBadge.classList.add('hidden');
      chart.update('none');
      return;
    }

    refLabel = ref.meta.beanName.trim() || ref.meta.batchCode;
    const chgEv = ref.summary.events.find((e) => e.type === 'CHARGE');
    const tpEv = ref.summary.events.find((e) => e.type === 'TP');
    const dropEv = ref.summary.events.find((e) => e.type === 'DROP');
    refChargeTempC = chgEv ? chgEv.bt : null;
    refTpTimeSec = tpEv ? tpEv.timeSec : null;
    refDropTimeSec = dropEv ? dropEv.timeSec : null;
    refMarkerEvents = ref.summary.events.filter(
      (e) => e.type === 'DRY_END' || e.type === 'FC_START' || e.type === 'DROP',
    );
    scopeState.referenceEvents = refMarkerEvents;

    // Truncate reference plot strictly at refDropTimeSec (hide cooling tail)
    refPlottedPoints =
      refDropTimeSec !== null
        ? ref.points.filter((p) => p.timeSec <= (refDropTimeSec as number))
        : [...ref.points];

    const refBtData: Array<{ x: number; y: number | null }> = [];
    const refRorData: Array<{ x: number; y: number | null }> = [];
    let prevPt: RoastPoint | null = null;
    for (const pt of refPlottedPoints) {
      const isGap =
        Boolean(pt.gapBefore) || (prevPt !== null && pt.timeSec - prevPt.timeSec > 3.5);
      if (isGap && prevPt !== null) {
        const gapX = (prevPt.timeSec + 0.05) / 60;
        refBtData.push({ x: gapX, y: null });
        refRorData.push({ x: gapX, y: null });
      }
      const min = pt.timeSec / 60;
      refBtData.push({ x: min, y: pt.bt });
      if (pt.ror !== null && pt.ror >= 0) {
        refRorData.push({ x: min, y: pt.ror });
      }
      prevPt = pt;
    }

    chart.data.datasets[4].data = refBtData;
    chart.data.datasets[5].data = refRorData;
    chart.data.datasets[4].hidden = false;
    chart.data.datasets[5].hidden = false;
    refIdleText.textContent =
      refChargeTempC !== null
        ? `Ref: ${refLabel} · CHG ${refChargeTempC.toFixed(1)}°C`
        : `Ref: ${refLabel}`;
    chart.update('none');
  }

  function setSourceStatus(params: {
    mode: SourceMode;
    connectionState: ConnectionState;
    mockSpeed: MockSpeed;
    roastState: RoastSnapshot['state'];
    autoChargeEnabled: boolean;
    errorMessage: string | null;
  }): void {
    const {
      mode,
      connectionState,
      mockSpeed,
      roastState,
      autoChargeEnabled,
      errorMessage,
    } = params;

    sourceBtn.disabled = roastState === 'ROASTING' || roastState === 'COOLING';

    const isLiveDisconnected =
      mode === 'LIVE' &&
      (connectionState === 'RECONNECTING' ||
        errorMessage !== null ||
        (connectionState === 'DISCONNECTED' &&
          (roastState === 'ROASTING' || roastState === 'COOLING')));

    if (isLiveDisconnected) {
      sourceBtn.textContent = '• TERPUTUS';
      sourceBtn.className =
        'font-mono-tech cursor-pointer rounded-md border border-red-500/70 bg-red-950/75 px-2.5 py-1 text-xs font-bold tracking-wide text-red-200 disabled:cursor-not-allowed disabled:opacity-85';
      errorText.textContent =
        errorMessage ??
        'Koneksi USB terputus — mencoba sambung ulang otomatis...';
      errorBanner.classList.remove('hidden');
      errorBanner.classList.add('flex');
    } else if (errorMessage) {
      sourceBtn.textContent = '⚠ ERROR';
      sourceBtn.className =
        'font-mono-tech cursor-pointer rounded-md border border-red-500/70 bg-red-950/70 px-2.5 py-1 text-xs font-bold tracking-wide text-red-200 disabled:cursor-not-allowed disabled:opacity-80';
      errorText.textContent = errorMessage;
      errorBanner.classList.remove('hidden');
      errorBanner.classList.add('flex');
    } else {
      errorBanner.classList.add('hidden');
      errorBanner.classList.remove('flex');
      if (mode === 'MOCK') {
        sourceBtn.textContent = `● MOCK`;
        sourceBtn.className =
          'font-mono-tech cursor-pointer rounded-md border border-amber-500/60 bg-amber-950/60 px-2.5 py-1 text-xs font-bold tracking-wide text-amber-300 disabled:cursor-not-allowed disabled:opacity-75';
      } else if (connectionState === 'POLLING' || connectionState === 'CONNECTED') {
        sourceBtn.textContent = '● LIVE';
        sourceBtn.className =
          'font-mono-tech cursor-pointer rounded-md border border-emerald-500/60 bg-emerald-950/60 px-2.5 py-1 text-xs font-bold tracking-wide text-emerald-300 disabled:cursor-not-allowed disabled:opacity-75';
      } else {
        sourceBtn.textContent = '● IDLE';
        sourceBtn.className =
          'font-mono-tech cursor-pointer rounded-md border border-zinc-600 bg-zinc-900 px-2.5 py-1 text-xs font-bold tracking-wide text-zinc-300 disabled:cursor-not-allowed disabled:opacity-75';
      }
    }

    // Show speed pills only in MOCK mode
    if (mode === 'MOCK') {
      speedGroup.classList.remove('hidden');
      speedGroup.classList.add('flex');
      speedButtons.forEach((btn, spd) => {
        btn.className =
          spd === mockSpeed
            ? 'font-mono-tech cursor-pointer rounded border border-amber-500 bg-amber-500 px-2 py-0.5 text-[11px] font-bold text-zinc-950'
            : 'font-mono-tech theme-elevated cursor-pointer rounded border px-2 py-0.5 text-[11px] font-semibold opacity-80 hover:opacity-100';
      });
    } else {
      speedGroup.classList.add('hidden');
      speedGroup.classList.remove('flex');
    }

    // Show "Tuang Biji" pill ONLY in MOCK + IDLE + autoChargeEnabled
    const showPourBtn =
      mode === 'MOCK' && roastState === 'IDLE' && autoChargeEnabled;
    pourBeansBtn.classList.toggle('hidden', !showPourBtn);

    // Quick 1-tap "Sambung Ulang" button in header when LIVE connection drops
    reconnectHeaderBtn.classList.toggle('hidden', !isLiveDisconnected);

    // Quick shortcut button to connect USB when LIVE & disconnected initially
    const showUsbShortcut =
      mode === 'LIVE' && connectionState === 'DISCONNECTED' && !isLiveDisconnected;
    connectUsbShortcutBtn.classList.toggle('hidden', !showUsbShortcut);
  }

  function setSnapshot(snapshot: RoastSnapshot): void {
    latestNotes = snapshot.notes;
    currentRoastState = snapshot.state;
    latestModCount = snapshot.modulators.length;
    if (noteDialog.open) {
      refreshNoteHistory();
    }

    const isRoastingNow = snapshot.state === 'ROASTING';
    modPillBar.classList.toggle('hidden', !isRoastingNow);
    modPillBar.classList.toggle('flex', isRoastingNow);
    if (!isRoastingNow && activeModPopoverChannel !== null) {
      closeModPopover();
    }
    modUndoBtn.disabled = latestModCount === 0;
    (['gas', 'airflow', 'drum'] as ModulatorChannel[]).forEach((ch) => {
      const btn = modPillBtns.get(ch);
      if (!btn) return;
      const val = snapshot.currentModulators[ch];
      const txt =
        val === null ? '--' : Number.isInteger(val) ? String(val) : val.toFixed(1);
      btn.textContent = `${modPillMeta[ch].short} ${txt}`;
    });

    timerEl.textContent = formatClock(snapshot.elapsedSec);

    btReadout.numEl.textContent =
      snapshot.bt !== null ? snapshot.bt.toFixed(1) : '---.-';
    etReadout.numEl.textContent =
      snapshot.et !== null ? snapshot.et.toFixed(1) : '---.-';
    rorReadout.numEl.textContent =
      snapshot.ror !== null ? snapshot.ror.toFixed(1) : '--.-';

    // Header phase metrics
    const { dryPct, midPct, devPct } = snapshot.phases;
    dryMetric.val.textContent = dryPct !== null ? `${dryPct.toFixed(1)}%` : '--%';
    midMetric.val.textContent = midPct !== null ? `${midPct.toFixed(1)}%` : '--%';
    devMetric.val.textContent = devPct !== null ? `${devPct.toFixed(1)}%` : '--%';

    // Header IDLE reference pill
    const showRefIdle = activeRef !== null && snapshot.state === 'IDLE';
    refIdlePill.classList.toggle('hidden', !showRefIdle);
    refIdlePill.classList.toggle('flex', showRefIdle);

    // Header ROASTING ΔRef badge
    if (activeRef !== null && snapshot.state === 'ROASTING') {
      const hasTp = snapshot.events.some((e) => e.type === 'TP');
      const dev = computeReferenceDeviation({
        elapsedSec: snapshot.elapsedSec,
        liveBt: snapshot.bt,
        hasTp,
        refPoints: refPlottedPoints,
        refTpTimeSec,
        refDropTimeSec,
      });

      if (dev.deltaBtC === null) {
        deltaRefBadge.textContent = 'ΔRef --';
        deltaRefBadge.className =
          'font-mono-tech whitespace-nowrap rounded border border-zinc-600/70 bg-zinc-800/60 px-2 py-0.5 text-xs font-bold text-zinc-300';
      } else {
        const sign = dev.deltaBtC > 0 ? '+' : '';
        const btText = `${sign}${dev.deltaBtC.toFixed(1)}°C`;
        const timePart =
          hasTp && dev.deltaTimeSec !== null
            ? ` · ${dev.deltaTimeSec > 0 ? '+' : ''}${dev.deltaTimeSec}d`
            : '';
        deltaRefBadge.textContent = `ΔRef ${btText}${timePart}`;

        const absBt = Math.abs(dev.deltaBtC);
        if (absBt <= 1.5) {
          deltaRefBadge.className =
            'font-mono-tech whitespace-nowrap rounded border border-emerald-500/50 bg-emerald-500/15 px-2 py-0.5 text-xs font-bold text-emerald-300';
        } else if (absBt <= 3.0) {
          deltaRefBadge.className =
            'font-mono-tech whitespace-nowrap rounded border border-amber-500/60 bg-amber-500/15 px-2 py-0.5 text-xs font-bold text-amber-300';
        } else if (dev.deltaBtC > 3.0) {
          deltaRefBadge.className =
            'font-mono-tech whitespace-nowrap rounded border border-orange-500/60 bg-orange-500/20 px-2 py-0.5 text-xs font-bold text-orange-300';
        } else {
          deltaRefBadge.className =
            'font-mono-tech whitespace-nowrap rounded border border-sky-500/60 bg-sky-500/20 px-2 py-0.5 text-xs font-bold text-sky-300';
        }
      }
      deltaRefBadge.classList.remove('hidden');
    } else {
      deltaRefBadge.classList.add('hidden');
    }

    // Hide all dynamic estimate/target/BBP cards before updating active one (ensures clean PREHEAT/IDLE state)
    bbpCard.classList.add('hidden');
    bbpCard.classList.remove('flex');
    estDeCard.classList.add('hidden');
    estDeCard.classList.remove('flex');
    estFcCard.classList.add('hidden');
    estFcCard.classList.remove('flex');
    dtrCard.classList.add('hidden');
    dtrCard.classList.remove('flex');

    // Show BBP card whenever BBP is active and NOT currently ROASTING
    if (snapshot.activeBbp && snapshot.state !== 'ROASTING') {
      const bbp = snapshot.activeBbp;
      bbpCard.classList.remove('hidden');
      bbpCard.classList.add('flex');
      bbpClockEl.textContent = `BBP ${formatClock(bbp.durationSec)}`;
      const minText = bbp.minTempC !== null ? `${bbp.minTempC.toFixed(1)}°C` : '--';
      const recText =
        bbp.recoverySec !== null ? formatClock(bbp.recoverySec) : '--';
      bbpSubEl.textContent = `Min ${minText} · Pulih ${recText}`;
    }

    // >DE / >FC / Target Drop countdown & right-panel dynamic card
    if (snapshot.dtrTarget) {
      etaLabel.textContent = 'DROP';
      etaValue.textContent = formatCountdown(snapshot.dtrTarget.remainingSec);
      etaValue.className =
        snapshot.dtrTarget.remainingSec <= 15
          ? 'text-xs font-bold text-red-400'
          : 'text-xs font-bold text-emerald-400';

      dtrCard.classList.remove('hidden');
      dtrCard.classList.add('flex');
      dtrTitle.textContent = `DTR ${snapshot.dtrTarget.targetDtrPct}% (${(devPct ?? 0).toFixed(1)}%)`;
      dtrCountdownEl.textContent = formatCountdown(snapshot.dtrTarget.remainingSec);
      dtrCountdownEl.className =
        snapshot.dtrTarget.remainingSec <= 0
          ? 'font-mono-tech text-3xl font-bold text-red-400'
          : snapshot.dtrTarget.remainingSec <= 30
            ? 'font-mono-tech text-3xl font-bold text-amber-300'
            : 'font-mono-tech text-3xl font-bold text-emerald-300';
      dtrSubEl.textContent = `Target ${formatClock(snapshot.dtrTarget.targetDropTimeSec)} · Proj ${snapshot.dtrTarget.projectedDropBt.toFixed(1)} °C`;

      if (snapshot.anomaly) {
        anomalyPill.classList.remove('hidden');
        anomalyPill.textContent = snapshot.anomaly;
        anomalyPill.className =
          snapshot.anomaly === 'CRASH'
            ? 'font-mono-tech rounded bg-red-600 px-2 py-0.5 text-[10px] font-bold text-white'
            : 'font-mono-tech rounded bg-amber-500 px-2 py-0.5 text-[10px] font-bold text-zinc-950';
        anomalyReasonEl.classList.remove('hidden');
        anomalyReasonEl.textContent = snapshot.anomalyReason ?? '';
      } else {
        anomalyPill.classList.add('hidden');
        anomalyReasonEl.classList.add('hidden');
      }
    } else if (snapshot.fcPrediction && snapshot.state === 'ROASTING') {
      const pred = snapshot.fcPrediction;
      etaLabel.textContent = '>FC';
      etaValue.textContent = `${formatClock(pred.predictedFcSec)} (-${formatClock(pred.etaFcSec)})`;
      etaValue.className = 'text-xs font-bold text-amber-400';

      estFcCard.classList.remove('hidden');
      estFcCard.classList.add('flex');
      estFcClockEl.textContent = formatClock(pred.predictedFcSec);
      estFcSubEl.textContent = `Sisa -${formatClock(pred.etaFcSec)} · Target ${pred.targetFcTempC} °C`;
    } else if (
      snapshot.state === 'ROASTING' &&
      snapshot.dePredictionSource !== null
    ) {
      etaLabel.textContent = '>DE';
      etaValue.className = 'text-xs font-bold text-sky-400';

      estDeCard.classList.remove('hidden');
      estDeCard.classList.add('flex');

      if (
        snapshot.dePredictionSource === 'ror' &&
        snapshot.predictedDeSec !== null &&
        snapshot.etaDeSec !== null
      ) {
        etaValue.textContent = `${formatClock(snapshot.predictedDeSec)} (-${formatClock(snapshot.etaDeSec)})`;
        estDeClockEl.textContent = formatClock(snapshot.predictedDeSec);
        estDeSubEl.textContent = `Sisa -${formatClock(snapshot.etaDeSec)} · Target ${snapshot.targetDeTempC} °C`;
      } else if (
        snapshot.dePredictionSource === 'baseline' &&
        snapshot.predictedDeSec !== null
      ) {
        etaValue.textContent = `~${formatClock(snapshot.predictedDeSec)}`;
        estDeClockEl.textContent = `~${formatClock(snapshot.predictedDeSec)}`;
        estDeSubEl.textContent = `Basis riwayat · Target ${snapshot.targetDeTempC} °C`;
      } else {
        etaValue.textContent = '--:--';
        estDeClockEl.textContent = '--:--';
        estDeSubEl.textContent = `Menunggu TP · Target ${snapshot.targetDeTempC} °C`;
      }
    } else {
      etaLabel.textContent = '>DE';
      etaValue.textContent = '--:--';
      etaValue.className = 'text-xs font-bold text-sky-400';
    }

    // COOLING countdown pill in header
    if (snapshot.state === 'COOLING') {
      coolingPill.classList.remove('hidden');
      coolingPill.textContent = `COOLING ${snapshot.coolingRemainingSec ?? 0}s`;
    } else {
      coolingPill.classList.add('hidden');
    }

    // Show "Lihat Laporan" button when session finished
    viewReportBtn.classList.toggle('hidden', snapshot.state !== 'FINISHED');

    // Footer buttons state
    undoBtn.disabled = !snapshot.canUndo;
    stopBtn.disabled = snapshot.state === 'IDLE';

    switch (snapshot.nextAction) {
      case 'CHARGE':
        primaryBtn.textContent = 'CHARGE';
        primaryBtn.className =
          'col-span-9 min-h-[60px] cursor-pointer rounded-lg bg-sky-500 px-4 text-lg font-extrabold tracking-wide text-zinc-950 transition hover:bg-sky-400 active:scale-[0.99] sm:col-span-6';
        break;
      case 'DRY_END':
        primaryBtn.textContent = 'DRY END';
        primaryBtn.className =
          'col-span-9 min-h-[60px] cursor-pointer rounded-lg bg-amber-500 px-4 text-lg font-extrabold tracking-wide text-zinc-950 transition hover:bg-amber-400 active:scale-[0.99] sm:col-span-6';
        break;
      case 'FC_START':
        if (snapshot.fcReminderActive) {
          primaryBtn.textContent = 'FC START — Sudah FC?';
          primaryBtn.className =
            'fc-reminder-pulse col-span-9 min-h-[60px] cursor-pointer rounded-lg bg-rose-500 px-4 text-lg font-extrabold tracking-wide text-white transition hover:bg-rose-400 active:scale-[0.99] sm:col-span-6';
        } else {
          primaryBtn.textContent = 'FC START';
          primaryBtn.className =
            'col-span-9 min-h-[60px] cursor-pointer rounded-lg bg-rose-500 px-4 text-lg font-extrabold tracking-wide text-white transition hover:bg-rose-400 active:scale-[0.99] sm:col-span-6';
        }
        break;
      case 'DROP':
        primaryBtn.textContent = 'DROP';
        primaryBtn.className =
          'col-span-9 min-h-[60px] cursor-pointer rounded-lg bg-emerald-500 px-4 text-lg font-extrabold tracking-wide text-zinc-950 transition hover:bg-emerald-400 active:scale-[0.99] sm:col-span-6';
        break;
      case 'COOL_END':
        primaryBtn.textContent = 'COOL END';
        primaryBtn.className =
          'col-span-9 min-h-[60px] cursor-pointer rounded-lg bg-cyan-500 px-4 text-lg font-extrabold tracking-wide text-zinc-950 transition hover:bg-cyan-400 active:scale-[0.99] sm:col-span-6';
        break;
      case 'NEW_ROAST':
        primaryBtn.textContent = 'NEW ROAST';
        primaryBtn.className =
          'col-span-9 min-h-[60px] cursor-pointer rounded-lg bg-cyan-500 px-4 text-lg font-extrabold tracking-wide text-zinc-950 transition hover:bg-cyan-400 active:scale-[0.99] sm:col-span-6';
        break;
    }

    // Update Chart.js datasets efficiently (no animation)
    // Null gaps are injected strictly at the Chart.js layer so stored RoastPoint records stay clean.
    const dropEv = snapshot.events.find((e) => e.type === 'DROP');
    const btData: Array<{ x: number; y: number | null }> = [];
    const rorData: Array<{ x: number; y: number | null }> = [];
    const etData: Array<{ x: number; y: number | null }> = [];
    let maxTemp = 240;

    let prevPt: (typeof snapshot.points)[number] | null = null;
    for (const pt of snapshot.points) {
      const withinRorRange = !dropEv || pt.timeSec <= dropEv.timeSec;
      const isGap =
        Boolean(pt.gapBefore) || (prevPt !== null && pt.timeSec - prevPt.timeSec > 3.5);
      if (isGap && prevPt !== null) {
        const gapX = (prevPt.timeSec + 0.05) / 60;
        btData.push({ x: gapX, y: null });
        if (withinRorRange) {
          rorData.push({ x: gapX, y: null });
        }
        if (enableEt) {
          etData.push({ x: gapX, y: null });
        }
      }
      const min = pt.timeSec / 60;
      btData.push({ x: min, y: pt.bt });
      if (pt.bt > maxTemp) maxTemp = pt.bt;
      if (withinRorRange && pt.ror !== null && pt.ror >= 0) {
        rorData.push({ x: min, y: pt.ror });
      }
      if (enableEt && pt.et !== null) {
        etData.push({ x: min, y: pt.et });
        if (pt.et > maxTemp) maxTemp = pt.et;
      }
      prevPt = pt;
    }

    // Dashed projection line: DTR -> FC -> DE ('ror' only; never for 'baseline'/'waiting')
    let projPts: Array<{ timeSec: number; bt: number }> = [];
    let projectionEndLabel: ScopeProjectionLabel | null = null;

    if (snapshot.dtrTarget && snapshot.dtrTarget.points.length >= 2) {
      projPts = snapshot.dtrTarget.points;
    } else if (
      snapshot.state === 'ROASTING' &&
      snapshot.fcPrediction &&
      snapshot.fcPrediction.points.length >= 2
    ) {
      projPts = snapshot.fcPrediction.points;
      const lastPt = projPts[projPts.length - 1];
      projectionEndLabel = {
        timeSec: lastPt.timeSec,
        bt: lastPt.bt,
        text: `~${formatClock(snapshot.fcPrediction.predictedFcSec)}`,
      };
    } else if (
      snapshot.state === 'ROASTING' &&
      snapshot.dePredictionSource === 'ror' &&
      snapshot.predictedDeSec !== null &&
      snapshot.dePredictionPoints.length >= 2
    ) {
      projPts = snapshot.dePredictionPoints;
      const lastPt = projPts[projPts.length - 1];
      projectionEndLabel = {
        timeSec: lastPt.timeSec,
        bt: lastPt.bt,
        text: `~${formatClock(snapshot.predictedDeSec)}`,
      };
    }

    const projData = projPts.map((p) => {
      if (p.bt > maxTemp) maxTemp = p.bt;
      return { x: p.timeSec / 60, y: p.bt };
    });

    const yMax = maxTemp > 250 ? 300 : 280;
    const refMaxSec =
      refPlottedPoints.length > 0
        ? refPlottedPoints[refPlottedPoints.length - 1].timeSec
        : 0;
    const xMax = Math.max(
      12,
      Math.ceil(snapshot.elapsedSec / 60 + 1),
      projPts.length > 0
        ? Math.ceil(projPts[projPts.length - 1].timeSec / 60 + 0.5)
        : 0,
      refMaxSec > 0 ? Math.ceil(refMaxSec / 60 + 0.5) : 0,
    );

    if (chart.options.scales?.y) {
      chart.options.scales.y.max = yMax;
    }
    if (chart.options.scales?.x) {
      chart.options.scales.x.suggestedMax = xMax;
    }

    chart.data.datasets[0].data = btData;
    chart.data.datasets[1].data = rorData;
    chart.data.datasets[2].data = etData;
    chart.data.datasets[3].data = projData;

    const modEndTimeSec = dropEv ? dropEv.timeSec : snapshot.elapsedSec;
    const modSource = dropEv
      ? snapshot.modulators.filter((m) => m.timeSec <= dropEv.timeSec)
      : snapshot.modulators;

    chart.data.datasets[6].data = buildModulatorStepSeries(
      modSource,
      'gas',
      modEndTimeSec,
    ).map((p) => ({ x: p.x / 60, y: p.y }));
    chart.data.datasets[7].data = buildModulatorStepSeries(
      modSource,
      'airflow',
      modEndTimeSec,
    ).map((p) => ({ x: p.x / 60, y: p.y }));
    chart.data.datasets[8].data = buildModulatorStepSeries(
      modSource,
      'drum',
      modEndTimeSec,
    ).map((p) => ({ x: p.x / 60, y: p.y }));

    scopeState.events = snapshot.events;
    scopeState.phases = snapshot.phases;
    scopeState.elapsedSec = snapshot.elapsedSec;
    scopeState.isLiveRoasting = snapshot.state === 'ROASTING';
    scopeState.currentPoint =
      snapshot.bt !== null ? { timeSec: snapshot.elapsedSec, bt: snapshot.bt } : null;
    scopeState.projectionEndLabel = projectionEndLabel;
    scopeState.modulators = modSource;

    chart.update('none');
  }

  // Tooltip auto-dismiss after ~2s or tapping outside canvas
  let tooltipHideTimer: ReturnType<typeof setTimeout> | null = null;
  function clearChartTooltip(): void {
    if (tooltipHideTimer) {
      clearTimeout(tooltipHideTimer);
      tooltipHideTimer = null;
    }
    chart.setActiveElements([]);
    chart.tooltip?.setActiveElements([], { x: 0, y: 0 });
    chart.update('none');
  }
  canvas.addEventListener('pointerdown', () => {
    if (tooltipHideTimer) clearTimeout(tooltipHideTimer);
    tooltipHideTimer = setTimeout(clearChartTooltip, 2000);
  });
  document.addEventListener('pointerdown', (e) => {
    if (e.target !== canvas && chart.getActiveElements().length > 0) {
      clearChartTooltip();
    }
    const targetNode = e.target as Node | null;
    if (
      activeModPopoverChannel !== null &&
      targetNode &&
      !modPopover.contains(targetNode) &&
      !modPillBar.contains(targetNode)
    ) {
      closeModPopover();
    }
  });

  // Apply initial theme & ET visibility
  setTheme(currentTheme);
  setEnableEt(enableEt);

  return {
    setTheme,
    setSourceStatus,
    setEnableEt,
    setTargetDtrPct,
    setModulatorPresets,
    setReferenceBatch,
    setSnapshot,
    showToast,
    resizeChart() {
      chart.resize();
      chart.update('none');
    },
  };
}
