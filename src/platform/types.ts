export type RuntimePlatform = 'android' | 'desktop' | 'web';

export interface PlatformListenerHandle {
  remove(): Promise<void>;
}

export interface SerialDeviceInfo {
  deviceId: string;
  deviceName: string;
  vendorId: number | null;
  productId: number | null;
  serialNumber: string | null;
  driverType: string;
  portCount: number;
  hasPermission: boolean;
}

export interface SerialLineParams {
  baudRate: number;
  dataBits: 5 | 6 | 7 | 8;
  stopBits: 1 | 1.5 | 2;
  parity: 'none' | 'odd' | 'even' | 'mark' | 'space';
}

export interface SerialDataEvent {
  portId: string;
  data: Uint8Array;
}

export interface SerialErrorEvent {
  portId: string;
  message: string;
}

export interface SerialDetachedEvent {
  deviceId: string;
}

export interface SerialPermissionResult {
  granted: boolean;
  coalesced?: boolean;
}

export interface SerialPortAdapter {
  readonly isSupported: boolean;
  readonly requiresUsbPermission: boolean;
  listDevices(): Promise<SerialDeviceInfo[]>;
  requestPermission(deviceId: string): Promise<SerialPermissionResult>;
  open(options: { deviceId: string; portNum?: number }): Promise<{ portId: string }>;
  setParameters(portId: string, params: SerialLineParams): Promise<void>;
  startReading(portId: string): Promise<void>;
  stopReading(portId: string): Promise<void>;
  write(portId: string, data: Uint8Array): Promise<void>;
  close(portId: string): Promise<void>;
  onData(
    listener: (event: SerialDataEvent) => void,
  ): Promise<PlatformListenerHandle>;
  onError(
    listener: (event: SerialErrorEvent) => void,
  ): Promise<PlatformListenerHandle>;
  onDetached(
    listener: (event: SerialDetachedEvent) => void,
  ): Promise<PlatformListenerHandle>;
}

export type ExportFileStatus = 'shared' | 'saved' | 'downloaded' | 'cancelled';

export interface ExportFileRequest {
  filename: string;
  content: string;
  mimeType: string;
  isBase64?: boolean;
  title?: string;
}

export interface ExportFileResult {
  status: ExportFileStatus;
  filename: string;
  path?: string;
}

export interface FileExportAdapter {
  readonly supportsNativeShare: boolean;
  exportFile(params: ExportFileRequest): Promise<ExportFileResult>;
}

export interface KeepAwakeAdapter {
  keepAwake(): Promise<void>;
  allowSleep(): Promise<void>;
  isSupported(): Promise<boolean>;
}

export interface PlatformServices {
  readonly runtime: RuntimePlatform;
  readonly isNative: boolean;
  readonly label: string;
  readonly openSourceCredits: string;
  readonly serial: SerialPortAdapter;
  readonly files: FileExportAdapter;
  readonly keepAwake: KeepAwakeAdapter;
}
