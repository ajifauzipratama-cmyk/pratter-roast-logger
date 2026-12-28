import { UsbSerial } from '@leeskies/capacitor-usb-serial';
import { base64ToBytes, bytesToBase64 } from '../../core/binary.ts';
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

export function createCapacitorSerialAdapter(): SerialPortAdapter {
  return {
    isSupported: true,
    requiresUsbPermission: true,

    async listDevices(): Promise<SerialDeviceInfo[]> {
      const result = await UsbSerial.listDevices();
      const devices = Array.isArray(result?.devices) ? result.devices : [];
      return devices.map((d) => ({
        deviceId: d.deviceId,
        deviceName: d.deviceName,
        vendorId: d.vendorId,
        productId: d.productId,
        serialNumber: d.serialNumber,
        driverType: d.driverType,
        portCount: d.portCount,
        hasPermission: d.hasPermission,
      }));
    },

    async requestPermission(deviceId: string): Promise<SerialPermissionResult> {
      return UsbSerial.requestPermission({ deviceId });
    },

    async open(options: {
      deviceId: string;
      portNum?: number;
    }): Promise<{ portId: string }> {
      return UsbSerial.open({
        deviceId: options.deviceId,
        portNum: options.portNum ?? 0,
      });
    },

    async setParameters(portId: string, params: SerialLineParams): Promise<void> {
      await UsbSerial.setParameters({
        portId,
        baudRate: params.baudRate,
        dataBits: params.dataBits,
        stopBits: params.stopBits,
        parity: params.parity,
      });
    },

    async startReading(portId: string): Promise<void> {
      await UsbSerial.startReading({ portId });
    },

    async stopReading(portId: string): Promise<void> {
      await UsbSerial.stopReading({ portId });
    },

    async write(portId: string, data: Uint8Array): Promise<void> {
      await UsbSerial.write({
        portId,
        data: bytesToBase64(data),
      });
    },

    async close(portId: string): Promise<void> {
      await UsbSerial.close({ portId });
    },

    async onData(
      listener: (event: SerialDataEvent) => void,
    ): Promise<PlatformListenerHandle> {
      const handle = await UsbSerial.addListener('data', (ev) => {
        if (!ev.data) {
          return;
        }
        let chunk: Uint8Array;
        try {
          chunk = base64ToBytes(ev.data);
        } catch (err) {
          console.warn('Gagal decode base64 RX:', err);
          return;
        }
        if (chunk.length === 0) {
          return;
        }
        listener({ portId: ev.portId, data: chunk });
      });
      return handle;
    },

    async onError(
      listener: (event: SerialErrorEvent) => void,
    ): Promise<PlatformListenerHandle> {
      const handle = await UsbSerial.addListener('error', (ev) => {
        listener({ portId: ev.portId, message: ev.message });
      });
      return handle;
    },

    async onDetached(
      listener: (event: SerialDetachedEvent) => void,
    ): Promise<PlatformListenerHandle> {
      const handle = await UsbSerial.addListener('detached', (ev) => {
        listener({ deviceId: ev.deviceId });
      });
      return handle;
    },
  };
}
