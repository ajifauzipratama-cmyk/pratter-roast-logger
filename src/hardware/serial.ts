import type { PluginListenerHandle } from '@capacitor/core';
import { UsbSerial } from '@leeskies/capacitor-usb-serial';
import { base64ToBytes, bytesToBase64, toHex } from '../core/binary.ts';
import {
  MODBUS_EXCEPTION_FRAME_LENGTH,
  buildReadRequest,
  expectedResponseLength,
  parseReadResponse,
  rawToTemperature,
  type ParseReadResult,
} from '../core/modbus.ts';
import { formatSerialLine, type ModbusConfig } from '../core/profiles.ts';

export type ConnectionState =
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'POLLING'
  | 'RECONNECTING';

export type LogDirection = 'TX' | 'RX' | 'ERR' | 'SYS';

export interface HexLogEntry {
  timestamp: string;
  direction: LogDirection;
  text: string;
}

export interface DiagnosticCounters {
  tx: number;
  rx: number;
  crcOk: number;
  crcErr: number;
  timeout: number;
  exception: number;
}

export interface TemperatureReading {
  bt: number | null;
  et: number | null;
  btRaw: number | null;
  etRaw: number | null;
  timestamp: Date;
}

export interface SerialClientCallbacks {
  onStateChange?: (state: ConnectionState, deviceId: string | null) => void;
  onReading?: (reading: TemperatureReading) => void;
  onCounters?: (counters: DiagnosticCounters) => void;
  onLog?: (entry: HexLogEntry) => void;
  onError?: (message: string | null) => void;
  onConnectionLost?: (reason: string) => void;
}

interface PendingRequest {
  expectedLength: number;
  timerId: ReturnType<typeof setTimeout>;
  resolve: (frame: Uint8Array) => void;
  reject: (err: Error) => void;
}

class RequestTimeoutError extends Error {
  readonly partialBytes: Uint8Array;

  constructor(timeoutMs: number, partialBytes: Uint8Array) {
    super(`Timeout setelah ${timeoutMs} ms`);
    this.name = 'RequestTimeoutError';
    this.partialBytes = partialBytes;
  }
}

class RequestCancelledError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'RequestCancelledError';
  }
}

const AUTO_RECONNECT_INTERVAL_MS = 2800;

