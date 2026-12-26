import type { ModbusConfig } from '../core/profiles.ts';
import type {
  ConnectionState,
  DiagnosticCounters,
  SerialClientCallbacks,
} from './serial.ts';

export type MockSpeed = 1 | 5 | 10;

interface CurveNode {
  t: number;
  bt: number;
  slope: number; // °C per second
}

// Smooth cubic Hermite nodes matching ~10-11 minute realistic coffee roast profile:
// Charge ~205°C -> TP ~102°C (1:20) -> DE ~150°C (4:30) -> FC ~195°C (8:00) -> Drop ~209°C (10:00)
const ROAST_CURVE_NODES: readonly CurveNode[] = [
  { t: 0, bt: 205.0, slope: -2.4 },
  { t: 80, bt: 102.0, slope: 0.0 },
  { t: 150, bt: 118.5, slope: 0.275 },
  { t: 270, bt: 150.0, slope: 0.225 },
  { t: 390, bt: 176.5, slope: 0.21 },
  { t: 480, bt: 195.0, slope: 0.145 },
  { t: 540, bt: 202.8, slope: 0.115 },
  { t: 600, bt: 209.0, slope: 0.095 },
  { t: 660, bt: 214.2, slope: 0.08 },
];

function evalHermite(t: number, n0: CurveNode, n1: CurveNode): number {
  const h = n1.t - n0.t;
  const u = (t - n0.t) / h;
  const u2 = u * u;
  const u3 = u2 * u;

  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;

  return h00 * n0.bt + h10 * h * n0.slope + h01 * n1.bt + h11 * h * n1.slope;
}

function sampleRoastCurveBt(sec: number): number {
  if (sec <= 0) {
    return ROAST_CURVE_NODES[0].bt;
  }
  const last = ROAST_CURVE_NODES[ROAST_CURVE_NODES.length - 1];
  if (sec >= last.t) {
    return last.bt + (sec - last.t) * last.slope;
  }

  for (let i = 0; i < ROAST_CURVE_NODES.length - 1; i += 1) {
    const n0 = ROAST_CURVE_NODES[i];
    const n1 = ROAST_CURVE_NODES[i + 1];
    if (sec >= n0.t && sec <= n1.t) {
      return evalHermite(sec, n0, n1);
    }
  }
  return last.bt;
}

function formatLogTimestamp(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export class MockSerialClient {
  private config: ModbusConfig;
  private readonly callbacks: SerialClientCallbacks;

  private state: ConnectionState = 'DISCONNECTED';
  private speed: MockSpeed = 1;
  private timerId: ReturnType<typeof setTimeout> | null = null;
  private pollingActive = false;

  private simClockMs: number = Date.now();
  private preheatTick = 0;
  private roasting = false;
  private simRoastSec = 0;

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

  getSpeed(): MockSpeed {
    return this.speed;
  }

  setSpeed(nextSpeed: MockSpeed): void {
    this.speed = nextSpeed;
    this.log('SYS', `Kecepatan simulasi diubah ke ${nextSpeed}x.`);
    if (this.pollingActive) {
      this.scheduleNextTick();
    }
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
    this.callbacks.onCounters?.({ ...this.counters });
  }

  updateConfig(nextConfig: ModbusConfig): void {
    this.config = { ...nextConfig };
  }

  startRoast(): void {
    this.roasting = true;
    this.simRoastSec = 0;
    this.log('SYS', 'MOCK: Kurva sangrai dimulai dari Charge (~205 °C).');
  }

  resetToPreheat(): void {
    this.roasting = false;
    this.simRoastSec = 0;
    this.preheatTick = 0;
    this.log('SYS', 'MOCK: Kembali ke suhu preheat (~205 °C).');
  }

  private setState(next: ConnectionState): void {
    this.state = next;
    this.callbacks.onStateChange?.(next, next === 'DISCONNECTED' ? null : 'mock-pratter');
  }

  private log(direction: 'TX' | 'RX' | 'ERR' | 'SYS', text: string): void {
    this.callbacks.onLog?.({
      timestamp: formatLogTimestamp(),
      direction,
      text,
    });
  }

  connect(): Promise<void> {
    this.simClockMs = Date.now();
    this.setState('CONNECTED');
    this.callbacks.onError?.(null);
    this.log('SYS', `MOCK simulator terhubung (speed ${this.speed}x).`);
    return Promise.resolve();
  }

  disconnect(): Promise<void> {
    this.stopPolling();
    this.roasting = false;
    this.simRoastSec = 0;
    this.setState('DISCONNECTED');
    this.callbacks.onError?.(null);
    this.log('SYS', 'MOCK simulator terputus.');
    return Promise.resolve();
  }

  startPolling(): void {
    if (this.pollingActive) {
      return;
    }
    if (this.state === 'DISCONNECTED') {
      this.simClockMs = Date.now();
    }
    this.pollingActive = true;
    this.setState('POLLING');
    this.callbacks.onError?.(null);
    this.emitSample();
    this.scheduleNextTick();
  }

  stopPolling(): void {
    this.pollingActive = false;
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (this.state === 'POLLING') {
      this.setState('CONNECTED');
    }
  }

  private scheduleNextTick(): void {
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (!this.pollingActive) {
      return;
    }
    const intervalMs = Math.max(50, Math.round(1000 / this.speed));
    this.timerId = setTimeout(() => {
      this.timerId = null;
      if (!this.pollingActive) {
        return;
      }
      this.emitSample();
      this.scheduleNextTick();
    }, intervalMs);
  }

  private emitSample(): void {
    this.simClockMs += 1000;

    let bt: number;
    let et: number | null = null;

    if (!this.roasting) {
      // Hold steadily around ~205.0 °C preheat until CHARGE is pressed.
      const wave = Math.sin(this.preheatTick * 0.25) * 0.25;
      const noise = (Math.random() - 0.5) * 0.16;
      bt = 205.0 + wave + noise;
      this.preheatTick += 1;
      if (this.config.enableEt) {
        et = bt + 36.0 + Math.cos(this.preheatTick * 0.2) * 0.6;
      }
    } else {
      const baseBt = sampleRoastCurveBt(this.simRoastSec);
      const noise = (Math.random() - 0.5) * 0.18;
      bt = baseBt + noise;
      if (this.config.enableEt) {
        // ET stays ~30-40°C above BT, slightly higher in early soak.
        const etOffset =
          this.simRoastSec < 120
            ? 38.0 + (120 - this.simRoastSec) * 0.18
            : 34.0 + Math.sin(this.simRoastSec * 0.03) * 3.0;
        et = bt + etOffset;
      }
      this.simRoastSec += 1;
    }

    const roundedBt = Math.round(bt * 10) / 10;
    const roundedEt = et !== null ? Math.round(et * 10) / 10 : null;
    const divider = this.config.divider;

    this.counters.tx += 1;
    this.counters.rx += 1;
    this.counters.crcOk += 1;
    this.callbacks.onCounters?.({ ...this.counters });

    this.callbacks.onReading?.({
      bt: roundedBt,
      et: roundedEt,
      btRaw: Math.round(roundedBt * divider),
      etRaw: roundedEt !== null ? Math.round(roundedEt * divider) : null,
      timestamp: new Date(this.simClockMs),
    });
  }
}
