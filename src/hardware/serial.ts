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
  | 'POLLING';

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
      this.notifyError(msg);
      void this.disconnect('Serial error', true);
    });

    const detachedHandle = await UsbSerial.addListener('detached', (event) => {
      if (event.deviceId !== this.activeDeviceId) {
        return;
      }
      const msg = `Perangkat USB dicabut (deviceId=${deviceId}).`;
      this.log('ERR', msg);
      this.notifyError(msg);
      void this.disconnect('Perangkat USB dicabut', true);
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

  async connect(deviceId: string): Promise<void> {
    if (this.state !== 'DISCONNECTED') {
      await this.disconnect('Reconnect diminta', true);
    }

    this.sessionToken += 1;
    const token = this.sessionToken;
    this.consecutiveFailures = 0;
    this.lastDeviceId = deviceId;
    this.setState('CONNECTING');
    this.log('SYS', `Membuka port USB ${deviceId} (portNum=0)...`);

    try {
      const { portId } = await UsbSerial.open({ deviceId, portNum: 0 });
      if (token !== this.sessionToken) {
        await UsbSerial.close({ portId }).catch(() => undefined);
        return;
      }

      this.activeDeviceId = deviceId;
      this.activePortId = portId;

      await this.applySerialParameters(portId, this.config);
      if (token !== this.sessionToken) {
        await this.disconnect('Connect dibatalkan', true);
        return;
      }

      await this.attachListeners(portId, deviceId);
      if (token !== this.sessionToken) {
        await this.disconnect('Connect dibatalkan', true);
        return;
      }

      await UsbSerial.startReading({ portId });
      if (token !== this.sessionToken) {
        await this.disconnect('Connect dibatalkan', true);
        return;
      }

      this.rxBuffer = [];
      this.notifyError(null);
      this.setState('CONNECTED');
      this.log(
        'SYS',
        `Terhubung: portId=${portId} | ${formatSerialLine(this.config)}`,
      );
    } catch (err) {
      const msg = `Gagal connect: ${getErrorText(err)}`;
      this.log('ERR', msg);
      this.notifyError(msg);
      await this.cleanupHardware();
      this.setState('DISCONNECTED');
      throw err;
    }
  }

  /**
   * Reconnects to the active/last known USB device (or first permitted adapter)
   * without resetting the active roast session or chart data.
   */
  async reconnect(fallbackDeviceId?: string, resumePolling = true): Promise<void> {
    let targetId = this.activeDeviceId ?? this.lastDeviceId ?? fallbackDeviceId ?? null;

    if (!targetId) {
      try {
        const result = await UsbSerial.listDevices();
        const permitted = result.devices.find((d) => d.hasPermission);
        if (permitted) {
          targetId = permitted.deviceId;
        }
      } catch (err) {
        const msg = `Reconnect gagal memindai USB: ${getErrorText(err)}`;
        this.log('ERR', msg);
        this.notifyError(msg);
        throw err;
      }
    }

    if (!targetId) {
      const msg = 'Tidak ada perangkat USB berizin untuk Reconnect.';
      this.log('ERR', msg);
      this.notifyError(msg);
      throw new Error(msg);
    }

    this.log('SYS', `Mencoba Reconnect ke ${targetId}...`);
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

    this.consecutiveFailures = 0;
    this.pollingActive = true;
    this.setState('POLLING');
    this.log(
      'SYS',
      `Polling dimulai (${this.config.pollIntervalMs} ms, timeout ${this.config.timeoutMs} ms, ${this.config.enableEt ? 'BT+ET' : 'BT Only'}).`,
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
        `Konfigurasi diperbarui (${nextConfig.enableEt ? 'BT+ET' : 'BT Only'}, BT S${nextConfig.btSlaveId}:@${nextConfig.btRegister}, FC0${nextConfig.fc}).`,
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
      `${label} [S${slaveId} FC0${cfg.fc} @${registerAddress} x${quantity}]: ${toHex(request)}`,
    );

    try {
      await UsbSerial.write({
        portId: this.activePortId,
        data: bytesToBase64(request),
      });
    } catch (err) {
      this.cancelPending('Gagal TX');
      this.log('ERR', `TX gagal (${label}): ${getErrorText(err)}`);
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
        this.log('ERR', `TIMEOUT ${label} (${cfg.timeoutMs} ms)${partialNote}`);
        return null;
      }
      this.log('ERR', `RX error (${label}): ${getErrorText(err)}`);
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
      this.log('RX', `${label} OK: ${toHex(rxFrame)}`);
    } else if (parsed.errorType === 'exception') {
      this.counters.exception += 1;
      this.emitCounters();
      this.log('ERR', `${label} ${parsed.message}: ${toHex(rxFrame)}`);
    } else {
      this.counters.crcErr += 1;
      this.emitCounters();
      this.log('ERR', `${label} ${parsed.message}: ${toHex(rxFrame)}`);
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

          if (!this.pollingActive || token !== this.sessionToken) {
            return;
          }

          try {
            await this.cancellableDelay(cfg.turnaroundDelayMs);
          } catch {
            return;
          }

          if (!this.pollingActive || token !== this.sessionToken) {
            return;
          }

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
          }
        }
      }

      if (gotAnyValid && token === this.sessionToken && this.pollingActive) {
        this.consecutiveFailures = 0;
        this.notifyError(null);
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
          this.notifyError(
            `Komunikasi Modbus bermasalah (${this.consecutiveFailures} siklus gagal beruntun). Cek kabel RS485 atau klik Reconnect.`,
          );
        }
      }
    } catch (err) {
      this.log('ERR', `Siklus polling error: ${getErrorText(err)}`);
    } finally {
      this.cycleInFlight = false;
    }

    if (this.pollingActive && this.activePortId && token === this.sessionToken) {
      const elapsed = Date.now() - cycleStartedAt;
      const waitMs = Math.max(50, cfg.pollIntervalMs - elapsed);
      this.pollTimerId = setTimeout(() => {
        this.pollTimerId = null;
        void this.runPollCycle(token);
      }, waitMs);
    }
  }
}
