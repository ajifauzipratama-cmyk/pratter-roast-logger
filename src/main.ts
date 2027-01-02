import './style.css';
import { getPlatform } from './platform/index.ts';
import type { ExportFileStatus, SerialDeviceInfo } from './platform/types.ts';
import { AudioAlertManager } from './core/audioAlert.ts';
import {
  MAX_ALOG_FILE_BYTES,
  importAlogText,
} from './core/alogImporter.ts';
import {
  createDefaultBatchMetadata,
  generateNextBatchCode,
} from './core/batchMath.ts';
import type {
  ActiveSessionDraft,
  BatchRecord,
  PersistedActiveBbp,
} from './core/batchTypes.ts';
import {
  buildAllBatchesJson,
  buildBatchCsv,
  buildBatchFilename,
  buildBatchJson,
  exportFile,
  formatMmSs,
  renderBatchChartPngBase64,
} from './core/exporter.ts';
import {
  parseBackupJson,
  type ParsedBackupResult,
} from './core/exportFormatters.ts';
import {
  MODBUS_PRESETS,
  getPresetConfig,
  loadConfig,
  saveConfig,
  type ModbusConfig,
  type PresetId,
} from './core/profiles.ts';
import {
  RoastEngine,
  type ModulatorChannel,
  type RoastEngineOptions,
} from './core/roastEngine.ts';
import {
  clearDraft,
  deleteBatch,
  getAllBatches,
  getBatch,
  getStorageError,
  isUsingMemoryFallback,
  listBatchSummaries,
  loadDraft,
  saveBatch,
  saveDraft,
} from './core/storage.ts';
import { MockSerialClient, type MockSpeed } from './hardware/mockSerial.ts';
import {
  ModbusSerialClient,
  type ConnectionState,
  type TemperatureReading,
} from './hardware/serial.ts';
import { createCompareModal } from './ui/compareModal.ts';
import { createDiagnosticView } from './ui/diagnosticView.ts';
import { createHistoryView } from './ui/historyView.ts';
import {
  createLoggerView,
  type SourceMode,
  type ThemeMode,
} from './ui/loggerView.ts';
import { createReportModal } from './ui/reportModal.ts';
import { createSettingsModal } from './ui/settingsModal.ts';

const APP_VERSION = 'v0.6.0';
const THEME_STORAGE_KEY = 'pratter-roast-logger.theme.v1';
const ACTIVE_REF_STORAGE_KEY = 'roast_studio_active_ref_id';
const ACTIVE_BBP_STORAGE_KEY = 'roast_studio_active_bbp.v1';
const DRAFT_SAVE_INTERVAL_MS = 5000;
const BBP_MAX_DURATION_MS = 2700 * 1000;

const platform = getPlatform();
const isSerialNative = platform.serial.isSupported;

function extractEngineOptions(cfg: ModbusConfig): RoastEngineOptions {
  return {
    targetDtrPct: cfg.targetDtrPct,
    rorWindowSec: cfg.rorWindowSec,
    enableEt: cfg.enableEt,
    autoChargeEnabled: cfg.autoChargeEnabled,
    autoChargeMinPreheatC: cfg.autoChargeMinPreheatC,
    autoChargeDropC: cfg.autoChargeDropC,
    autoChargeWindowSec: cfg.autoChargeWindowSec,
    autoDryEndEnabled: cfg.autoDryEndEnabled,
    autoDryEndTempC: cfg.autoDryEndTempC,
    autoFcReminderEnabled: cfg.autoFcReminderEnabled,
    autoFcReminderTempC: cfg.autoFcReminderTempC,
    autoFcEnabled: cfg.autoFcEnabled,
    autoFcTempC: cfg.autoFcTempC,
    autoDropEnabled: cfg.autoDropEnabled,
    autoDropRequireFc: cfg.autoDropRequireFc,
    autoDropMinSec: cfg.autoDropMinSec,
    autoDropDropC: cfg.autoDropDropC,
    autoDropWindowSec: cfg.autoDropWindowSec,
    autoDropPeakLookbackSec: cfg.autoDropPeakLookbackSec,
    autoEndDelaySec: cfg.autoEndDelaySec,
  };
}

function loadTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    return saved === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function saveTheme(theme: ThemeMode): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors safely.
  }
}

function getErrorInfo(err: unknown): { code?: string; message: string } {
  if (err && typeof err === 'object') {
    const rec = err as { code?: unknown; message?: unknown };
    return {
      code: typeof rec.code === 'string' ? rec.code : undefined,
      message:
        typeof rec.message === 'string' ? rec.message : JSON.stringify(err),
    };
  }
  return { message: String(err) };
}

function getPresetLabel(presetId: PresetId): string {
  return MODBUS_PRESETS.find((p) => p.id === presetId)?.label ?? presetId;
}

const appRoot = document.querySelector<HTMLDivElement>('#app');
if (!appRoot) {
  throw new Error('Root element #app tidak ditemukan.');
}

// Persistent containers: toggling Logger / HEX / Riwayat only flips CSS `hidden`
// so Chart.js state, polling, and diagnostic logs stay intact.
const loggerContainer = document.createElement('div');
const diagContainer = document.createElement('div');
const historyContainer = document.createElement('div');
diagContainer.className = 'hidden';
historyContainer.className = 'hidden';
appRoot.replaceChildren(loggerContainer, diagContainer, historyContainer);

let currentConfig: ModbusConfig = loadConfig();
let currentTheme: ThemeMode = loadTheme();
let sourceMode: SourceMode = isSerialNative ? 'LIVE' : 'MOCK';
let liveState: ConnectionState = 'DISCONNECTED';
let mockState: ConnectionState = 'DISCONNECTED';
let lastLiveError: string | null = null;
let detectedDevices: SerialDeviceInfo[] = [];
let lastHandledAutoEventId = 0;

let keepAwakeActive = false;
let keepAwakeAuto = false;

let activeScreen: 'logger' | 'diag' | 'history' = 'logger';
let currentFinishedBatchId: string | null = null;
let finalizingBatch = false;
let draftWriteInFlight = false;
let lastDraftSaveMs = 0;
let lastLiveReadingWallMs = 0;
let memoryFallbackWarned = false;
let activeReferenceBatch: BatchRecord | null = null;
let lastPersistedBbpSig = '';

const audioAlert = new AudioAlertManager(currentConfig.audioAlertEnabled);
const roastEngine = new RoastEngine(extractEngineOptions(currentConfig));

function getReferenceLabel(batch: BatchRecord): string {
  return batch.meta.beanName.trim() || batch.meta.batchCode;
}

