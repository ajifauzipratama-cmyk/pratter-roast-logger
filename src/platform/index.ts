import { Capacitor } from '@capacitor/core';
import { createCapacitorFilesAdapter } from './capacitor/capacitorFiles.ts';
import { createCapacitorKeepAwakeAdapter } from './capacitor/capacitorKeepAwake.ts';
import { createCapacitorSerialAdapter } from './capacitor/capacitorSerial.ts';
import { createWebFilesAdapter } from './web/webFiles.ts';
import { createWebKeepAwakeAdapter } from './web/webKeepAwake.ts';
import { createWebSerialAdapter } from './web/webSerial.ts';
import type { PlatformServices, RuntimePlatform } from './types.ts';

const DEFAULT_OPEN_SOURCE_CREDITS =
  'Komponen open-source berlisensi MIT: Chart.js, Capacitor (@capacitor/core, @capacitor/android, @capacitor/filesystem, @capacitor/share), @leeskies/capacitor-usb-serial, dan @capacitor-community/keep-awake.';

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
    // TODO (Tahap 2): plug-in Tauri v2 adapter di sini
    return {
      runtime,
      isNative: false,
      label: 'Web Preview',
      openSourceCredits: DEFAULT_OPEN_SOURCE_CREDITS,
      serial: createWebSerialAdapter(),
      files: createWebFilesAdapter(),
      keepAwake: createWebKeepAwakeAdapter(),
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
