import assert from 'node:assert/strict';
import {
  base64ToBytes,
  bytesToBase64,
  toHex,
} from '../src/core/binary.ts';
import {
  ModbusWriteBlockedError,
  buildReadRequest,
  crc16Modbus,
  expectedResponseLength,
  parseReadResponse,
  rawToTemperature,
} from '../src/core/modbus.ts';

function withCrc(payload) {
  const frame = new Uint8Array(payload.length + 2);
  frame.set(payload, 0);
  const crc = crc16Modbus(payload);
  frame[payload.length] = crc & 0xff;
  frame[payload.length + 1] = (crc >> 8) & 0xff;
  return frame;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

// 1. CRC-16 Modbus standard check value: "123456789" -> 0x4B37 (wire: 37 4B)
test('crc16Modbus("123456789") === 0x4B37 (little-endian wire: 37 4B)', () => {
  const ascii = new TextEncoder().encode('123456789');
  const crc = crc16Modbus(ascii);
  assert.equal(crc, 0x4b37);
  const wire = new Uint8Array([crc & 0xff, (crc >> 8) & 0xff]);
  assert.equal(toHex(wire), '37 4B');
});

// 2. Hard-coded READ-ONLY guard: block write FCs and non-read FCs
test('buildReadRequest blocks write FCs (0x05, 0x06, 0x0F, 0x10) with WRITE_BLOCKED', () => {
  const blockedFcs = [0x01, 0x02, 0x05, 0x06, 0x0f, 0x10, 0x17, 0xff];
  for (const fc of blockedFcs) {
    assert.throws(
      () => buildReadRequest(1, fc, 1000, 1),
      (err) => {
        assert.equal(err instanceof ModbusWriteBlockedError, true);
        assert.equal(err.code, 'WRITE_BLOCKED');
        return true;
      },
      `Expected FC 0x${fc.toString(16)} to throw WRITE_BLOCKED`,
    );
  }
});

// 3. Valid read request frames for FC 0x03 & 0x04
test('buildReadRequest builds valid 8-byte frames for FC 0x03 and 0x04', () => {
  const req4 = buildReadRequest(1, 4, 1000, 1);
  assert.equal(req4.length, 8);
  assert.deepEqual(Array.from(req4.slice(0, 6)), [0x01, 0x04, 0x03, 0xe8, 0x00, 0x01]);
  const expectedCrc4 = crc16Modbus(req4, 6);
  assert.equal(req4[6], expectedCrc4 & 0xff);
  assert.equal(req4[7], (expectedCrc4 >> 8) & 0xff);

  const req3 = buildReadRequest(2, 3, 1000, 2);
  assert.equal(req3.length, 8);
  assert.deepEqual(Array.from(req3.slice(0, 6)), [0x02, 0x03, 0x03, 0xe8, 0x00, 0x02]);
  assert.equal(expectedResponseLength(1), 7);
  assert.equal(expectedResponseLength(2), 9);
});

// 4. binary.ts round-trip for all bytes 0x00..0xFF and padding edge cases
test('binary.ts base64 round-trip for all bytes 0x00..0xFF and padding cases', () => {
  const allBytes = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    allBytes[i] = i;
  }
  const encodedAll = bytesToBase64(allBytes);
  const decodedAll = base64ToBytes(encodedAll);
  assert.deepEqual(decodedAll, allBytes);

  // Verify whitespace-tolerant decode
  const withSpaces = `${encodedAll.slice(0, 20)}\n  ${encodedAll.slice(20)}`;
  assert.deepEqual(base64ToBytes(withSpaces), allBytes);

  // Padding lengths: 0, 1, 2, 3 bytes
  for (const sample of [
    new Uint8Array([]),
    new Uint8Array([0x00]),
    new Uint8Array([0xff, 0x01]),
    new Uint8Array([0x01, 0x04, 0xfe]),
  ]) {
    const b64 = bytesToBase64(sample);
    assert.deepEqual(base64ToBytes(b64), sample);
  }

  assert.equal(toHex(new Uint8Array([0x01, 0x04, 0x03, 0xe8, 0x00, 0x01])), '01 04 03 E8 00 01');
});

// 5. parseReadResponse: 1 register positive
test('parseReadResponse parses 1-register response and converts temperature', () => {
  // 1984 (0x07C0) -> 198.4 C with divider 10
  const frame = withCrc(new Uint8Array([0x01, 0x04, 0x02, 0x07, 0xc0]));
  const res = parseReadResponse(frame, 1, 4, 1, true);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(res.registers, [1984]);
    assert.equal(rawToTemperature(res.registers[0], 10), 198.4);
  }
});

// 6. parseReadResponse: 2 registers batched BT + ET
test('parseReadResponse parses 2-register batched response', () => {
  // BT = 2051 (0x0803), ET = 2215 (0x08A7)
  const frame = withCrc(
    new Uint8Array([0x01, 0x04, 0x04, 0x08, 0x03, 0x08, 0xa7]),
  );
  const res = parseReadResponse(frame, 1, 4, 2, true);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(res.registers, [2051, 2215]);
    assert.equal(rawToTemperature(res.registers[0], 10), 205.1);
    assert.equal(rawToTemperature(res.registers[1], 10), 221.5);
  }
});

