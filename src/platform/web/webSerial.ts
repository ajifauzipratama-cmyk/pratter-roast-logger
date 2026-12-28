import type {
  PlatformListenerHandle,
  SerialPermissionResult,
  SerialPortAdapter,
} from '../types.ts';

interface CodedError extends Error {
  code: string;
}

function createUnsupportedError(): CodedError {
  const err = new Error(
    'USB Serial OTG tidak didukung pada platform web.',
  ) as CodedError;
  err.code = 'UNSUPPORTED_PLATFORM';
  return err;
}

function createNoopHandle(): Promise<PlatformListenerHandle> {
  return Promise.resolve({
    async remove(): Promise<void> {
      // No-op listener handle on web preview.
    },
  });
}

export function createWebSerialAdapter(): SerialPortAdapter {
  return {
    isSupported: false,
    requiresUsbPermission: false,

    async listDevices() {
      throw createUnsupportedError();
    },

    async requestPermission(): Promise<SerialPermissionResult> {
      throw createUnsupportedError();
    },

    async open() {
      throw createUnsupportedError();
    },

    async setParameters() {
      throw createUnsupportedError();
    },

    async startReading() {
      throw createUnsupportedError();
    },

    async stopReading() {
      throw createUnsupportedError();
    },

    async write() {
      throw createUnsupportedError();
    },

    async close() {
      throw createUnsupportedError();
    },

    onData() {
      return createNoopHandle();
    },

    onError() {
      return createNoopHandle();
    },

    onDetached() {
      return createNoopHandle();
    },
  };
}
