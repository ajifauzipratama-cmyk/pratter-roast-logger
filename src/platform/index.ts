import { Capacitor } from '@capacitor/core';
import { createCapacitorFilesAdapter } from './capacitor/capacitorFiles.ts';
import { createCapacitorKeepAwakeAdapter } from './capacitor/capacitorKeepAwake.ts';
import { createCapacitorSerialAdapter } from './capacitor/capacitorSerial.ts';
import { createTauriFilesAdapter } from './tauri/tauriFiles.ts';
import { createTauriKeepAwakeAdapter } from './tauri/tauriKeepAwake.ts';
import { createTauriSerialAdapter } from './tauri/tauriSerial.ts';
import { createWebFilesAdapter } from './web/webFiles.ts';
import { createWebKeepAwakeAdapter } from './web/webKeepAwake.ts';
import { createWebSerialAdapter } from './web/webSerial.ts';
import type { PlatformServices, RuntimePlatform } from './types.ts';

const DEFAULT_OPEN_SOURCE_CREDITS =
  'Komponen open-source berlisensi MIT: Chart.js, Capacitor (@capacitor/core, @capacitor/android, @capacitor/filesystem, @capacitor/share), @leeskies/capacitor-usb-serial, dan @capacitor-community/keep-awake.';

const DESKTOP_OPEN_SOURCE_CREDITS =
  'Komponen open-source: Chart.js (MIT), Tauri v2 (@tauri-apps/api, plugin-dialog, plugin-fs — MIT/Apache-2.0), serialport-rs (MPL-2.0), keepawake-rs (MIT), dan Serde (MIT/Apache-2.0).';

export function isTauriDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function detectRuntimePlatform(): RuntimePlatform {
  // Check Node/non-DOM environment first before touching Capacitor.
  if (typeof window === 'undefined') {
    return 'web';
  }
  if (isTauriDesktop()) {
    return 'desktop';
  }
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    return 'android';
  }
  return 'web';
}

function createDefaultPlatform(): PlatformServices {
  const runtime = detectRuntimePlatform();

  if (runtime === 'android') {
    return {
      runtime,
      isNative: true,
      label: 'Android Native',
      openSourceCredits: DEFAULT_OPEN_SOURCE_CREDITS,
      serial: createCapacitorSerialAdapter(),
      files: createCapacitorFilesAdapter(),
      keepAwake: createCapacitorKeepAwakeAdapter(),
    };
  }

  if (runtime === 'desktop') {
    return {
      runtime,
      isNative: true,
      label: 'Desktop (Tauri)',
      openSourceCredits: DESKTOP_OPEN_SOURCE_CREDITS,
      serial: createTauriSerialAdapter(),
      files: createTauriFilesAdapter(),
      keepAwake: createTauriKeepAwakeAdapter(),
    };
  }

  // Never instantiate Capacitor adapters in web preview or Node test environments.
  return {
    runtime: 'web',
    isNative: false,
    label: 'Web Preview',
    openSourceCredits: DEFAULT_OPEN_SOURCE_CREDITS,
    serial: createWebSerialAdapter(),
    files: createWebFilesAdapter(),
    keepAwake: createWebKeepAwakeAdapter(),
  };
}

let activePlatform: PlatformServices | null = null;

export function getPlatform(): PlatformServices {
  if (!activePlatform) {
    activePlatform = createDefaultPlatform();
  }
  return activePlatform;
}

export function setPlatformForTesting(platform: PlatformServices | null): void {
  activePlatform = platform;
}

export type {
  ExportFileRequest,
  ExportFileResult,
  ExportFileStatus,
  FileExportAdapter,
  KeepAwakeAdapter,
  PlatformListenerHandle,
  PlatformServices,
  RuntimePlatform,
  SerialDataEvent,
  SerialDetachedEvent,
  SerialDeviceInfo,
  SerialErrorEvent,
  SerialLineParams,
  SerialPermissionResult,
  SerialPortAdapter,
} from './types.ts';
