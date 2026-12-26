import './style.css';
import { Capacitor } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
import {
  UsbSerial,
  type SerialDeviceInfo,
} from '@leeskies/capacitor-usb-serial';
import {
  getPresetConfig,
  loadConfig,
  saveConfig,
  type ModbusConfig,
  type PresetId,
} from './core/profiles.ts';
import { ModbusSerialClient } from './hardware/serial.ts';
import { createDiagnosticView } from './ui/diagnosticView.ts';
import { createSettingsModal } from './ui/settingsModal.ts';

const APP_VERSION = 'v0.2.0-stage2';

const isAndroidNative =
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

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

let currentConfig: ModbusConfig = loadConfig();
let detectedDevices: SerialDeviceInfo[] = [];
let keepAwakeActive = false;
let keepAwakeByPolling = false;

async function applyKeepAwake(nextActive: boolean, fromPolling = false): Promise<void> {
  if (keepAwakeActive === nextActive) {
    if (!nextActive) {
      keepAwakeByPolling = false;
    }
    return;
  }

  view.setKeepAwakeState(keepAwakeActive, true);
  try {
    if (nextActive) {
      await KeepAwake.keepAwake();
      keepAwakeActive = true;
      keepAwakeByPolling = fromPolling;
      view.appendSystemLog(
        `KeepAwake aktif${fromPolling ? ' (otomatis selama polling)' : ''}.`,
        'SYS',
      );
    } else {
      await KeepAwake.allowSleep();
      keepAwakeActive = false;
      keepAwakeByPolling = false;
      view.appendSystemLog('KeepAwake nonaktif (layar boleh tidur).', 'SYS');
    }
  } catch (err) {
    const info = getErrorInfo(err);
    view.appendSystemLog(
      `KeepAwake gagal: ${info.code ? `[${info.code}] ` : ''}${info.message}`,
      'ERR',
    );
  } finally {
    view.setKeepAwakeState(keepAwakeActive, false);
  }
}

async function applyConfigUpdate(nextConfig: ModbusConfig): Promise<void> {
  currentConfig = saveConfig(nextConfig);
  view.setConfig(currentConfig);
  await serialClient.updateConfig(currentConfig);
}

const settingsModal = createSettingsModal((nextConfig) => {
  void applyConfigUpdate(nextConfig);
});

const serialClient = new ModbusSerialClient(currentConfig, {
  onStateChange(state, activeDeviceId) {
    view.setConnectionState(state, activeDeviceId);
    if (state === 'DISCONNECTED') {
      view.setReading(null);
      if (keepAwakeByPolling) {
        void applyKeepAwake(false);
      }
    } else if (state === 'CONNECTED' && keepAwakeByPolling) {
      void applyKeepAwake(false);
    } else if (state === 'POLLING' && !keepAwakeActive) {
      void applyKeepAwake(true, true);
    }
  },
  onReading(reading) {
    view.setReading(reading);
  },
  onCounters(counters) {
    view.setCounters(counters);
  },
  onLog(entry) {
    view.appendLog(entry);
  },
});

const view = createDiagnosticView(appRoot, {
  version: APP_VERSION,
  isAndroidNative,
  initialConfig: currentConfig,
  handlers: {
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
      view.appendSystemLog(`Preset dipilih: ${presetId}`, 'SYS');
      void applyConfigUpdate(next);
    },
    onOpenSettings() {
      settingsModal.open(currentConfig);
    },
    onResetCounters() {
      serialClient.resetCounters();
    },
  },
});

async function scanUsbDevices(): Promise<void> {
  view.setScanBusy(true);
  view.appendSystemLog('Memanggil UsbSerial.listDevices()...', 'SYS');
  try {
    const result = await UsbSerial.listDevices();
    detectedDevices = Array.isArray(result?.devices) ? result.devices : [];
    view.appendSystemLog(
      `Scan selesai: ${detectedDevices.length} perangkat ditemukan.`,
      'SYS',
    );
    view.renderDevices(detectedDevices);
  } catch (err) {
    const info = getErrorInfo(err);
    detectedDevices = [];
    if (info.code === 'UNSUPPORTED_PLATFORM' || !isAndroidNative) {
      view.showDeviceMessage(
        'USB Serial OTG hanya aktif di APK Android native (bukan browser web). Install app-debug.apk hasil build GitHub Actions pada tablet/HP Android yang mendukung USB OTG.',
        'info',
      );
      view.appendSystemLog(
        `Web Preview / platform tidak mendukung USB Serial: ${info.code ? `[${info.code}] ` : ''}${info.message}`,
        'SYS',
      );
    } else {
      view.showDeviceMessage(
        `Gagal memindai perangkat USB: ${info.code ? `[${info.code}] ` : ''}${info.message}`,
        'error',
      );
      view.appendSystemLog(
        `ERROR listDevices(): ${info.code ? `[${info.code}] ` : ''}${info.message}`,
        'ERR',
      );
    }
  } finally {
    view.setScanBusy(false);
  }
}

async function requestUsbPermission(device: SerialDeviceInfo): Promise<void> {
  if (device.hasPermission) {
    return;
  }

  view.appendSystemLog(
    `Meminta izin USB untuk deviceId=${device.deviceId}...`,
    'SYS',
  );
  try {
    const result = await UsbSerial.requestPermission({
      deviceId: device.deviceId,
    });
    view.appendSystemLog(
      `requestPermission(${device.deviceId}) => ${JSON.stringify(result)}`,
      result.granted ? 'SYS' : 'ERR',
    );

    if (result.granted) {
      detectedDevices = detectedDevices.map((d) =>
        d.deviceId === device.deviceId ? { ...d, hasPermission: true } : d,
      );
      view.renderDevices(detectedDevices);
    }
  } catch (err) {
    const info = getErrorInfo(err);
    view.appendSystemLog(
      `ERROR requestPermission(${device.deviceId}): ${info.code ? `[${info.code}] ` : ''}${info.message}`,
      'ERR',
    );
  }
}

async function connectDevice(device: SerialDeviceInfo): Promise<void> {
  if (!isAndroidNative) {
    view.appendSystemLog(
      'Connect dibatalkan: USB Serial hanya tersedia di APK Android native.',
      'SYS',
    );
    return;
  }

  try {
    await serialClient.connect(device.deviceId);
  } catch {
    // Error already logged by ModbusSerialClient.
  }
}

view.appendSystemLog(
  `Inisialisasi ${APP_VERSION} selesai | platform=${Capacitor.getPlatform()} | native=${Capacitor.isNativePlatform()} | READ-ONLY (FC 03/04)`,
  'SYS',
);