function formatLogTimestamp(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function getErrorText(err: unknown): string {
  if (err && typeof err === 'object') {
    const rec = err as { code?: unknown; message?: unknown };
    const code = typeof rec.code === 'string' ? `[${rec.code}] ` : '';
    const msg =
      typeof rec.message === 'string' ? rec.message : JSON.stringify(err);
    return `${code}${msg}`;
  }
  return String(err);
}

function serialParamsChanged(a: ModbusConfig, b: ModbusConfig): boolean {
  return (
    a.baudRate !== b.baudRate ||
    a.dataBits !== b.dataBits ||
    a.parity !== b.parity ||
    a.stopBits !== b.stopBits
  );
}

export class ModbusSerialClient {
  private config: ModbusConfig;
  private readonly callbacks: SerialClientCallbacks;

  private state: ConnectionState = 'DISCONNECTED';
  private activeDeviceId: string | null = null;
  private lastDeviceId: string | null = null;
  private activePortId: string | null = null;
  private listeners: PluginListenerHandle[] = [];

  private rxBuffer: number[] = [];
  private pending: PendingRequest | null = null;

  private pollTimerId: ReturnType<typeof setTimeout> | null = null;
  private delayTimerId: ReturnType<typeof setTimeout> | null = null;
  private delayReject: ((err: Error) => void) | null = null;

  private pollingActive = false;
  private cycleInFlight = false;
  private sessionToken = 0;
  private consecutiveFailures = 0;
  private errorBannerActive = false;

  // Auto-reconnect state (only active after an established LIVE connection drops)
  private autoReconnectEnabled = false;
  private reconnectTimerId: ReturnType<typeof setTimeout> | null = null;
  private reconnectInFlight = false;
  private disconnectAlerted = false;

  private counters: DiagnosticCounters = {
    tx: 0,
    rx: 0,
    crcOk: 0,
    crcErr: 0,
    timeout: 0,
    exception: 0,
  };

  constructor(initialConfig: ModbusConfig, callbacks: SerialClientCallbacks = {}) {
    this.config = { ...initialConfig };
    this.callbacks = callbacks;
  }

  getState(): ConnectionState {
    return this.state;
  }

  getActiveDeviceId(): string | null {
    return this.activeDeviceId;
  }

  getLastDeviceId(): string | null {
    return this.lastDeviceId;
  }

  getConfig(): ModbusConfig {
    return { ...this.config };
  }

  getCounters(): DiagnosticCounters {
    return { ...this.counters };
  }

  resetCounters(): void {
    this.counters = {
      tx: 0,
      rx: 0,
      crcOk: 0,
      crcErr: 0,
      timeout: 0,
      exception: 0,
    };
    this.emitCounters();
    this.log('SYS', 'Counter diagnostik direset.');
  }

  private setState(next: ConnectionState): void {
    this.state = next;
    this.callbacks.onStateChange?.(next, this.activeDeviceId);
  }

  private emitCounters(): void {
    this.callbacks.onCounters?.({ ...this.counters });
  }

  private notifyError(message: string | null): void {
    if (message === null) {
      if (this.errorBannerActive) {
        this.errorBannerActive = false;
        this.callbacks.onError?.(null);
      }
      return;
    }
    this.errorBannerActive = true;
    this.callbacks.onError?.(message);
  }

  private log(direction: LogDirection, text: string): void {
    this.callbacks.onLog?.({
      timestamp: formatLogTimestamp(),
      direction,
      text,
    });
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimerId !== null) {
      clearTimeout(this.reconnectTimerId);
      this.reconnectTimerId = null;
    }
  }

  private scheduleAutoReconnect(): void {
    this.clearReconnectTimer();
    if (!this.autoReconnectEnabled || this.state !== 'RECONNECTING') {
      return;
    }
    this.reconnectTimerId = setTimeout(() => {
      this.reconnectTimerId = null;
      void this.tryAutoReconnect();
    }, AUTO_RECONNECT_INTERVAL_MS);
  }

  /**
   * Stops background auto-reconnect immediately (e.g. manual Disconnect or switching to MOCK).
   */
  cancelAutoReconnect(): void {
    this.autoReconnectEnabled = false;
    this.disconnectAlerted = false;
    this.clearReconnectTimer();
    if (this.state === 'RECONNECTING') {
      this.notifyError(null);
      this.setState('DISCONNECTED');
      this.log('SYS', 'Auto-reconnect dibatalkan.');
    }
  }

  private async enterReconnecting(reason: string): Promise<void> {
    if (this.state === 'RECONNECTING') {
      return;
    }

    this.sessionToken += 1;
    this.pollingActive = false;
    this.cycleInFlight = false;
    this.consecutiveFailures = 0;

    if (this.pollTimerId !== null) {
      clearTimeout(this.pollTimerId);
      this.pollTimerId = null;
    }
    this.cancelDelay();
    this.cancelPending(reason);
    await this.cleanupHardware();

    if (!this.autoReconnectEnabled) {
      this.setState('DISCONNECTED');
      return;
    }

    this.notifyError(`${reason} Mencoba sambung ulang otomatis...`);
    this.setState('RECONNECTING');
    this.log('ERR', `Koneksi terputus (${reason}) — memasuki mode RECONNECTING.`);

    if (!this.disconnectAlerted) {
      this.disconnectAlerted = true;
      this.callbacks.onConnectionLost?.(reason);
    }

    this.scheduleAutoReconnect();
  }

  /**
   * Background silent reconnect attempt.
   * Uses recursive setTimeout + `reconnectInFlight` guard (never setInterval).
   * NEVER calls requestPermission() here to prevent Android permission popup spam.
   */
  private async tryAutoReconnect(): Promise<void> {
    if (
      !this.autoReconnectEnabled ||
      this.state !== 'RECONNECTING' ||
      this.reconnectInFlight
    ) {
      return;
    }

    this.reconnectInFlight = true;
    try {
      const result = await UsbSerial.listDevices();
      const devices = Array.isArray(result?.devices) ? result.devices : [];
      const target =
        devices.find((d) => d.deviceId === this.lastDeviceId && d.hasPermission) ??
        devices.find((d) => d.hasPermission) ??
        null;

      if (!target) {
        return;
      }

      if (!this.autoReconnectEnabled || this.state !== 'RECONNECTING') {
        return;
      }

      this.log('SYS', `Auto-reconnect mencoba ${target.deviceId}...`);
      const ok = await this.openPortSequence(target.deviceId);
      if (ok && this.activePortId) {
        this.disconnectAlerted = false;
        this.startPolling();
      }
    } catch (err) {
      this.log('SYS', `Auto-reconnect belum berhasil: ${getErrorText(err)}`);
    } finally {
      this.reconnectInFlight = false;
      if (this.autoReconnectEnabled && this.state === 'RECONNECTING') {
        this.scheduleAutoReconnect();
      }
    }
  }

  private cancelDelay(): void {
    if (this.delayTimerId !== null) {
      clearTimeout(this.delayTimerId);
      this.delayTimerId = null;
    }
    if (this.delayReject) {
      const rejectFn = this.delayReject;
      this.delayReject = null;
      rejectFn(new RequestCancelledError('Delay dibatalkan.'));
    }
  }

  private cancellableDelay(ms: number): Promise<void> {
    this.cancelDelay();
    return new Promise<void>((resolve, reject) => {
      this.delayReject = reject;
      this.delayTimerId = setTimeout(() => {
        this.delayTimerId = null;
        this.delayReject = null;
        resolve();
      }, Math.max(0, ms));
    });
  }

  private cancelPending(reason: string): void {
    if (!this.pending) {
      return;
    }
    const pending = this.pending;
    this.pending = null;
    clearTimeout(pending.timerId);
    pending.reject(new RequestCancelledError(reason));
  }

  private handleIncomingData(data: string): void {
    if (!data) {
      return;
    }

    let chunk: Uint8Array;
    try {
      chunk = base64ToBytes(data);
    } catch (err) {
      this.log('ERR', `Gagal decode base64 RX: ${getErrorText(err)}`);
      return;
    }

    if (chunk.length === 0) {
      return;
    }

    if (!this.pending) {
      this.log('SYS', `RX (tanpa request aktif, ${chunk.length}B): ${toHex(chunk)}`);
      return;
    }

    for (let i = 0; i < chunk.length; i += 1) {
      this.rxBuffer.push(chunk[i]);
    }

    // Check buffer length >= 2 before reading exception bit (buf[1] & 0x80)
    const isException =
      this.rxBuffer.length >= 2 && (this.rxBuffer[1] & 0x80) !== 0;
    const targetLen = isException
      ? MODBUS_EXCEPTION_FRAME_LENGTH
      : this.pending.expectedLength;

    if (this.rxBuffer.length >= targetLen) {
      const frame = Uint8Array.from(this.rxBuffer.slice(0, targetLen));
      this.rxBuffer = [];
      const pending = this.pending;
      this.pending = null;
      clearTimeout(pending.timerId);
      pending.resolve(frame);
    }
  }

  private async attachListeners(portId: string, deviceId: string): Promise<void> {
    await this.removeListeners();

    const dataHandle = await UsbSerial.addListener('data', (event) => {
      if (event.portId !== this.activePortId) {
        return;
      }
      this.handleIncomingData(event.data);
    });

    const errorHandle = await UsbSerial.addListener('error', (event) => {
      if (event.portId !== this.activePortId) {
        return;
      }
      const msg = `Serial error (port=${portId}): ${event.message}`;
      this.log('ERR', msg);
      if (this.autoReconnectEnabled) {
        void this.enterReconnecting(msg);
      } else {
        this.notifyError(msg);
        void this.disconnect('Serial error', true);
      }
    });

    const detachedHandle = await UsbSerial.addListener('detached', (event) => {
      if (event.deviceId !== this.activeDeviceId) {
        return;
      }
      const msg = `Perangkat USB dicabut (deviceId=${deviceId}).`;
      this.log('ERR', msg);
      if (this.autoReconnectEnabled) {
        void this.enterReconnecting(msg);
      } else {
        this.notifyError(msg);
        void this.disconnect('Perangkat USB dicabut', true);
      }
    });

    this.listeners = [dataHandle, errorHandle, detachedHandle];
  }

  private async removeListeners(): Promise<void> {
    const current = this.listeners;
    this.listeners = [];
    for (const handle of current) {
      try {
        await handle.remove();
      } catch {
        // Ignore cleanup errors on already-removed listeners.
      }
    }
  }

  private async applySerialParameters(portId: string, cfg: ModbusConfig): Promise<void> {
    await UsbSerial.setParameters({
      portId,
      baudRate: cfg.baudRate,
      dataBits: cfg.dataBits,
      stopBits: cfg.stopBits,
      parity: cfg.parity,
    });
  }

  private async openPortSequence(deviceId: string): Promise<boolean> {
    this.sessionToken += 1;
    const token = this.sessionToken;
    this.consecutiveFailures = 0;
    this.lastDeviceId = deviceId;

    const { portId } = await UsbSerial.open({ deviceId, portNum: 0 });
    if (token !== this.sessionToken) {
      await UsbSerial.close({ portId }).catch(() => undefined);
      return false;
    }

    this.activeDeviceId = deviceId;
    this.activePortId = portId;

    await this.applySerialParameters(portId, this.config);
    if (token !== this.sessionToken) {
      await this.cleanupHardware();
      return false;
    }

    await this.attachListeners(portId, deviceId);
    if (token !== this.sessionToken) {
      await this.cleanupHardware();
      return false;
    }

    await UsbSerial.startReading({ portId });
    if (token !== this.sessionToken) {
      await this.cleanupHardware();
      return false;
    }

    this.rxBuffer = [];
    this.autoReconnectEnabled = true;
    this.disconnectAlerted = false;
    this.notifyError(null);
    this.setState('CONNECTED');
    this.log(
      'SYS',
      `Terhubung: portId=${portId} | ${formatSerialLine(this.config)}`,
    );
    return true;
  }

  async connect(deviceId: string): Promise<void> {
    this.clearReconnectTimer();
    if (this.state !== 'DISCONNECTED' && this.state !== 'RECONNECTING') {
      await this.disconnect('Reconnect diminta', true);
    }

    this.setState('CONNECTING');
    this.log('SYS', `Membuka port USB ${deviceId} (portNum=0)...`);

    try {
      await this.openPortSequence(deviceId);
    } catch (err) {
      const msg = `Gagal connect: ${getErrorText(err)}`;
      this.log('ERR', msg);
      this.notifyError(msg);
      await this.cleanupHardware();
      // Initial connect failure MUST stay DISCONNECTED (never enter RECONNECTING).
      this.autoReconnectEnabled = false;
      this.setState('DISCONNECTED');
      throw err;
    }
  }

  /**
   * Manual 1-tap reconnect triggered by the user ("Sambung Ulang").
   * Cancels queued background retry timers and requests USB permission once if needed.
   */
  async reconnect(fallbackDeviceId?: string, resumePolling = true): Promise<void> {
    this.clearReconnectTimer();

    let targetId: string | null = null;
    try {
      const result = await UsbSerial.listDevices();
      const devices = Array.isArray(result?.devices) ? result.devices : [];
      const preferredId = this.activeDeviceId ?? this.lastDeviceId ?? fallbackDeviceId ?? null;
      const chosen =
        (preferredId ? devices.find((d) => d.deviceId === preferredId) : undefined) ??
        devices.find((d) => d.hasPermission) ??
        devices[0] ??
        null;

      if (!chosen) {
        const msg = 'Tidak ada perangkat USB terdeteksi untuk Sambung Ulang.';
        this.log('ERR', msg);
        this.notifyError(msg);
        throw new Error(msg);
      }

      if (!chosen.hasPermission) {
        this.log('SYS', `Meminta izin USB untuk ${chosen.deviceId}...`);
        const perm = await UsbSerial.requestPermission({ deviceId: chosen.deviceId });
        if (!perm.granted) {
          const msg = 'Izin USB ditolak oleh pengguna.';
          this.log('ERR', msg);
          this.notifyError(msg);
          throw new Error(msg);
        }
      }

      targetId = chosen.deviceId;
    } catch (err) {
      const msg = `Sambung ulang gagal: ${getErrorText(err)}`;
      this.log('ERR', msg);
      this.notifyError(msg);
      if (this.autoReconnectEnabled && this.state === 'RECONNECTING') {
        this.scheduleAutoReconnect();
      }
      throw err;
    }

    this.log('SYS', `Mencoba Sambung Ulang ke ${targetId}...`);
    await this.connect(targetId);
    if (resumePolling && this.activePortId) {
      this.startPolling();
    }
  }

  private async cleanupHardware(): Promise<void> {
    const portId = this.activePortId;
    this.activePortId = null;
    this.activeDeviceId = null;
    this.rxBuffer = [];

    await this.removeListeners();

    if (portId) {
      try {
        await UsbSerial.stopReading({ portId });
      } catch {
        // Ignore if stream already stopped.
      }
      try {
        await UsbSerial.close({ portId });
      } catch {
        // Ignore if port already closed or detached.
      }
    }
  }

  async disconnect(reason = 'Manual disconnect', preserveError = false): Promise<void> {
    const wasActive =
      this.state !== 'DISCONNECTED' ||
      this.activePortId !== null ||
      this.pollingActive;

    this.autoReconnectEnabled = false;
    this.disconnectAlerted = false;
    this.clearReconnectTimer();

    this.sessionToken += 1;
    this.pollingActive = false;
    this.cycleInFlight = false;

    if (this.pollTimerId !== null) {
      clearTimeout(this.pollTimerId);
      this.pollTimerId = null;
    }

    this.cancelDelay();
    this.cancelPending(reason);

    await this.cleanupHardware();
    if (!preserveError) {
      this.notifyError(null);
    }
    this.setState('DISCONNECTED');

    if (wasActive) {
      this.log('SYS', `Terputus (${reason}).`);
    }
  }

  startPolling(): void {
    if (!this.activePortId) {
      this.log('ERR', 'Tidak bisa mulai polling: port belum terhubung.');
      return;
    }
    if (this.pollingActive) {
      return;
    }

    this.autoReconnectEnabled = true;
    this.disconnectAlerted = false;
    this.consecutiveFailures = 0;
    this.pollingActive = true;
    this.setState('POLLING');
    this.log(
      'SYS',
      `Polling dimulai (${this.config.pollIntervalMs} ms, timeout ${this.config.timeoutMs} ms, ${
        this.config.enableEt
          ? `BT ID=${this.config.btSlaveId}:@${this.config.btRegister} | ET ID=${this.config.etSlaveId}:@${this.config.etRegister}`
          : `BT Only ID=${this.config.btSlaveId}:@${this.config.btRegister}`
      }).`,
    );

    const token = this.sessionToken;
    void this.runPollCycle(token);
  }

  stopPolling(): void {
    if (!this.pollingActive && this.pollTimerId === null) {
      return;
    }

    this.pollingActive = false;
    if (this.pollTimerId !== null) {
      clearTimeout(this.pollTimerId);
      this.pollTimerId = null;
    }
    this.cancelDelay();
    this.cancelPending('Polling dihentikan');

    if (this.activePortId) {
      this.setState('CONNECTED');
    } else {
      this.setState('DISCONNECTED');
    }
    this.log('SYS', 'Polling dihentikan.');
  }

  async updateConfig(nextConfig: ModbusConfig): Promise<void> {
    const prev = this.config;
    this.config = { ...nextConfig };

    if (!this.activePortId || !this.activeDeviceId) {
      return;
    }

    const needsSerialUpdate = serialParamsChanged(prev, nextConfig);
    if (!needsSerialUpdate) {
      this.log(
        'SYS',
        `Konfigurasi diperbarui (${
          nextConfig.enableEt
            ? `BT ID=${nextConfig.btSlaveId}:@${nextConfig.btRegister} | ET ID=${nextConfig.etSlaveId}:@${nextConfig.etRegister}`
            : `BT Only ID=${nextConfig.btSlaveId}:@${nextConfig.btRegister}`
        }, FC0${nextConfig.fc}).`,
      );
      return;
    }

    const deviceId = this.activeDeviceId;
    const portId = this.activePortId;
    const wasPolling = this.pollingActive;

    this.log(
      'SYS',
      `Menerapkan ulang parameter serial: ${formatSerialLine(nextConfig)}...`,
    );

    if (wasPolling) {
      this.stopPolling();
    }

    try {
      await UsbSerial.stopReading({ portId });
      await this.applySerialParameters(portId, nextConfig);
      this.rxBuffer = [];
      await UsbSerial.startReading({ portId });
      this.log('SYS', `Parameter serial aktif: ${formatSerialLine(nextConfig)}`);
      if (wasPolling) {
        this.startPolling();
      }
    } catch (err) {
      this.log(
        'ERR',
        `Re-apply parameter gagal (${getErrorText(err)}), mencoba reconnect...`,
      );
      await this.connect(deviceId);
      if (wasPolling && this.activePortId) {
        this.startPolling();
      }
    }
  }

  private async transact(
    label: string,
    slaveId: number,
    registerAddress: number,
    quantity: 1 | 2,
    cfg: ModbusConfig,
    token: number,
  ): Promise<ParseReadResult | null> {
    if (!this.activePortId || token !== this.sessionToken) {
      return null;
    }

    const request = buildReadRequest(slaveId, cfg.fc, registerAddress, quantity);
    const expectedLen = expectedResponseLength(quantity);

    // Flush stale bytes before each request (half-duplex safety).
    this.rxBuffer = [];

    const responsePromise = new Promise<Uint8Array>((resolve, reject) => {
      const timerId = setTimeout(() => {
        if (this.pending?.timerId === timerId) {
          this.pending = null;
        }
        const partial = Uint8Array.from(this.rxBuffer);
        this.rxBuffer = [];
        reject(new RequestTimeoutError(cfg.timeoutMs, partial));
      }, cfg.timeoutMs);

      this.pending = {
        expectedLength: expectedLen,
        timerId,
        resolve,
        reject,
      };
    });

    this.counters.tx += 1;
    this.emitCounters();
    this.log(
      'TX',
      `${label} [ID=${slaveId} FC0${cfg.fc} @${registerAddress} x${quantity}]: ${toHex(request)}`,
    );

    try {
      await UsbSerial.write({
        portId: this.activePortId,
        data: bytesToBase64(request),
      });
    } catch (err) {
      this.cancelPending('Gagal TX');
      this.log('ERR', `TX gagal (${label} [ID=${slaveId}]): ${getErrorText(err)}`);
      return null;
    }

    let rxFrame: Uint8Array;
    try {
      rxFrame = await responsePromise;
    } catch (err) {
      if (err instanceof RequestCancelledError) {
        return null;
      }
      if (err instanceof RequestTimeoutError) {
        this.counters.timeout += 1;
        this.emitCounters();
        const partialNote =
          err.partialBytes.length > 0
            ? ` | partial (${err.partialBytes.length}B): ${toHex(err.partialBytes)}`
            : '';
        this.log('ERR', `TIMEOUT ${label} [ID=${slaveId}] (${cfg.timeoutMs} ms)${partialNote}`);
        return null;
      }
      this.log('ERR', `RX error (${label} [ID=${slaveId}]): ${getErrorText(err)}`);
      return null;
    }

    this.counters.rx += 1;
    const parsed = parseReadResponse(
      rxFrame,
      slaveId,
      cfg.fc,
      quantity,
      cfg.signed,
    );

    if (parsed.ok) {
      this.counters.crcOk += 1;
      this.emitCounters();
      this.log('RX', `${label} [ID=${slaveId}] OK: ${toHex(rxFrame)}`);
    } else if (parsed.errorType === 'exception') {
      this.counters.exception += 1;
      this.emitCounters();
      this.log('ERR', `${label} [ID=${slaveId}] ${parsed.message}: ${toHex(rxFrame)}`);
    } else {
      this.counters.crcErr += 1;
      this.emitCounters();
      this.log('ERR', `${label} [ID=${slaveId}] ${parsed.message}: ${toHex(rxFrame)}`);
    }

    return parsed;
  }

  private async runPollCycle(token: number): Promise<void> {
    if (
      !this.pollingActive ||
      !this.activePortId ||
      token !== this.sessionToken ||
      this.cycleInFlight
    ) {
      return;
    }

    this.cycleInFlight = true;
    const cycleStartedAt = Date.now();
    const cfg = this.config;

    try {
      let btRaw: number | null = null;
      let etRaw: number | null = null;
      let gotAnyValid = false;
      let etTransacted = false;

      if (!cfg.enableEt) {
        // Single-sensor BT Only mode: skip ET completely so no timeout wastes cycle time.
        const btRes = await this.transact(
          'BT',
          cfg.btSlaveId,
          cfg.btRegister,
          1,
          cfg,
          token,
        );
        if (btRes && btRes.ok) {
          btRaw = btRes.registers[0] ?? null;
          gotAnyValid = true;
        }
      } else {
        const canBatch =
          cfg.btSlaveId === cfg.etSlaveId &&
          Math.abs(cfg.etRegister - cfg.btRegister) === 1;

        if (canBatch) {
          const startAddr = Math.min(cfg.btRegister, cfg.etRegister);
          const res = await this.transact(
            'BT+ET',
            cfg.btSlaveId,
            startAddr,
            2,
            cfg,
            token,
          );
          if (res && res.ok) {
            gotAnyValid = true;
            if (cfg.btRegister < cfg.etRegister) {
              btRaw = res.registers[0] ?? null;
              etRaw = res.registers[1] ?? null;
            } else {
              etRaw = res.registers[0] ?? null;
              btRaw = res.registers[1] ?? null;
            }
          }
        } else {
          const btRes = await this.transact(
            'BT',
            cfg.btSlaveId,
            cfg.btRegister,
            1,
            cfg,
            token,
          );
          if (btRes && btRes.ok) {
            btRaw = btRes.registers[0] ?? null;
            gotAnyValid = true;
          }

          if (!this.pollingActive || !this.activePortId || token !== this.sessionToken) {
            return;
          }

          try {
            await this.cancellableDelay(Math.max(30, cfg.turnaroundDelayMs));
          } catch {
            return;
          }

          // Re-check polling/connection state immediately after turnaround wait
          if (!this.pollingActive || !this.activePortId || token !== this.sessionToken) {
            return;
          }

          etTransacted = true;
          const etRes = await this.transact(
            'ET',
            cfg.etSlaveId,
            cfg.etRegister,
            1,
            cfg,
            token,
          );
          if (etRes && etRes.ok) {
            etRaw = etRes.registers[0] ?? null;
            gotAnyValid = true;
          } else if (btRaw !== null && this.pollingActive && token === this.sessionToken) {
            // Partial-failure isolation: valid BT keeps polling healthy (no disconnect/reconnect).
            this.log(
              'SYS',
              `ET [ID=${cfg.etSlaveId}] gagal/timeout — pembacaan BT [ID=${cfg.btSlaveId}] tetap dilanjutkan (et=null).`,
            );
          }
        }
      }

      if (gotAnyValid && token === this.sessionToken && this.pollingActive) {
        this.consecutiveFailures = 0;
        this.disconnectAlerted = false;
        this.notifyError(null);
        // Never emit 0°C on failure — only emit verified valid readings here.
        this.callbacks.onReading?.({
          bt: btRaw !== null ? rawToTemperature(btRaw, cfg.divider) : null,
          et:
            cfg.enableEt && etRaw !== null
              ? rawToTemperature(etRaw, cfg.divider)
              : null,
          btRaw,
          etRaw: cfg.enableEt ? etRaw : null,
          timestamp: new Date(),
        });
      } else if (token === this.sessionToken && this.pollingActive) {
        this.consecutiveFailures += 1;
        if (this.consecutiveFailures >= 3) {
          void this.enterReconnecting(
            `Komunikasi Modbus terputus (${this.consecutiveFailures} siklus gagal beruntun).`,
          );
          return;
        }
      }

      if (this.pollingActive && this.activePortId && token === this.sessionToken) {
        const elapsed = Date.now() - cycleStartedAt;
        // Ensure >= 30ms quiet gap before next BT poll when ET just finished/timed out on RS485.
        const minNextGapMs = etTransacted
          ? Math.max(30, cfg.turnaroundDelayMs)
          : 50;
        const waitMs = Math.max(minNextGapMs, cfg.pollIntervalMs - elapsed);
        this.pollTimerId = setTimeout(() => {
          this.pollTimerId = null;
          void this.runPollCycle(token);
        }, waitMs);
      }
    } catch (err) {
      this.log('ERR', `Siklus polling error: ${getErrorText(err)}`);
      if (this.pollingActive && this.activePortId && token === this.sessionToken) {
        const elapsed = Date.now() - cycleStartedAt;
        const waitMs = Math.max(50, cfg.pollIntervalMs - elapsed);
        this.pollTimerId = setTimeout(() => {
          this.pollTimerId = null;
          void this.runPollCycle(token);
        }, waitMs);
      }
    } finally {
      this.cycleInFlight = false;
    }
  }
}
