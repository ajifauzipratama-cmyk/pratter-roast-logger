export type ReadFunctionCode = 3 | 4;

export const ALLOWED_READ_FUNCTION_CODES: readonly ReadFunctionCode[] = [3, 4];
export const MODBUS_EXCEPTION_FRAME_LENGTH = 5;

const EXCEPTION_LABELS: Record<number, string> = {
  0x01: 'Illegal Function',
  0x02: 'Illegal Data Address',
  0x03: 'Illegal Data Value',
  0x04: 'Slave Device Failure',
  0x05: 'Acknowledge',
  0x06: 'Slave Device Busy',
  0x08: 'Memory Parity Error',
  0x0a: 'Gateway Path Unavailable',
  0x0b: 'Gateway Target Device Failed to Respond',
};

export class ModbusWriteBlockedError extends Error {
  readonly code = 'WRITE_BLOCKED' as const;
  readonly fc: number;

  constructor(fc: number) {
    const fcHex = `0x${(fc & 0xff).toString(16).toUpperCase().padStart(2, '0')}`;
    super(
      `WRITE_BLOCKED: Function Code ${fcHex} ditolak. Aplikasi terkunci READ-ONLY (hanya FC 0x03 & 0x04).`,
    );
    this.name = 'ModbusWriteBlockedError';
    this.fc = fc;
  }
}

/**
 * Hard-coded READ-ONLY guard. Only FC 0x03 (Read Holding Registers) and
 * FC 0x04 (Read Input Registers) are permitted; every other FC throws WRITE_BLOCKED.
 */
export function assertReadOnlyFunctionCode(
  fc: number,
): asserts fc is ReadFunctionCode {
  if (fc !== 3 && fc !== 4) {
    throw new ModbusWriteBlockedError(fc);
  }
}

/**
 * Computes Modbus RTU CRC-16 (polynomial 0xA001, initial value 0xFFFF).
 * On the wire, append as little-endian: CRCLo (crc & 0xFF), CRCHi ((crc >> 8) & 0xFF).
 */
export function crc16Modbus(bytes: Uint8Array, length = bytes.length): number {
  let crc = 0xffff;
  const count = Math.min(bytes.length, Math.max(0, length));

  for (let i = 0; i < count; i += 1) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit += 1) {
      if ((crc & 0x0001) !== 0) {
        crc = (crc >> 1) ^ 0xa001;
      } else {
        crc >>= 1;
      }
    }
  }

  return crc & 0xffff;
}

export function expectedResponseLength(quantity: number): number {
  if (!Number.isInteger(quantity) || (quantity !== 1 && quantity !== 2)) {
    throw new RangeError(`Quantity harus 1 atau 2 (diterima: ${quantity}).`);
  }
  return 5 + quantity * 2;
}

/**
 * Builds an 8-byte Modbus RTU read request frame with little-endian CRC-16.
 * Rejects any non-read FC with WRITE_BLOCKED.
 */
export function buildReadRequest(
  slaveId: number,
  fc: number,
  address: number,
  quantity: number,
): Uint8Array {
  assertReadOnlyFunctionCode(fc);

  if (!Number.isInteger(slaveId) || slaveId < 1 || slaveId > 247) {
    throw new RangeError(`Slave ID harus integer 1..247 (diterima: ${slaveId}).`);
  }
  if (!Number.isInteger(address) || address < 0 || address > 65535) {
    throw new RangeError(
      `Alamat register harus integer 0..65535 (diterima: ${address}).`,
    );
  }
  if (!Number.isInteger(quantity) || (quantity !== 1 && quantity !== 2)) {
    throw new RangeError(`Quantity harus 1 atau 2 (diterima: ${quantity}).`);
  }

  const frame = new Uint8Array(8);
  frame[0] = slaveId;
  frame[1] = fc;
  frame[2] = (address >> 8) & 0xff;
  frame[3] = address & 0xff;
  frame[4] = (quantity >> 8) & 0xff;
  frame[5] = quantity & 0xff;

  const crc = crc16Modbus(frame, 6);
  frame[6] = crc & 0xff; // CRC Lo
  frame[7] = (crc >> 8) & 0xff; // CRC Hi

  return frame;
}

export interface ParsedReadSuccess {
  ok: true;
  slaveId: number;
  fc: ReadFunctionCode;
  registers: number[];
  rawBytes: Uint8Array;
}

export interface ParsedReadException {
  ok: false;
  errorType: 'exception';
  slaveId: number;
  fc: number;
  exceptionCode: number;
  message: string;
}