// 7. parseReadResponse: negative int16 vs unsigned uint16
test('parseReadResponse handles negative int16 and unsigned uint16', () => {
  // 0xFF83 = -125 (int16) or 65411 (uint16)
  const frame = withCrc(new Uint8Array([0x02, 0x04, 0x02, 0xff, 0x83]));
  const signedRes = parseReadResponse(frame, 2, 4, 1, true);
  assert.equal(signedRes.ok, true);
  if (signedRes.ok) {
    assert.equal(signedRes.registers[0], -125);
    assert.equal(rawToTemperature(signedRes.registers[0], 10), -12.5);
  }

  const unsignedRes = parseReadResponse(frame, 2, 4, 1, false);
  assert.equal(unsignedRes.ok, true);
  if (unsignedRes.ok) {
    assert.equal(unsignedRes.registers[0], 65411);
  }
});

// 8. parseReadResponse: Modbus exception frame (5 bytes)
test('parseReadResponse detects valid 5-byte Modbus exception frame', () => {
  // FC 0x04 | 0x80 = 0x84, Exception Code 0x02 (Illegal Data Address)
  const frame = withCrc(new Uint8Array([0x01, 0x84, 0x02]));
  assert.equal(frame.length, 5);
  const res = parseReadResponse(frame, 1, 4, 1, true);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.errorType, 'exception');
    assert.equal(res.exceptionCode, 0x02);
  }
});

// 9. parseReadResponse: corrupted CRC frame
test('parseReadResponse rejects frame with corrupted CRC', () => {
  const frame = withCrc(new Uint8Array([0x01, 0x04, 0x02, 0x07, 0xc0]));
  frame[6] ^= 0xff;
  const res = parseReadResponse(frame, 1, 4, 1, true);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.errorType, 'crc');
  }
});

// 10. parseReadResponse: wrong length / slaveId / fc / byteCount
test('parseReadResponse rejects wrong length, slaveId, fc, and byteCount', () => {
  const shortRes = parseReadResponse(new Uint8Array([0x01, 0x04, 0x02]), 1, 4, 1);
  assert.equal(shortRes.ok, false);
  if (!shortRes.ok) assert.equal(shortRes.errorType, 'length');

  const wrongSlave = withCrc(new Uint8Array([0x02, 0x04, 0x02, 0x01, 0x00]));
  const slaveRes = parseReadResponse(wrongSlave, 1, 4, 1);
  assert.equal(slaveRes.ok, false);
  if (!slaveRes.ok) assert.equal(slaveRes.errorType, 'mismatch');

  const wrongFc = withCrc(new Uint8Array([0x01, 0x03, 0x02, 0x01, 0x00]));
  const fcRes = parseReadResponse(wrongFc, 1, 4, 1);
  assert.equal(fcRes.ok, false);
  if (!fcRes.ok) assert.equal(fcRes.errorType, 'mismatch');

  const wrongByteCount = withCrc(new Uint8Array([0x01, 0x04, 0x04, 0x01, 0x00]));
  const bcRes = parseReadResponse(wrongByteCount, 1, 4, 1);
  assert.equal(bcRes.ok, false);
  if (!bcRes.ok) assert.equal(bcRes.errorType, 'mismatch');
});

// 11. v0.5.3 distinct slave IDs (BT=1, ET=2) produce distinct CRC-valid frames and reject invalid slave IDs
test('buildReadRequest generates distinct valid CRC frames for slaveId 1 and 2 and rejects invalid slave IDs', () => {
  const reqBt = buildReadRequest(1, 4, 1000, 1);
  const reqEt = buildReadRequest(2, 4, 1000, 1);
  assert.equal(reqBt[0], 1);
  assert.equal(reqEt[0], 2);
  assert.notEqual(toHex(reqBt), toHex(reqEt));

  const crcBt = crc16Modbus(reqBt, 6);
  const crcEt = crc16Modbus(reqEt, 6);
  assert.equal(reqBt[6], crcBt & 0xff);
  assert.equal(reqBt[7], (crcBt >> 8) & 0xff);
  assert.equal(reqEt[6], crcEt & 0xff);
  assert.equal(reqEt[7], (crcEt >> 8) & 0xff);
  assert.notEqual(crcBt, crcEt);

  for (const invalidId of [0, -1, 248, 1.5, Number.NaN]) {
    assert.throws(() => buildReadRequest(invalidId, 4, 1000, 1));
  }
});

// 12. v0.5.3 parseReadResponse rejects both normal and 5-byte exception frames when slaveId mismatches expectedSlaveId
test('parseReadResponse rejects normal and exception frames from wrong slaveId (e.g., request ID=2, reply ID=1)', () => {
  const normalFromId1 = withCrc(new Uint8Array([0x01, 0x04, 0x02, 0x08, 0x00]));
  const resNormal = parseReadResponse(normalFromId1, 2, 4, 1, true);
  assert.equal(resNormal.ok, false);
  if (!resNormal.ok) {
    assert.equal(resNormal.errorType, 'mismatch');
  }

  const excFromId1 = withCrc(new Uint8Array([0x01, 0x84, 0x02]));
  assert.equal(excFromId1.length, 5);
  const resExc = parseReadResponse(excFromId1, 2, 4, 1, true);
  assert.equal(resExc.ok, false);
  if (!resExc.ok) {
    assert.equal(resExc.errorType, 'mismatch');
  }
});

console.log(`\nAll ${passed} Modbus/binary verification tests passed.`);
