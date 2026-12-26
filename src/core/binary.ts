const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const BASE64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i;
}

/**
 * Pure RFC 4648 base64 encoder safe for all byte values 0x00..0xFF.
 * Does not rely on Node Buffer polyfills or Latin-1 string coercion.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return '';
  }

  let output = '';
  let i = 0;

  while (i < bytes.length) {
    const b0 = bytes[i] ?? 0;
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (bytes[i + 2] ?? 0) : 0;

    const triple = (b0 << 16) | (b1 << 8) | b2;

    output += BASE64_ALPHABET[(triple >> 18) & 0x3f];
    output += BASE64_ALPHABET[(triple >> 12) & 0x3f];
    output += hasB1 ? BASE64_ALPHABET[(triple >> 6) & 0x3f] : '=';
    output += hasB2 ? BASE64_ALPHABET[triple & 0x3f] : '=';

    i += 3;
  }

  return output;
}

/**
 * Pure RFC 4648 base64 decoder safe for all byte values 0x00..0xFF.
 * Strips ASCII whitespace and validates padding/characters.
 */
export function base64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  if (cleaned.length === 0) {
    return new Uint8Array(0);
  }

  if (cleaned.length % 4 !== 0) {
    throw new Error('Invalid base64 string length.');
  }

  let padding = 0;
  if (cleaned.endsWith('==')) {
    padding = 2;
  } else if (cleaned.endsWith('=')) {
    padding = 1;
  }

  const byteLength = (cleaned.length / 4) * 3 - padding;
  const output = new Uint8Array(byteLength);
  let outIdx = 0;

  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    const c2 = cleaned.charCodeAt(i + 2);
    const c3 = cleaned.charCodeAt(i + 3);

    const v0 = c0 < 128 ? BASE64_LOOKUP[c0] : -1;
    const v1 = c1 < 128 ? BASE64_LOOKUP[c1] : -1;
    const isPad2 = c2 === 61; // '='
    const isPad3 = c3 === 61; // '='
    const v2 = isPad2 ? 0 : c2 < 128 ? BASE64_LOOKUP[c2] : -1;
    const v3 = isPad3 ? 0 : c3 < 128 ? BASE64_LOOKUP[c3] : -1;

    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new Error('Invalid base64 character encountered.');
    }

    if (isPad2 && !isPad3) {
      throw new Error('Invalid base64 padding.');
    }

    if ((isPad2 || isPad3) && i + 4 < cleaned.length) {
      throw new Error('Unexpected base64 padding before end of string.');
    }

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;

    if (outIdx < byteLength) {
      output[outIdx++] = (triple >> 16) & 0xff;
    }
    if (!isPad2 && outIdx < byteLength) {
      output[outIdx++] = (triple >> 8) & 0xff;
    }
    if (!isPad3 && outIdx < byteLength) {
      output[outIdx++] = triple & 0xff;
    }
  }

  return output;
}

/**
 * Formats bytes as uppercase space-separated hex (e.g. "01 04 03 E8 00 01 B0 7A").
 */
export function toHex(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return '';
  }

  const parts: string[] = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    parts[i] = bytes[i].toString(16).toUpperCase().padStart(2, '0');
  }
  return parts.join(' ');
}