export interface ParsedReadError {
  ok: false;
  errorType: 'length' | 'crc' | 'mismatch';
  message: string;
}

export type ParseReadResult =
  | ParsedReadSuccess
  | ParsedReadException
  | ParsedReadError;

function verifyFrameCrc(frame: Uint8Array): boolean {
  if (frame.length < 4) {
    return false;
  }
  const computed = crc16Modbus(frame, frame.length - 2);
  const received = frame[frame.length - 2] | (frame[frame.length - 1] << 8);
  return computed === received;
}

/**
 * Parses a Modbus RTU read response (or 5-byte exception frame).
 * Verifies length, CRC-16, slaveId, function code, and byteCount.
 */
export function parseReadResponse(
  frame: Uint8Array,
  expectedSlaveId: number,
  expectedFc: ReadFunctionCode,
  quantity: 1 | 2,
  signed = true,
): ParseReadResult {
  assertReadOnlyFunctionCode(expectedFc);

  if (frame.length >= 2 && (frame[1] & 0x80) !== 0) {
    if (frame.length !== MODBUS_EXCEPTION_FRAME_LENGTH) {
      return {
        ok: false,
        errorType: 'length',
        message: `Panjang exception frame tidak valid: ${frame.length} byte (diharapkan ${MODBUS_EXCEPTION_FRAME_LENGTH}).`,
      };
    }

    if (!verifyFrameCrc(frame)) {
      return {
        ok: false,
        errorType: 'crc',
        message: 'CRC-16 exception frame tidak valid.',
      };
    }

    const slaveId = frame[0];
    const baseFc = frame[1] & 0x7f;
    if (slaveId !== expectedSlaveId || baseFc !== expectedFc) {
      return {
        ok: false,
        errorType: 'mismatch',
        message: `Header exception tidak cocok (slave=${slaveId}, fc=0x${baseFc.toString(16).toUpperCase().padStart(2, '0')}).`,
      };
    }

    const exceptionCode = frame[2];
    const label = EXCEPTION_LABELS[exceptionCode] ?? 'Unknown Exception';
    return {
      ok: false,
      errorType: 'exception',
      slaveId,
      fc: baseFc,
      exceptionCode,
      message: `Modbus Exception 0x${exceptionCode.toString(16).toUpperCase().padStart(2, '0')} (${label})`,
    };
  }

  const expectedLen = expectedResponseLength(quantity);
  if (frame.length !== expectedLen) {
    return {
      ok: false,
      errorType: 'length',
      message: `Panjang frame tidak valid: ${frame.length} byte (diharapkan ${expectedLen}).`,
    };
  }

  if (!verifyFrameCrc(frame)) {
    return {
      ok: false,
      errorType: 'crc',
      message: 'CRC-16 response tidak valid.',
    };
  }

  const slaveId = frame[0];
  const fc = frame[1];
  const byteCount = frame[2];
  const expectedByteCount = quantity * 2;

  if (slaveId !== expectedSlaveId) {
    return {
      ok: false,
      errorType: 'mismatch',
      message: `Slave ID tidak cocok: ${slaveId} (diharapkan ${expectedSlaveId}).`,
    };
  }

  if (fc !== expectedFc) {
    return {
      ok: false,
      errorType: 'mismatch',
      message: `Function Code tidak cocok: 0x${fc.toString(16).toUpperCase().padStart(2, '0')} (diharapkan 0x${expectedFc.toString(16).toUpperCase().padStart(2, '0')}).`,
    };
  }

  if (byteCount !== expectedByteCount) {
    return {
      ok: false,
      errorType: 'mismatch',
      message: `Byte count tidak cocok: ${byteCount} (diharapkan ${expectedByteCount}).`,
    };
  }

  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const registers: number[] = [];
  for (let i = 0; i < quantity; i += 1) {
    const offset = 3 + i * 2;
    registers.push(
      signed ? view.getInt16(offset, false) : view.getUint16(offset, false),
    );
  }

  return {
    ok: true,
    slaveId,
    fc: expectedFc,
    registers,
    rawBytes: frame.slice(),
  };
}

export function rawToTemperature(raw: number, divider: number): number {
  if (!Number.isFinite(divider) || divider <= 0) {
    throw new RangeError(`Divider tidak valid: ${divider}`);
  }
  return raw / divider;
}

export function formatTemperature(temp: number | null): string {
  if (temp === null || !Number.isFinite(temp)) {
    return '---.- °C';
  }
  return `${temp.toFixed(1)} °C`;
}
