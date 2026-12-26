import './style.css';
import { Capacitor } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
import {
  UsbSerial,
  type SerialDeviceInfo,
} from '@leeskies/capacitor-usb-serial';
import { AudioAlertManager } from './core/audioAlert.ts';
import {
  getPresetConfig,
  loadConfig,
  saveConfig,
  type ModbusConfig,
  type PresetId,
} from './core/profiles.ts';
import {
  RoastEngine,
  type RoastEngineOptions,
} from './core/roastEngine.ts';
import { MockSerialClient, type MockSpeed } from './hardware/mockSerial.ts';
import {
  ModbusSerialClient,
  type ConnectionState,
  type TemperatureReading,
} from './hardware/serial.ts';
import { createDiagnosticView } from './ui/diagnosticView.ts';
import {
  createLoggerView,
  type SourceMode,
  type ThemeMode,
} from './ui/loggerView.ts';
import { createSettingsModal } from './ui/settingsModal.ts';

const APP_VERSION = 'v0.3.1-stage3';
const THEME_STORAGE_KEY = 'pratter-roast-logger.theme.v1';

const isAndroidNative =
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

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

const appRoot = document.querySelector<HTMLDivElement>('#app');
if (!appRoot) {
  throw new Error('Root element #app tidak ditemukan.');
}

// Persistent containers: toggling HEX <-> Logger only flips CSS `hidden`
// so Chart.js state, polling, and diagnostic logs stay intact.
const loggerContainer = document.createElement('div');
const diagContainer = document.createElement('div');
diagContainer.className = 'hidden';
appRoot.replaceChildren(loggerContainer, diagContainer);

let currentConfig: ModbusConfig = loadConfig();
let currentTheme: ThemeMode = loadTheme();
let sourceMode: SourceMode = isAndroidNative ? 'LIVE' : 'MOCK';
let liveState: ConnectionState = 'DISCONNECTED';
let mockState: ConnectionState = 'DISCONNECTED';
let lastLiveError: string | null = null;
let detectedDevices: SerialDeviceInfo[] = [];
let lastHandledAutoEventId = 0;

let keepAwakeActive = false;
let keepAwakeAuto = false;

const audioAlert = new AudioAlertManager(currentConfig.audioAlertEnabled);
const roastEngine = new RoastEngine(extractEngineOptions(currentConfig));