function saveActiveRefId(id: string | null): void {
  try {
    if (id) {
      window.localStorage.setItem(ACTIVE_REF_STORAGE_KEY, id);
    } else {
      window.localStorage.removeItem(ACTIVE_REF_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors safely.
  }
}

function loadActiveRefId(): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_REF_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

function applyActiveReference(batch: BatchRecord | null): void {
  activeReferenceBatch = batch;
  saveActiveRefId(batch?.id ?? null);
  if (batch) {
    const chgEv = batch.summary.events.find((e) => e.type === 'CHARGE');
    roastEngine.setActiveReferenceMeta({
      referenceBatchId: batch.id,
      referenceBatchLabel: getReferenceLabel(batch),
      referenceChargeTempC: chgEv ? chgEv.bt : null,
    });
  } else {
    roastEngine.setActiveReferenceMeta(null);
  }
  loggerView.setReferenceBatch(batch);
  historyView.setActiveReferenceId(batch?.id ?? null);
  reportModal.setActiveReferenceId(batch?.id ?? null);
  loggerView.setSnapshot(roastEngine.getSnapshot());
}

async function revalidateActiveReference(): Promise<void> {
  const savedId = loadActiveRefId();
  if (!savedId) {
    applyActiveReference(null);
    return;
  }
  try {
    const found = await getBatch(savedId);
    applyActiveReference(found ?? null);
  } catch {
    applyActiveReference(null);
  }
}

/**
 * Persists activeBbp to localStorage ONLY on state transitions (DROP/undo/CHARGE/clearBbp/mode switch)
 * or when `minTempC` sets a new lower minimum — never every second.
 */
function syncPersistedBbp(forceClear = false): void {
  const bbp = forceClear ? null : roastEngine.getActiveBbpState();
  const sig = bbp
    ? `${sourceMode}|${bbp.startMs}|${bbp.minTempC ?? 'n'}|${bbp.minTempAtSec ?? 'n'}`
    : '';
  if (sig === lastPersistedBbpSig) {
    return;
  }
  lastPersistedBbpSig = sig;
  try {
    if (!bbp) {
      window.localStorage.removeItem(ACTIVE_BBP_STORAGE_KEY);
      return;
    }
    const payload: PersistedActiveBbp = {
      mode: sourceMode,
      startMs: bbp.startMs,
      startTempC: bbp.startTempC,
      minTempC: bbp.minTempC,
      minTempAtSec: bbp.minTempAtSec,
    };
    window.localStorage.setItem(ACTIVE_BBP_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage errors safely.
  }
}

function restorePersistedBbpOnStartup(): void {
  try {
    const raw = window.localStorage.getItem(ACTIVE_BBP_STORAGE_KEY);
    if (!raw) {
      return;
    }
    const parsed = JSON.parse(raw) as Partial<PersistedActiveBbp>;
    const nowMs = Date.now();
    if (
      !parsed ||
      parsed.mode !== sourceMode ||
      typeof parsed.startMs !== 'number' ||
      !Number.isFinite(parsed.startMs) ||
      nowMs < parsed.startMs ||
      nowMs - parsed.startMs > BBP_MAX_DURATION_MS
    ) {
      window.localStorage.removeItem(ACTIVE_BBP_STORAGE_KEY);
      return;
    }
    const ok = roastEngine.restoreActiveBbp(
      {
        startMs: parsed.startMs,
        startTempC:
          typeof parsed.startTempC === 'number' ? parsed.startTempC : null,
        minTempC: typeof parsed.minTempC === 'number' ? parsed.minTempC : null,
        minTempAtSec:
          typeof parsed.minTempAtSec === 'number' ? parsed.minTempAtSec : null,
      },
      nowMs,
    );
    if (ok) {
      const restored = roastEngine.getActiveBbpState();
      lastPersistedBbpSig = restored
        ? `${sourceMode}|${restored.startMs}|${restored.minTempC ?? 'n'}|${restored.minTempAtSec ?? 'n'}`
        : '';
    } else {
      window.localStorage.removeItem(ACTIVE_BBP_STORAGE_KEY);
    }
  } catch {
    try {
      window.localStorage.removeItem(ACTIVE_BBP_STORAGE_KEY);
    } catch {
      // Ignore.
    }
  }
}

function notifyMemoryFallbackIfNeeded(): void {
  if (!memoryFallbackWarned && isUsingMemoryFallback()) {
    memoryFallbackWarned = true;
    const reason = getStorageError();
    loggerView.showToast(
      `IndexedDB tidak tersedia — memakai memori sementara${reason ? ` (${reason})` : ''}.`,
      'warn',
    );
  }
}

function resetBatchTracking(): void {
  currentFinishedBatchId = null;
  finalizingBatch = false;
}

function showExportToast(status: ExportFileStatus, filename: string): void {
  if (status === 'cancelled') {
    // Quiet cancel when user dismisses Android Share Sheet.
    return;
  }
  const msg =
    status === 'shared'
      ? `File siap dibagikan: ${filename}`
      : status === 'saved'
        ? `File berhasil disimpan: ${filename}`
        : `File diunduh: ${filename}`;
  loggerView.showToast(msg, 'info');
  if (activeScreen === 'history') {
    historyView.showMessage(msg, 'info');
  }
}

async function refreshBaselineDeFromHistory(): Promise<void> {
  try {
    const items = await listBatchSummaries();
    const deSecs: number[] = [];
    for (const item of items) {
      if (item.sourceMode !== 'LIVE') {
        continue;
      }
      const deEv = item.summary.events.find((e) => e.type === 'DRY_END');
      if (deEv && Number.isFinite(deEv.timeSec) && deEv.timeSec > 0) {
        deSecs.push(deEv.timeSec);
        if (deSecs.length >= 5) {
          break;
        }
      }
    }
    if (deSecs.length === 0) {
      roastEngine.setBaselineDeSec(null);
      return;
    }
    const avg = deSecs.reduce((acc, v) => acc + v, 0) / deSecs.length;
    roastEngine.setBaselineDeSec(avg);
  } catch (err) {
    const info = getErrorInfo(err);
    diagView.appendSystemLog(`Gagal menghitung baseline DE: ${info.message}`, 'ERR');
  }
}

async function refreshHistoryView(): Promise<void> {
  try {
    const items = await listBatchSummaries();
    historyView.setBatches(items);
    notifyMemoryFallbackIfNeeded();
  } catch (err) {
    const info = getErrorInfo(err);
    historyView.showMessage(`Gagal memuat riwayat: ${info.message}`, 'error');
  }
}

function showScreen(screen: 'logger' | 'diag' | 'history'): void {
  activeScreen = screen;
  loggerContainer.classList.toggle('hidden', screen !== 'logger');
  diagContainer.classList.toggle('hidden', screen !== 'diag');
  historyContainer.classList.toggle('hidden', screen !== 'history');

  if (screen === 'logger') {
    requestAnimationFrame(() => loggerView.resizeChart());
  } else if (screen === 'history') {
    void refreshHistoryView();
  }
}

async function persistDraft(force = false): Promise<void> {
  const st = roastEngine.getSnapshot().state;
  if (st !== 'ROASTING' && st !== 'COOLING') {
    return;
  }
  if (draftWriteInFlight) {
    return;
  }
  const nowMs = Date.now();
  if (!force && nowMs - lastDraftSaveMs < DRAFT_SAVE_INTERVAL_MS) {
    return;
  }

  draftWriteInFlight = true;
  lastDraftSaveMs = nowMs;
  try {
    const draft: ActiveSessionDraft = {
      key: 'active_session',
      savedAtIso: new Date(nowMs).toISOString(),
      sourceMode,
      snapshot: roastEngine.exportSnapshot(),
    };
    await saveDraft(draft);
    notifyMemoryFallbackIfNeeded();
  } catch (err) {
    const info = getErrorInfo(err);
    diagView.appendSystemLog(`Gagal simpan draft sesi: ${info.message}`, 'ERR');
  } finally {
    draftWriteInFlight = false;
  }
}

async function finalizeAndOpenReport(openModal = true): Promise<void> {
  if (currentFinishedBatchId || finalizingBatch) {
    return;
  }
  finalizingBatch = true;
  try {
    const existing = await listBatchSummaries();
    const now = new Date();
    const batchCode = generateNextBatchCode(
      now,
      existing.map((b) => b.meta.batchCode),
    );
    const iso = now.toISOString();
    const id = `batch_${now.getTime()}_${Math.random().toString(36).slice(2, 8)}`;
    const summary = roastEngine.getRoastSummary();
    const modulators = roastEngine.getModulators();
    const record: BatchRecord = {
      id,
      schemaVersion: 1,
      appVersion: APP_VERSION,
      createdAtIso: iso,
      updatedAtIso: iso,
      sourceMode,
      meta: createDefaultBatchMetadata(batchCode, getPresetLabel(currentConfig.presetId)),
      summary,
      points: roastEngine.getFullPoints(),
      ...(summary.referenceBatchId
        ? {
            referenceBatchId: summary.referenceBatchId,
            referenceBatchLabel: summary.referenceBatchLabel,
            referenceChargeTempC: summary.referenceChargeTempC ?? null,
          }
        : {}),
      ...(summary.bbp ? { bbp: { ...summary.bbp } } : {}),
      ...(modulators.length > 0 ? { modulators } : {}),
    };

    await saveBatch(record);
    // Clear recovery draft ONLY AFTER batch record is persisted successfully.
    await clearDraft();
    void refreshBaselineDeFromHistory();

    currentFinishedBatchId = record.id;
    notifyMemoryFallbackIfNeeded();
    diagView.appendSystemLog(`Batch ${batchCode} tersimpan ke penyimpanan lokal.`, 'SYS');
    loggerView.showToast(`Batch ${batchCode} tersimpan otomatis.`, 'info');

    if (activeScreen === 'history') {
      void refreshHistoryView();
    }
    if (openModal) {
      reportModal.open(record, {
        fromHistory: false,
        isActiveReference: activeReferenceBatch?.id === record.id,
      });
    }
  } catch (err) {
    const info = getErrorInfo(err);
    diagView.appendSystemLog(`Gagal menyimpan batch: ${info.message}`, 'ERR');
    loggerView.showToast(`Gagal menyimpan batch: ${info.message}`, 'error');
  } finally {
    finalizingBatch = false;
  }
}

async function applyKeepAwake(nextActive: boolean, fromAuto = false): Promise<void> {
  if (keepAwakeActive === nextActive) {
    if (!nextActive) {
      keepAwakeAuto = false;
    }
    return;
  }

  diagView.setKeepAwakeState(keepAwakeActive, true);
  try {
    if (nextActive) {
      await platform.keepAwake.keepAwake();
      keepAwakeActive = true;
      keepAwakeAuto = fromAuto;
      diagView.appendSystemLog(
        `KeepAwake aktif${fromAuto ? ' (otomatis selama roasting/cooling/polling)' : ''}.`,
        'SYS',
      );
    } else {
      await platform.keepAwake.allowSleep();
      keepAwakeActive = false;
      keepAwakeAuto = false;
      diagView.appendSystemLog('KeepAwake nonaktif (layar boleh tidur).', 'SYS');
    }
  } catch (err) {
    const info = getErrorInfo(err);
    diagView.appendSystemLog(
      `KeepAwake gagal: ${info.code ? `[${info.code}] ` : ''}${info.message}`,
      'ERR',
    );
  } finally {
    diagView.setKeepAwakeState(keepAwakeActive, false);
  }
}

function syncKeepAwakePolicy(): void {
  const snapshot = roastEngine.getSnapshot();
  const shouldKeepAwake =
    snapshot.state === 'ROASTING' ||
    snapshot.state === 'COOLING' ||
    liveState === 'POLLING';
  if (shouldKeepAwake && !keepAwakeActive) {
    void applyKeepAwake(true, true);
  } else if (!shouldKeepAwake && keepAwakeAuto) {
    void applyKeepAwake(false, true);
  }
}

function syncSourceStatus(): void {
  const snapshot = roastEngine.getSnapshot();
  const connState = sourceMode === 'LIVE' ? liveState : mockState;
  const errMsg = sourceMode === 'LIVE' ? lastLiveError : null;
  loggerView.setSourceStatus({
    mode: sourceMode,
    connectionState: connState,
    mockSpeed: mockSerial.getSpeed(),
    roastState: snapshot.state,
    autoChargeEnabled: currentConfig.autoChargeEnabled,
    errorMessage: errMsg,
  });
}

function handleReadingFromSource(
  origin: SourceMode,
  reading: TemperatureReading,
): void {
  if (origin === 'LIVE') {
    diagView.setReading(reading);
  }
  if (origin !== sourceMode || reading.bt === null) {
    return;
  }

  if (origin === 'LIVE') {
    lastLiveReadingWallMs = Date.now();
    if (lastLiveError !== null) {
      lastLiveError = null;
      audioAlert.resetUsbDisconnectAlert();
      syncSourceStatus();
    }
  }

  const timestampMs = reading.timestamp.getTime();
  const snapshot = roastEngine.pushReading({
    bt: reading.bt,
    et: reading.et,
    timestampMs,
  });
  syncPersistedBbp();
  loggerView.setSnapshot(snapshot);
  audioAlert.checkSnapshot(snapshot, timestampMs);

  let autoEventTriggered = false;
  // Deduplicate auto-event toasts by unique monotonic ID
  if (
    snapshot.lastAutoEvent &&
    snapshot.lastAutoEvent.id > lastHandledAutoEventId
  ) {
    autoEventTriggered = true;
    lastHandledAutoEventId = snapshot.lastAutoEvent.id;
    const ev = snapshot.lastAutoEvent;
    if (ev.type === 'CHARGE') {
      resetBatchTracking();
    }
    const btText = ev.bt !== null ? ` · ${ev.bt.toFixed(1)} °C` : '';
    const tone = ev.type === 'DROP' ? 'warn' : 'info';
    const message =
      ev.type === 'COOL_END' ? 'SESI SELESAI' : `${ev.label}${btText}`;
    loggerView.showToast(message, tone);
    diagView.appendSystemLog(message, 'SYS');
    syncKeepAwakePolicy();
    syncSourceStatus();
  }

  if (snapshot.state === 'FINISHED') {
    void finalizeAndOpenReport(true);
  } else if (snapshot.state === 'ROASTING' || snapshot.state === 'COOLING') {
    void persistDraft(autoEventTriggered);
  }
}

const serialClient = new ModbusSerialClient(currentConfig, {
  onStateChange(state, activeDeviceId) {
    liveState = state;
    diagView.setConnectionState(state, activeDeviceId);
    if (state === 'CONNECTED' || state === 'POLLING') {
      audioAlert.resetUsbDisconnectAlert();
      lastLiveError = null;
    } else if (state === 'DISCONNECTED') {
      diagView.setReading(null);
    }
    syncKeepAwakePolicy();
    syncSourceStatus();
  },
  onReading(reading) {
    handleReadingFromSource('LIVE', reading);
  },
  onCounters(counters) {
    diagView.setCounters(counters);
  },
  onLog(entry) {
    diagView.appendLog(entry);
  },
  onError(message) {
    lastLiveError = message;
    syncSourceStatus();
    if (message) {
      loggerView.showToast(message, 'error');
    }
  },
  onConnectionLost() {
    audioAlert.notifyUsbDisconnected();
    loggerView.showToast(
      'Koneksi USB terputus — mencoba sambung ulang otomatis...',
      'warn',
    );
  },
});

const mockSerial = new MockSerialClient(currentConfig, {
  onStateChange(state) {
    mockState = state;
    syncSourceStatus();
  },
  onReading(reading) {
    handleReadingFromSource('MOCK', reading);
  },
  onLog(entry) {
    if (sourceMode === 'MOCK') {
      diagView.appendLog(entry);
    }
  },
});

async function applyConfigUpdate(nextConfig: ModbusConfig): Promise<void> {
  currentConfig = saveConfig(nextConfig);
  diagView.setConfig(currentConfig);
  loggerView.setEnableEt(currentConfig.enableEt);
  loggerView.setTargetDtrPct(currentConfig.targetDtrPct);
  loggerView.setModulatorPresets(currentConfig.modulatorPresets);
  audioAlert.setEnabled(currentConfig.audioAlertEnabled);
  roastEngine.updateOptions(extractEngineOptions(currentConfig));
  mockSerial.updateConfig(currentConfig);
  loggerView.setSnapshot(roastEngine.getSnapshot());
  syncSourceStatus();
  await serialClient.updateConfig(currentConfig);
}

const compareModal = createCompareModal();

const settingsModal = createSettingsModal({
  onSave(nextConfig) {
    void applyConfigUpdate(nextConfig);
  },
  onTestAudio() {
    audioAlert.testAudio();
  },
});

const reportModal = createReportModal({
  async onSaveMetadata(updated) {
    await saveBatch(updated);
    if (activeReferenceBatch && activeReferenceBatch.id === updated.id) {
      applyActiveReference(updated);
    }
    notifyMemoryFallbackIfNeeded();
    if (activeScreen === 'history') {
      await refreshHistoryView();
    }
  },
  async onExportCsv(batch) {
    const filename = buildBatchFilename(batch, 'csv');
    const content = buildBatchCsv(batch);
    const res = await exportFile({
      filename,
      content,
      mimeType: 'text/csv;charset=utf-8',
      title: `Ekspor CSV ${batch.meta.batchCode}`,
    });
    showExportToast(res.status, res.filename);
  },
  async onExportJson(batch) {
    const filename = buildBatchFilename(batch, 'json');
    const content = buildBatchJson(batch);
    const res = await exportFile({
      filename,
      content,
      mimeType: 'application/json;charset=utf-8',
      title: `Ekspor JSON ${batch.meta.batchCode}`,
    });
    showExportToast(res.status, res.filename);
  },
  async onExportPng(batch, theme) {
    const filename = buildBatchFilename(batch, 'png');
    const content = renderBatchChartPngBase64(batch, theme);
    const res = await exportFile({
      filename,
      content,
      mimeType: 'image/png',
      isBase64: true,
      title: `Ekspor Grafik ${batch.meta.batchCode}`,
    });
    showExportToast(res.status, res.filename);
  },
  async onDeleteBatch(id) {
    await deleteBatch(id);
    if (currentFinishedBatchId === id) {
      currentFinishedBatchId = null;
    }
    if (activeReferenceBatch?.id === id || loadActiveRefId() === id) {
      applyActiveReference(null);
    }
    void refreshBaselineDeFromHistory();
    await refreshHistoryView();
    loggerView.showToast('Batch berhasil dihapus dari perangkat.', 'warn');
  },
  onSetReference(batch) {
    applyActiveReference(batch);
    loggerView.showToast(
      `Referensi aktif: ${getReferenceLabel(batch)}`,
      'info',
    );
  },
  onClearReference() {
    applyActiveReference(null);
    loggerView.showToast('Kurva referensi dilepas.', 'info');
  },
});

function showRestoreConfirmDialog(params: {
  parsed: ParsedBackupResult;
  newBatches: BatchRecord[];
  duplicateCount: number;
  filename: string;
}): void {
  const { parsed, newBatches, duplicateCount, filename } = params;
  const dialog = document.createElement('dialog');
  dialog.className = 'industrial-dialog';
  dialog.style.width = 'min(92vw, 28rem)';
  dialog.style.backgroundColor = '#14171d';
  dialog.style.color = '#f4f4f5';

  const body = document.createElement('div');
  body.className = 'space-y-4 p-5';

  const heading = document.createElement('h2');
  heading.className = 'text-base font-bold text-cyan-300';
  heading.textContent = 'Konfirmasi Restore (JSON)';

  const desc = document.createElement('p');
  desc.className = 'text-sm text-zinc-300';
  desc.textContent = `File: ${filename} (mode gabung / merge aman — batch yang sudah ada tidak ditimpa).`;

  const statsBox = document.createElement('div');
  statsBox.className =
    'font-mono-tech space-y-1 rounded-md border border-zinc-700 bg-[#0d1117] p-3 text-xs text-zinc-200';
  const lines = [
    `Ditemukan di file : ${parsed.totalInFile} entri`,
    `Baru (akan impor) : ${newBatches.length} batch`,
    `Duplikat (lewati) : ${duplicateCount} batch`,
  ];
  if (parsed.invalidCount > 0) {
    lines.push(`Data tidak valid  : ${parsed.invalidCount} entri (dilewati)`);
  }
  for (const line of lines) {
    const row = document.createElement('div');
    row.textContent = line;
    statsBox.append(row);
  }

  const actions = document.createElement('div');
  actions.className = 'flex justify-end gap-2';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className =
    'cursor-pointer rounded-md border border-zinc-600 bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:border-zinc-400';
  cancelBtn.textContent = 'Batal';
  cancelBtn.addEventListener('click', () => {
    dialog.close();
    dialog.remove();
  });

  const confirmBtn = document.createElement('button');
  confirmBtn.type = 'button';
  confirmBtn.className =
    'cursor-pointer rounded-md bg-cyan-500 px-4 py-2 text-xs font-bold text-zinc-950 hover:bg-cyan-400';
  confirmBtn.textContent = `Impor ${newBatches.length} Batch`;
  confirmBtn.addEventListener('click', () => {
    confirmBtn.disabled = true;
    cancelBtn.disabled = true;
    void (async () => {
      let savedCount = 0;
      try {
        for (const rec of newBatches) {
          await saveBatch(rec);
          savedCount += 1;
        }
        dialog.close();
        dialog.remove();
        await refreshHistoryView();
        await refreshBaselineDeFromHistory();
        await revalidateActiveReference();
        historyView.showMessage(
          `Restore selesai: ${savedCount} batch baru ditambahkan (${duplicateCount} duplikat dilewati).`,
          'info',
        );
        diagView.appendSystemLog(
          `Restore JSON sukses: ${savedCount} baru, ${duplicateCount} duplikat dilewati.`,
          'SYS',
        );
      } catch (err) {
        const info = getErrorInfo(err);
        dialog.close();
        dialog.remove();
        await refreshHistoryView();
        historyView.showMessage(
          `Restore terhenti setelah ${savedCount} batch tersimpan: ${info.message}`,
          'error',
        );
        diagView.appendSystemLog(`ERROR restore JSON: ${info.message}`, 'ERR');
      }
    })();
  });

  dialog.addEventListener('click', (e) => {
    if (e.target === dialog && !confirmBtn.disabled) {
      dialog.close();
      dialog.remove();
    }
  });

  actions.append(cancelBtn, confirmBtn);
  body.append(heading, desc, statsBox, actions);
  dialog.append(body);
  document.body.append(dialog);
  dialog.showModal();
}

const historyView = createHistoryView(historyContainer, {
  onBackToLogger() {
    showScreen('logger');
  },
  onSelectBatch(id) {
    void (async () => {
      try {
        const record = await getBatch(id);
        if (!record) {
          historyView.showMessage('Data batch tidak ditemukan.', 'error');
          return;
        }
        reportModal.open(record, {
          fromHistory: true,
          isActiveReference: activeReferenceBatch?.id === record.id,
        });
      } catch (err) {
        const info = getErrorInfo(err);
        historyView.showMessage(`Gagal membuka batch: ${info.message}`, 'error');
      }
    })();
  },
  onSetReference(id) {
    void (async () => {
      try {
        const record = await getBatch(id);
        if (!record) {
          historyView.showMessage('Batch referensi tidak ditemukan.', 'error');
          return;
        }
        applyActiveReference(record);
        historyView.showMessage(
          `Referensi aktif: ${getReferenceLabel(record)}`,
          'info',
        );
      } catch (err) {
        const info = getErrorInfo(err);
        historyView.showMessage(
          `Gagal memuat referensi: ${info.message}`,
          'error',
        );
      }
    })();
  },
  onClearReference() {
    applyActiveReference(null);
    historyView.showMessage('Kurva referensi dilepas.', 'info');
  },
  onBackupAllJson() {
    void (async () => {
      try {
        const batches = await getAllBatches();
        if (batches.length === 0) {
          historyView.showMessage('Belum ada batch untuk di-backup.', 'info');
          return;
        }
        const now = new Date();
        const yyyy = String(now.getFullYear());
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const dd = String(now.getDate()).padStart(2, '0');
        const filename = `roast_backup_${yyyy}${mm}${dd}.json`;
        const content = buildAllBatchesJson(batches, now.toISOString());
        const res = await exportFile({
          filename,
          content,
          mimeType: 'application/json;charset=utf-8',
          title: 'Backup Riwayat Batch',
        });
        showExportToast(res.status, res.filename);
      } catch (err) {
        const info = getErrorInfo(err);
        historyView.showMessage(`Backup gagal: ${info.message}`, 'error');
      }
    })();
  },
  onRestoreBackupFile(file: File) {
    void (async () => {
      try {
        const rawText = await file.text();
        const parsed = parseBackupJson(rawText);
        if (parsed.batches.length === 0) {
          historyView.showMessage(
            'Tidak ada data batch valid di dalam file backup.',
            'error',
          );
          return;
        }

        const existing = await listBatchSummaries();
        const existingIds = new Set(existing.map((b) => b.id));
        const newBatches: BatchRecord[] = [];
        let duplicateCount = parsed.internalDuplicateCount;

        for (const rec of parsed.batches) {
          if (existingIds.has(rec.id)) {
            duplicateCount += 1;
          } else {
            newBatches.push(rec);
          }
        }

        // If zero new batches, show info message WITHOUT writing to IndexedDB.
        if (newBatches.length === 0) {
          historyView.showMessage(
            `Tidak ada batch baru untuk diimpor (${duplicateCount} duplikat sudah ada di perangkat).`,
            'info',
          );
          return;
        }

        showRestoreConfirmDialog({
          parsed,
          newBatches,
          duplicateCount,
          filename: file.name,
        });
      } catch (err) {
        const info = getErrorInfo(err);
        historyView.showMessage(`Restore gagal: ${info.message}`, 'error');
      }
    })();
  },
  onImportAlogFile(file: File) {
    void (async () => {
      try {
        if (!file.name.toLowerCase().endsWith('.alog')) {
          historyView.showMessage(
            'Format tidak didukung. Pilih file profil berekstensi .alog.',
            'error',
          );
          return;
        }
        // Check size BEFORE reading full file contents into memory.
        if (file.size > MAX_ALOG_FILE_BYTES) {
          historyView.showMessage(
            'Ukuran file .alog melebihi batas maksimum 5.0 MB.',
            'error',
          );
          return;
        }
        const rawText = await file.text();
        const { batch, warnings } = importAlogText(rawText, {
          filename: file.name,
        });
        await saveBatch(batch);
        await refreshHistoryView();
        notifyMemoryFallbackIfNeeded();
        const label = batch.meta.beanName.trim() || batch.meta.batchCode;
        const warnSuffix =
          warnings.length > 0 ? ` (${warnings.length} catatan: ${warnings[0]})` : '';
        historyView.showMessage(
          `Berhasil mengimpor "${label}"${warnSuffix}`,
          'info',
        );
        diagView.appendSystemLog(
          `Import .alog sukses: ${batch.meta.batchCode} (${batch.points.length} titik, ${warnings.length} warning).`,
          'SYS',
        );
      } catch (err) {
        const info = getErrorInfo(err);
        historyView.showMessage(`Import .alog gagal: ${info.message}`, 'error');
        diagView.appendSystemLog(`ERROR import .alog: ${info.message}`, 'ERR');
      }
    })();
  },
  onCompareBatches(ids: string[]) {
    void (async () => {
      try {
        const targetIds = ids.slice(0, 3);
        const loaded: BatchRecord[] = [];
        for (const id of targetIds) {
          const rec = await getBatch(id);
          if (rec) {
            loaded.push(rec);
          }
        }
        if (loaded.length < 2) {
          historyView.showMessage(
            'Minimal 2 batch valid diperlukan untuk perbandingan.',
            'error',
          );
          return;
        }
        compareModal.open(loaded, currentTheme);
      } catch (err) {
        const info = getErrorInfo(err);
        historyView.showMessage(`Gagal membuka perbandingan: ${info.message}`, 'error');
      }
    })();
  },
});

function switchSourceMode(): void {
  const snapshot = roastEngine.getSnapshot();
  if (snapshot.state === 'ROASTING' || snapshot.state === 'COOLING') {
    loggerView.showToast(
      'Tidak bisa ganti LIVE/MOCK saat roasting atau cooling berjalan.',
      'warn',
    );
    return;
  }

  // Always clear BBP when switching LIVE <-> MOCK so simulation and live BBP never mix.
  roastEngine.clearBbp();
  syncPersistedBbp(true);

  if (sourceMode === 'LIVE') {
    serialClient.cancelAutoReconnect();
    audioAlert.resetUsbDisconnectAlert();
    lastLiveError = null;
    sourceMode = 'MOCK';
    mockSerial.resetToPreheat();
    mockSerial.startPolling();
    loggerView.showToast('Mode simulasi MOCK aktif (preheat ~205 °C).', 'info');
  } else {
    mockSerial.stopPolling();
    sourceMode = 'LIVE';
    lastLiveError = null;
    loggerView.showToast(
      liveState === 'DISCONNECTED'
        ? 'Mode LIVE dipilih. Tekan "Hubungkan USB" untuk mulai.'
        : 'Mode LIVE aktif.',
      'info',
    );
  }
  loggerView.setSnapshot(roastEngine.getSnapshot());
  syncSourceStatus();
}

const loggerView = createLoggerView(loggerContainer, {
  version: APP_VERSION,
  initialTheme: currentTheme,
  initialEnableEt: currentConfig.enableEt,
  initialTargetDtrPct: currentConfig.targetDtrPct,
  initialModulatorPresets: currentConfig.modulatorPresets,
  handlers: {
    onToggleSource: switchSourceMode,
    onSelectMockSpeed(speed: MockSpeed) {
      mockSerial.setSpeed(speed);
      syncSourceStatus();
    },
    onSimulateCharge() {
      // Unlock Web Audio on user tap so AUTO CHARGE chime is not blocked by Android WebView.
      audioAlert.unlock();
      if (sourceMode !== 'MOCK') {
        return;
      }
      if (roastEngine.getSnapshot().state !== 'IDLE') {
        return;
      }
      resetBatchTracking();
      mockSerial.simulateCharge();
      loggerView.showToast(
        'Simulasi tuang biji dimulai — menunggu AUTO CHARGE...',
        'info',
      );
    },
    onToggleTheme() {
      currentTheme = currentTheme === 'dark' ? 'light' : 'dark';
      saveTheme(currentTheme);
      loggerView.setTheme(currentTheme);
      compareModal.setTheme(currentTheme);
    },
    onOpenSettings() {
      audioAlert.unlock();
      settingsModal.open(currentConfig);
    },
    onOpenDiagnostics() {
      showScreen('diag');
    },
    onOpenHistory() {
      showScreen('history');
    },
    onOpenReport() {
      if (!currentFinishedBatchId) {
        loggerView.showToast('Belum ada laporan batch selesai untuk dibuka.', 'info');
        return;
      }
      void (async () => {
        try {
          const record = await getBatch(currentFinishedBatchId as string);
          if (!record) {
            loggerView.showToast('Laporan batch tidak ditemukan.', 'warn');
            return;
          }
          reportModal.open(record, {
            fromHistory: false,
            isActiveReference: activeReferenceBatch?.id === record.id,
          });
        } catch (err) {
          const info = getErrorInfo(err);
          loggerView.showToast(`Gagal membuka laporan: ${info.message}`, 'error');
        }
      })();
    },
    onReconnect() {
      audioAlert.unlock();
      void (async () => {
        try {
          await serialClient.reconnect(undefined, true);
          loggerView.showToast('Sambung ulang berhasil!', 'info');
        } catch (err) {
          const info = getErrorInfo(err);
          loggerView.showToast(`Sambung ulang gagal: ${info.message}`, 'error');
        }
      })();
    },
    onClearReference() {
      applyActiveReference(null);
      loggerView.showToast('Kurva referensi dilepas.', 'info');
    },
    onClearBbp() {
      roastEngine.clearBbp();
      syncPersistedBbp(true);
      loggerView.setSnapshot(roastEngine.getSnapshot());
      loggerView.showToast('Timer BBP direset.', 'info');
    },
    onLogModulator(channel: ModulatorChannel, value: number) {
      // Keep MOCK 5x/10x clock strictly tied to elapsedSec; pass wall-clock nowMs only when LIVE is disconnected/stale.
      const liveDisconnected =
        sourceMode === 'LIVE' && Date.now() - lastLiveReadingWallMs >= 1200;
      const ev = roastEngine.logModulator(
        channel,
        value,
        liveDisconnected ? Date.now() : undefined,
      );
      if (!ev) {
        return;
      }
      const chLabel =
        channel === 'gas' ? 'Gas' : channel === 'airflow' ? 'Airflow' : 'Drum';
      loggerView.setSnapshot(roastEngine.getSnapshot());
      loggerView.showToast(`${chLabel} diset ke ${ev.value}`, 'info');
      void persistDraft(true);
    },
    onUndoModulator() {
      const undone = roastEngine.undoLastModulator();
      if (!undone) {
        return;
      }
      const chLabel =
        undone.channel === 'gas'
          ? 'Gas'
          : undone.channel === 'airflow'
            ? 'Airflow'
            : 'Drum';
      loggerView.setSnapshot(roastEngine.getSnapshot());
      loggerView.showToast(`Undo ${chLabel} ${undone.value}`, 'warn');
      void persistDraft(true);
    },
    onPrimaryAction() {
      audioAlert.unlock();
      const snapshot = roastEngine.getSnapshot();
      switch (snapshot.nextAction) {
        case 'CHARGE': {
          audioAlert.resetSession();
          lastHandledAutoEventId = 0;
          resetBatchTracking();
          if (sourceMode === 'MOCK') {
            if (!mockSerial.isSimulatingRoast()) {
              mockSerial.startRoast();
            }
            if (mockSerial.getState() !== 'POLLING') {
              mockSerial.startPolling();
            }
          }
          const ok = roastEngine.markCharge();
          if (!ok) {
            loggerView.showToast(
              'Belum ada data suhu BT masuk. Hubungkan USB atau gunakan mode MOCK.',
              'warn',
            );
            return;
          }
          syncPersistedBbp();
          loggerView.showToast('CHARGE tercatat!', 'info');
          void persistDraft(true);
          break;
        }
        case 'DRY_END':
          if (roastEngine.markDryEnd()) {
            loggerView.showToast('DRY END tercatat.', 'info');
            void persistDraft(true);
          }
          break;
        case 'FC_START': {
          if (roastEngine.markFcStart()) {
            const after = roastEngine.getSnapshot();
            if (after.dtrTarget) {
              audioAlert.notifyFcStart(after.dtrTarget.targetDropTimeSec);
            }
            loggerView.showToast('FC START tercatat.', 'info');
            void persistDraft(true);
          }
          break;
        }
        case 'DROP':
          if (roastEngine.markDrop(sourceMode === 'LIVE' ? Date.now() : undefined)) {
            syncPersistedBbp();
            const after = roastEngine.getSnapshot();
            loggerView.showToast(
              after.state === 'COOLING'
                ? 'DROP tercatat! Memasuki mode COOLING.'
                : 'DROP tercatat! Sesi selesai.',
              'info',
            );
            if (after.state === 'FINISHED') {
              void finalizeAndOpenReport(true);
            } else {
              void persistDraft(true);
            }
          }
          break;
        case 'COOL_END':
          if (roastEngine.finishCooling()) {
            loggerView.showToast('SESI SELESAI.', 'info');
            void finalizeAndOpenReport(true);
          }
          break;
        case 'NEW_ROAST':
          audioAlert.resetSession();
          lastHandledAutoEventId = 0;
          resetBatchTracking();
          roastEngine.resetForNewRoast();
          syncPersistedBbp();
          void clearDraft().catch(() => undefined);
          if (sourceMode === 'MOCK') {
            mockSerial.resetToPreheat();
          }
          loggerView.showToast('Siap untuk batch sangrai baru.', 'info');
          break;
      }
      loggerView.setSnapshot(roastEngine.getSnapshot());
      syncKeepAwakePolicy();
      syncSourceStatus();
    },
    onUndo() {
      const undone = roastEngine.undoLastEvent();
      if (!undone) {
        return;
      }
      if (undone === 'FC_START') {
        // Keep fcReminderSpoken true to prevent voice spam if BT stays >= reminder temp.
        audioAlert.resetPostFcGuards();
      } else if (undone === 'DROP') {
        resetBatchTracking();
        syncPersistedBbp();
      } else if (undone === 'CHARGE') {
        audioAlert.resetSession();
        lastHandledAutoEventId = 0;
        resetBatchTracking();
        void clearDraft().catch(() => undefined);
        if (sourceMode === 'MOCK') {
          mockSerial.resetToPreheat();
        }
      }
      const after = roastEngine.getSnapshot();
      if (after.state === 'ROASTING' || after.state === 'COOLING') {
        void persistDraft(true);
      }
      loggerView.setSnapshot(after);
      loggerView.showToast(`Undo event: ${undone}`, 'warn');
      syncKeepAwakePolicy();
      syncSourceStatus();
    },
    onAddNote(text: string) {
      const added = roastEngine.addNote(text);
      if (added) {
        loggerView.setSnapshot(roastEngine.getSnapshot());
        loggerView.showToast(`Catatan ditambahkan: ${added.text}`, 'info');
        void persistDraft(true);
      }
    },
    onStopConfirm() {
      audioAlert.resetSession();
      lastHandledAutoEventId = 0;
      resetBatchTracking();
      roastEngine.stopRoast();
      syncPersistedBbp();
      void clearDraft().catch(() => undefined);
      if (sourceMode === 'MOCK') {
        mockSerial.resetToPreheat();
      }
      loggerView.setSnapshot(roastEngine.getSnapshot());
      loggerView.showToast('Sesi dihentikan & direset ke IDLE.', 'warn');
      syncKeepAwakePolicy();
      syncSourceStatus();
    },
  },
});

const diagView = createDiagnosticView(diagContainer, {
  version: APP_VERSION,
  isAndroidNative: isSerialNative,
  platformLabel: platform.label,
  requiresUsbPermission: platform.serial.requiresUsbPermission,
  runtime: platform.runtime,
  initialConfig: currentConfig,
  handlers: {
    onBackToLogger() {
      showScreen('logger');
    },
    onScanDevices() {
      void scanUsbDevices();
    },
    onRequestPermission(device) {
      void requestUsbPermission(device);
    },
    onConnectDevice(device) {
      void connectDevice(device);
    },
    onDisconnectDevice() {
      serialClient.cancelAutoReconnect();
      audioAlert.resetUsbDisconnectAlert();
      lastLiveError = null;
      void serialClient.disconnect('Tombol Disconnect');
    },
    onTogglePolling() {
      audioAlert.unlock();
      if (serialClient.getState() === 'POLLING') {
        serialClient.stopPolling();
      } else {
        serialClient.startPolling();
      }
    },
    onToggleKeepAwake() {
      void applyKeepAwake(!keepAwakeActive, false);
    },
    onPresetSelect(presetId: PresetId) {
      const next = getPresetConfig(presetId, currentConfig);
      diagView.appendSystemLog(`Preset dipilih: ${presetId}`, 'SYS');
      void applyConfigUpdate(next);
    },
    onOpenSettings() {
      audioAlert.unlock();
      settingsModal.open(currentConfig);
    },
    onResetCounters() {
      serialClient.resetCounters();
    },
  },
});

function showRecoveryDialog(draft: ActiveSessionDraft): void {
  const dialog = document.createElement('dialog');
  dialog.className = 'industrial-dialog';
  dialog.style.width = 'min(92vw, 28rem)';
  dialog.style.backgroundColor = '#14171d';
  dialog.style.color = '#f4f4f5';

  const body = document.createElement('div');
  body.className = 'space-y-4 p-5';

  const heading = document.createElement('h2');
  heading.className = 'text-base font-bold text-amber-300';
  heading.textContent = 'Sesi Sebelumnya Ditemukan';

  const desc = document.createElement('p');
  desc.className = 'text-sm text-zinc-300';
  desc.textContent =
    'Aplikasi mendeteksi sesi sangrai yang belum selesai tersimpan sebagai draft pemulihan.';

  const details = document.createElement('div');
  details.className =
    'font-mono-tech space-y-1 rounded-md border border-zinc-700 bg-[#0d1117] p-3 text-xs text-zinc-200';
  const lastBtText =
    draft.snapshot.lastBt !== null
      ? `${draft.snapshot.lastBt.toFixed(1)} °C`
      : '--';
  const savedTime = new Date(draft.savedAtIso).toLocaleString('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  for (const line of [
    `Status   : ${draft.snapshot.state}`,
    `Mode     : ${draft.sourceMode}`,
    `Durasi   : ${formatMmSs(draft.snapshot.elapsedSec)}`,
    `BT Akhir : ${lastBtText}`,
    `Disimpan : ${savedTime}`,
  ]) {
    const row = document.createElement('div');
    row.textContent = line;
    details.append(row);
  }

  const actions = document.createElement('div');
  actions.className = 'flex justify-end gap-2';

  const discardBtn = document.createElement('button');
  discardBtn.type = 'button';
  discardBtn.className =
    'cursor-pointer rounded-md border border-zinc-600 bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:border-red-500/60 hover:text-red-200';
  discardBtn.textContent = 'Buang Draft';

  const resumeBtn = document.createElement('button');
  resumeBtn.type = 'button';
  resumeBtn.className =
    'cursor-pointer rounded-md bg-amber-500 px-4 py-2 text-xs font-bold text-zinc-950 hover:bg-amber-400';
  resumeBtn.textContent = 'Lanjutkan Sesi';

  discardBtn.addEventListener('click', () => {
    dialog.close();
    dialog.remove();
    void clearDraft()
      .catch(() => undefined)
      .finally(() => {
        if (!isSerialNative && sourceMode === 'MOCK') {
          mockSerial.startPolling();
        }
        loggerView.showToast('Draft sesi lama dihapus.', 'warn');
      });
  });

  resumeBtn.addEventListener('click', () => {
    audioAlert.unlock();
    dialog.close();
    dialog.remove();

    const restored = roastEngine.restoreSnapshot(draft.snapshot);
    audioAlert.syncGuardsFromRestoredSnapshot(
      restored,
      draft.snapshot.autoEventSeq,
    );
    lastHandledAutoEventId = draft.snapshot.autoEventSeq;
    resetBatchTracking();
    sourceMode = draft.sourceMode;

    loggerView.setEnableEt(draft.snapshot.options.enableEt);
    loggerView.setTargetDtrPct(draft.snapshot.options.targetDtrPct);
    loggerView.setSnapshot(restored);

    if (draft.sourceMode === 'MOCK') {
      mockSerial.restoreAt(
        restored.elapsedSec,
        draft.snapshot.lastTimestampMs ?? Date.now(),
      );
    } else {
      mockSerial.stopPolling();
    }

    syncKeepAwakePolicy();
    syncSourceStatus();
    loggerView.showToast(
      draft.sourceMode === 'LIVE'
        ? 'Sesi LIVE dipulihkan. Tekan "Hubungkan USB" untuk melanjutkan pembacaan.'
        : 'Sesi MOCK berhasil dipulihkan.',
      'info',
    );
    diagView.appendSystemLog(
      `Draft dipulihkan: state=${restored.state}, mode=${draft.sourceMode}, elapsed=${formatMmSs(restored.elapsedSec)}`,
      'SYS',
    );
  });

  // Require an explicit button choice (ignore Escape dismiss).
  dialog.addEventListener('cancel', (ev) => ev.preventDefault());

  actions.append(discardBtn, resumeBtn);
  body.append(heading, desc, details, actions);
  dialog.append(body);
  document.body.append(dialog);
  dialog.showModal();
}

async function checkCrashRecovery(): Promise<void> {
  try {
    const draft = await loadDraft();
    if (
      draft &&
      (draft.snapshot.state === 'ROASTING' ||
        draft.snapshot.state === 'COOLING')
    ) {
      showRecoveryDialog(draft);
      return;
    }
  } catch (err) {
    const info = getErrorInfo(err);
    diagView.appendSystemLog(
      `Gagal memeriksa draft pemulihan: ${info.message}`,
      'ERR',
    );
  }
  notifyMemoryFallbackIfNeeded();
  if (!isSerialNative && sourceMode === 'MOCK') {
    mockSerial.startPolling();
  }
}

async function scanUsbDevices(): Promise<void> {
  diagView.setScanBusy(true);
  diagView.appendSystemLog('Memanggil UsbSerial.listDevices()...', 'SYS');
  try {
    detectedDevices = await platform.serial.listDevices();
    diagView.appendSystemLog(
      `Scan selesai: ${detectedDevices.length} perangkat ditemukan.`,
      'SYS',
    );
    diagView.renderDevices(detectedDevices);
  } catch (err) {
    const info = getErrorInfo(err);
    detectedDevices = [];
    if (info.code === 'UNSUPPORTED_PLATFORM' || !platform.serial.isSupported) {
      diagView.showDeviceMessage(
        'USB Serial OTG hanya aktif di APK Android native (bukan browser web). Kembali ke Logger untuk mencoba simulator MOCK.',
        'info',
      );
      diagView.appendSystemLog(
        `Web Preview / platform tidak mendukung USB Serial: ${info.code ? `[${info.code}] ` : ''}${info.message}`,
        'SYS',
      );
    } else {
      diagView.showDeviceMessage(
        `Gagal memindai perangkat USB: ${info.code ? `[${info.code}] ` : ''}${info.message}`,
        'error',
      );
      diagView.appendSystemLog(
        `ERROR listDevices(): ${info.code ? `[${info.code}] ` : ''}${info.message}`,
        'ERR',
      );
    }
  } finally {
    diagView.setScanBusy(false);
  }
}

async function requestUsbPermission(device: SerialDeviceInfo): Promise<void> {
  if (!platform.serial.requiresUsbPermission || device.hasPermission) {
    return;
  }

  diagView.appendSystemLog(
    `Meminta izin USB untuk deviceId=${device.deviceId}...`,
    'SYS',
  );
  try {
    const result = await platform.serial.requestPermission(device.deviceId);
    diagView.appendSystemLog(
      `requestPermission(${device.deviceId}) => ${JSON.stringify(result)}`,
      result.granted ? 'SYS' : 'ERR',
    );

    if (result.granted) {
      detectedDevices = detectedDevices.map((d) =>
        d.deviceId === device.deviceId ? { ...d, hasPermission: true } : d,
      );
      diagView.renderDevices(detectedDevices);
    }
  } catch (err) {
    const info = getErrorInfo(err);
    diagView.appendSystemLog(
      `ERROR requestPermission(${device.deviceId}): ${info.code ? `[${info.code}] ` : ''}${info.message}`,
      'ERR',
    );
  }
}

async function connectDevice(device: SerialDeviceInfo): Promise<void> {
  if (!isSerialNative) {
    diagView.appendSystemLog(
      'Connect dibatalkan: USB Serial hanya tersedia di aplikasi native.',
      'SYS',
    );
    return;
  }

  try {
    await serialClient.connect(device.deviceId);
    const st = roastEngine.getSnapshot().state;
    if (sourceMode !== 'LIVE' && st !== 'ROASTING' && st !== 'COOLING') {
      roastEngine.clearBbp();
      syncPersistedBbp(true);
      mockSerial.stopPolling();
      sourceMode = 'LIVE';
      syncSourceStatus();
    }
  } catch {
    // Error already logged and surfaced via onError.
  }
}

// Initial bootstrap
restorePersistedBbpOnStartup();
loggerView.setSnapshot(roastEngine.getSnapshot());
syncSourceStatus();
void revalidateActiveReference();
void refreshBaselineDeFromHistory();
void checkCrashRecovery();

// Wall-clock ticker: keeps ROASTING timer, COOLING countdown, and active BBP moving smoothly.
setInterval(() => {
  const current = roastEngine.getSnapshot();
  const hasActiveBbp = current.activeBbp !== null && current.state !== 'ROASTING';

  if (sourceMode === 'LIVE') {
    const isRoastOrCooling =
      current.state === 'ROASTING' || current.state === 'COOLING';
    const liveStale = Date.now() - lastLiveReadingWallMs >= 1200;
    if (!(hasActiveBbp || (isRoastOrCooling && liveStale))) {
      return;
    }
  } else {
    // In MOCK mode, only tick BBP when mockSerial is NOT actively polling (avoids fighting 5x/10x clock).
    if (!hasActiveBbp || mockSerial.getState() === 'POLLING') {
      return;
    }
  }

  const snap = roastEngine.syncWallClock(Date.now());
  syncPersistedBbp();
  loggerView.setSnapshot(snap);
  if (snap.state === 'FINISHED' && current.state === 'COOLING') {
    void finalizeAndOpenReport(true);
  }
}, 1000);

diagView.appendSystemLog(
  `Inisialisasi ${APP_VERSION} selesai | platform=${platform.runtime} | mode=${sourceMode} | ${currentConfig.enableEt ? 'BT+ET' : 'Single-Sensor BT'}`,
  'SYS',
);
