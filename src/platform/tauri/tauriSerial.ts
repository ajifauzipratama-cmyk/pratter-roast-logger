import type {
  PlatformListenerHandle,
  SerialDataEvent,
  SerialDetachedEvent,
  SerialDeviceInfo,
  SerialErrorEvent,
  SerialLineParams,
  SerialPermissionResult,
  SerialPortAdapter,
} from '../types.ts';

interface TauriSerialDataPayload {
  portId: string;
  data: number[];
}

interface TauriSerialErrorPayload {
  portId: string;
  message: string;
}

interface TauriSerialDetachedPayload {
  deviceId: string;
}

async function getInvoke() {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke;
}

async function getListen() {
  const { listen } = await import('@tauri-apps/api/event');
  return listen;
}

/**
 * Tauri v2 desktop serial adapter backed by Rust `serialport` commands.
 * Uses lazy dynamic imports so Node unit tests and Android bundles stay isolated.
 */
export function createTauriSerialAdapter(): SerialPortAdapter {
  return {
    isSupported: true,
    requiresUsbPermission: false,

    async listDevices(): Promise<SerialDeviceInfo[]> {
      const invoke = await getInvoke();
      const devices = await invoke<SerialDeviceInfo[]>('serial_list_devices');
      return Array.isArray(devices) ? devices : [];
    },

    async requestPermission(_deviceId: string): Promise<SerialPermissionResult> {
      // Desktop OS COM/TTY ports do not require an Android-style USB permission prompt.
      return { granted: true };
    },

    async open(options: {
      deviceId: string;
      portNum?: number;
    }): Promise<{ portId: string }> {
      const invoke = await getInvoke();
      return invoke<{ portId: string }>('serial_open', {
        deviceId: options.deviceId,
      });
    },

    async setParameters(portId: string, params: SerialLineParams): Promise<void> {
      const invoke = await getInvoke();
      await invoke<void>('serial_set_parameters', {
        portId,
        params,
      });
    },

    async startReading(portId: string): Promise<void> {
      const invoke = await getInvoke();
      await invoke<void>('serial_start_reading', { portId });
    },

    async stopReading(portId: string): Promise<void> {
      const invoke = await getInvoke();
      await invoke<void>('serial_stop_reading', { portId });
    },

    async write(portId: string, data: Uint8Array): Promise<void> {
      const invoke = await getInvoke();
      await invoke<void>('serial_write', {
        portId,
        data: Array.from(data),
      });
    },

    async close(portId: string): Promise<void> {
      const invoke = await getInvoke();
      await invoke<void>('serial_close', { portId });
    },

    async onData(
      listener: (event: SerialDataEvent) => void,
    ): Promise<PlatformListenerHandle> {
      const listen = await getListen();
      const unlisten = await listen<TauriSerialDataPayload>(
        'serial:data',
        (event) => {
          const payload = event.payload;
          if (!payload || !Array.isArray(payload.data) || payload.data.length === 0) {
            return;
          }
          listener({
            portId: payload.portId,
            data: new Uint8Array(payload.data),
          });
        },
      );
      return {
        async remove(): Promise<void> {
          unlisten();
        },
      };
    },

    async onError(
      listener: (event: SerialErrorEvent) => void,
    ): Promise<PlatformListenerHandle> {
      const listen = await getListen();
      const unlisten = await listen<TauriSerialErrorPayload>(
        'serial:error',
        (event) => {
          if (!event.payload) {
            return;
          }
          listener({
            portId: event.payload.portId,
            message: event.payload.message,
          });
        },
      );
      return {
        async remove(): Promise<void> {
          unlisten();
        },
      };
    },

    async onDetached(
      listener: (event: SerialDetachedEvent) => void,
    ): Promise<PlatformListenerHandle> {
      const listen = await getListen();
      const unlisten = await listen<TauriSerialDetachedPayload>(
        'serial:detached',
        (event) => {
          if (!event.payload) {
            return;
          }
          listener({
            deviceId: event.payload.deviceId,
          });
        },
      );
      return {
        async remove(): Promise<void> {
          unlisten();
        },
      };
    },
  };
}