function showScreen(screen: 'logger' | 'diag'): void {
  if (screen === 'diag') {
    loggerContainer.classList.add('hidden');
    diagContainer.classList.remove('hidden');
  } else {
    diagContainer.classList.add('hidden');
    loggerContainer.classList.remove('hidden');
    requestAnimationFrame(() => loggerView.resizeChart());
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
      await KeepAwake.keepAwake();
      keepAwakeActive = true;
      keepAwakeAuto = fromAuto;
      diagView.appendSystemLog(
        `KeepAwake aktif${fromAuto ? ' (otomatis selama roasting/cooling/polling)' : ''}.`,
        'SYS',
      );
    } else {
      await KeepAwake.allowSleep();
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

  const timestampMs = reading.timestamp.getTime();
  const snapshot = roastEngine.pushReading({
    bt: reading.bt,
    et: reading.et,
    timestampMs,
  });
  loggerView.setSnapshot(snapshot);
  audioAlert.checkSnapshot(snapshot, timestampMs);

  // Deduplicate auto-event toasts by unique monotonic ID
  if (
    snapshot.lastAutoEvent &&
    snapshot.lastAutoEvent.id > lastHandledAutoEventId
  ) {
    lastHandledAutoEventId = snapshot.lastAutoEvent.id;
    const ev = snapshot.lastAutoEvent;
    const btText = ev.bt !== null ? ` · ${ev.bt.toFixed(1)} °C` : '';
    const tone =
      ev.type === 'DROP'
        ? 'warn'
        : 'info';
    const message =
      ev.type === 'COOL_END' ? 'SESI SELESAI' : `${ev.label}${btText}`;
    loggerView.showToast(message, tone);
    diagView.appendSystemLog(message, 'SYS');
    syncKeepAwakePolicy();
    syncSourceStatus();
  }
}

const serialClient = new ModbusSerialClient(currentConfig, {
  onStateChange(state, activeDeviceId) {
    liveState = state;
    diagView.setConnectionState(state, activeDeviceId);
    if (state === 'DISCONNECTED') {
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
  audioAlert.setEnabled(currentConfig.audioAlertEnabled);
  roastEngine.updateOptions(extractEngineOptions(currentConfig));
  mockSerial.updateConfig(currentConfig);
  loggerView.setSnapshot(roastEngine.getSnapshot());
  syncSourceStatus();
  await serialClient.updateConfig(currentConfig);
}

const settingsModal = createSettingsModal({
  onSave(nextConfig) {
    void applyConfigUpdate(nextConfig);
  },
  onTestAudio() {
    audioAlert.testAudio();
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

  if (sourceMode === 'LIVE') {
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
  syncSourceStatus();
}

const loggerView = createLoggerView(loggerContainer, {
  version: APP_VERSION,
  initialTheme: currentTheme,
  initialEnableEt: currentConfig.enableEt,
  initialTargetDtrPct: currentConfig.targetDtrPct,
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
    },
    onOpenSettings() {
      audioAlert.unlock();
      settingsModal.open(currentConfig);
    },
    onOpenDiagnostics() {
      showScreen('diag');
    },
    onReconnect() {
      void (async () => {
        try {
          await serialClient.reconnect(undefined, true);
          loggerView.showToast('Reconnect berhasil!', 'info');
        } catch (err) {
          const info = getErrorInfo(err);
          loggerView.showToast(`Reconnect gagal: ${info.message}`, 'error');
        }
      })();
    },
    onPrimaryAction() {
      audioAlert.unlock();
      const snapshot = roastEngine.getSnapshot();
      switch (snapshot.nextAction) {
        case 'CHARGE': {
          audioAlert.resetSession();
          lastHandledAutoEventId = 0;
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
          loggerView.showToast('CHARGE tercatat!', 'info');
          break;
        }
        case 'DRY_END':
          if (roastEngine.markDryEnd()) {
            loggerView.showToast('DRY END tercatat.', 'info');
          }
          break;
        case 'FC_START': {
          if (roastEngine.markFcStart()) {
            const after = roastEngine.getSnapshot();
            if (after.dtrTarget) {
              audioAlert.notifyFcStart(after.dtrTarget.targetDropTimeSec);
            }
            loggerView.showToast('FC START tercatat.', 'info');
          }
          break;
        }
        case 'DROP':
          if (roastEngine.markDrop()) {
            const after = roastEngine.getSnapshot();
            loggerView.showToast(
              after.state === 'COOLING'
                ? 'DROP tercatat! Memasuki mode COOLING.'
                : 'DROP tercatat! Sesi selesai.',
              'info',
            );
          }
          break;
        case 'COOL_END':
          if (roastEngine.finishCooling()) {
            loggerView.showToast('SESI SELESAI.', 'info');
          }
          break;
        case 'NEW_ROAST':
          audioAlert.resetSession();
          lastHandledAutoEventId = 0;
          roastEngine.resetForNewRoast();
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
      } else if (undone === 'CHARGE') {
        audioAlert.resetSession();
        lastHandledAutoEventId = 0;
        if (sourceMode === 'MOCK') {
          mockSerial.resetToPreheat();
        }
      }
      loggerView.setSnapshot(roastEngine.getSnapshot());
      loggerView.showToast(`Undo event: ${undone}`, 'warn');
      syncKeepAwakePolicy();
      syncSourceStatus();
    },
    onAddNote(text: string) {
      const added = roastEngine.addNote(text);
      if (added) {
        loggerView.setSnapshot(roastEngine.getSnapshot());
        loggerView.showToast(`Catatan ditambahkan: ${added.text}`, 'info');
      }
    },
    onStopConfirm() {
      audioAlert.resetSession();
      lastHandledAutoEventId = 0;
      roastEngine.stopRoast();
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
  isAndroidNative,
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

async function scanUsbDevices(): Promise<void> {
  diagView.setScanBusy(true);
  diagView.appendSystemLog('Memanggil UsbSerial.listDevices()...', 'SYS');
  try {
    const result = await UsbSerial.listDevices();
    detectedDevices = Array.isArray(result?.devices) ? result.devices : [];
    diagView.appendSystemLog(
      `Scan selesai: ${detectedDevices.length} perangkat ditemukan.`,
      'SYS',
    );
    diagView.renderDevices(detectedDevices);
  } catch (err) {
    const info = getErrorInfo(err);
    detectedDevices = [];
    if (info.code === 'UNSUPPORTED_PLATFORM' || !isAndroidNative) {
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
  if (device.hasPermission) {
    return;
  }

  diagView.appendSystemLog(
    `Meminta izin USB untuk deviceId=${device.deviceId}...`,
    'SYS',
  );
  try {
    const result = await UsbSerial.requestPermission({
      deviceId: device.deviceId,
    });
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
  if (!isAndroidNative) {
    diagView.appendSystemLog(
      'Connect dibatalkan: USB Serial hanya tersedia di APK Android native.',
      'SYS',
    );
    return;
  }

  try {
    await serialClient.connect(device.deviceId);
    const st = roastEngine.getSnapshot().state;
    if (sourceMode !== 'LIVE' && st !== 'ROASTING' && st !== 'COOLING') {
      mockSerial.stopPolling();
      sourceMode = 'LIVE';
      syncSourceStatus();
    }
  } catch {
    // Error already logged and surfaced via onError.
  }
}

// Initial bootstrap
loggerView.setSnapshot(roastEngine.getSnapshot());
if (!isAndroidNative) {
  mockSerial.startPolling();
}
syncSourceStatus();

diagView.appendSystemLog(
  `Inisialisasi ${APP_VERSION} selesai | platform=${Capacitor.getPlatform()} | mode=${sourceMode} | ${currentConfig.enableEt ? 'BT+ET' : 'Single-Sensor BT'}`,
  'SYS',
);
