export const MAX_PY_LITERAL_BYTES = 5 * 1024 * 1024;
export const MAX_PY_LITERAL_DEPTH = 32;

const FORBIDDEN_DICT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface ParsePythonLiteralOptions {
  maxBytes?: number;
  maxDepth?: number;
}

class PyLiteralParser {
  private readonly src: string;
  private readonly len: number;
  private readonly maxDepth: number;
  private pos = 0;
  private depth = 0;

  constructor(src: string, maxDepth: number) {
    this.src = src;
    this.len = src.length;
    this.maxDepth = maxDepth;
  }

  parse(): unknown {
    this.skipWhitespaceAndComments();
    if (this.pos >= this.len) {
      throw new Error('File kosong atau tidak berisi literal Python.');
    }
    const value = this.parseValue();
    this.skipWhitespaceAndComments();
    if (this.pos < this.len) {
      throw new Error(
        `Token tak terduga setelah akhir data di posisi ${this.pos}: "${this.preview()}"`,
      );
    }
    return value;
  }

  private preview(): string {
    return this.src.slice(this.pos, this.pos + 24).replace(/\r?\n/g, '\\n');
  }

  private skipWhitespaceAndComments(): void {
    while (this.pos < this.len) {
      const ch = this.src.charCodeAt(this.pos);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12 || ch === 11) {
        this.pos += 1;
        continue;
      }
      if (ch === 35 /* # */) {
        while (this.pos < this.len && this.src.charCodeAt(this.pos) !== 10) {
          this.pos += 1;
        }
        continue;
      }
      break;
    }
  }

  private enterContainer(): void {
    this.depth += 1;
    if (this.depth > this.maxDepth) {
      throw new Error(
        `Kedalaman struktur melebihi batas keamanan (maks. ${this.maxDepth}).`,
      );
    }
  }

  private exitContainer(): void {
    this.depth -= 1;
  }

  private parseValue(): unknown {
    this.skipWhitespaceAndComments();
    if (this.pos >= this.len) {
      throw new Error(`Nilai tidak ditemukan (EOF tak terduga) di posisi ${this.pos}.`);
    }

    const ch = this.src[this.pos];

    if (ch === '{') {
      return this.parseDict();
    }
    if (ch === '[') {
      return this.parseList();
    }
    if (ch === '(') {
      return this.parseTupleOrParen();
    }
    if (ch === "'" || ch === '"') {
      return this.parseConcatenatedStrings();
    }

    if (this.startsWithStringPrefix()) {
      return this.parseConcatenatedStrings();
    }

    if (ch === '+' || ch === '-') {
      return this.parseSignedNumberOrSpecial();
    }

    if ((ch >= '0' && ch <= '9') || ch === '.') {
      return this.parseNumber();
    }

    if (this.isIdentStart(ch)) {
      return this.parseIdentifierLiteral();
    }

    throw new Error(`Karakter tak dikenal '${ch}' di posisi ${this.pos}.`);
  }

  private isIdentStart(ch: string): boolean {
    return (
      (ch >= 'a' && ch <= 'z') ||
      (ch >= 'A' && ch <= 'Z') ||
      ch === '_'
    );
  }

  private isIdentPart(ch: string): boolean {
    return this.isIdentStart(ch) || (ch >= '0' && ch <= '9');
  }

  private readIdentifier(): string {
    const start = this.pos;
    while (this.pos < this.len && this.isIdentPart(this.src[this.pos])) {
      this.pos += 1;
    }
    return this.src.slice(start, this.pos);
  }

  private startsWithStringPrefix(): boolean {
    const c0 = this.src[this.pos]?.toLowerCase();
    if (!c0 || (c0 !== 'u' && c0 !== 'r' && c0 !== 'b')) {
      return false;
    }
    const c1 = this.src[this.pos + 1];
    if (c1 === "'" || c1 === '"') {
      return true;
    }
    const c1l = c1?.toLowerCase();
    const c2 = this.src[this.pos + 2];
    if (c2 === "'" || c2 === '"') {
      const pair = `${c0}${c1l}`;
      return pair === 'ur' || pair === 'ru' || pair === 'rb' || pair === 'br';
    }
    return false;
  }

  private parseIdentifierLiteral(): unknown {
    const startPos = this.pos;
    const ident = this.readIdentifier();

    // Explicitly reject function calls or attribute lookups (e.g. os.system(...), __import__('os')).
    this.skipWhitespaceAndComments();
    const next = this.src[this.pos];
    if (next === '(' || next === '.') {
      throw new Error(
        `Ekspresi atau pemanggilan fungsi '${ident}${next}...' ditolak demi keamanan di posisi ${startPos}.`,
      );
    }

    if (ident === 'True') return true;
    if (ident === 'False') return false;
    if (ident === 'None') return null;

    const lower = ident.toLowerCase();
    if (lower === 'nan' || lower === 'inf' || lower === 'infinity') {
      return null;
    }

    throw new Error(
      `Identifier Python tak dikenal '${ident}' ditolak di posisi ${startPos}.`,
    );
  }

  private parseSignedNumberOrSpecial(): number | null {
    const startPos = this.pos;
    const sign = this.src[this.pos];
    this.pos += 1;

    // Allow optional whitespace? Python allows "- 1", so handle safely.
    this.skipWhitespaceAndComments();
    if (this.pos >= this.len) {
      throw new Error(`Angka tidak lengkap setelah '${sign}' di posisi ${startPos}.`);
    }

    if (this.isIdentStart(this.src[this.pos])) {
      const ident = this.readIdentifier();
      const lower = ident.toLowerCase();
      if (lower === 'nan' || lower === 'inf' || lower === 'infinity') {
        return null;
      }
      throw new Error(
        `Ekspresi '${sign}${ident}' tidak diizinkan di posisi ${startPos}.`,
      );
    }

    const num = this.parseNumber();
    if (num === null) {
      return null;
    }
    return sign === '-' ? -num : num;
  }

  private parseNumber(): number | null {
    const start = this.pos;

    // Base-prefixed integer literals: 0x..., 0o..., 0b...
    if (this.src[this.pos] === '0') {
      const next = this.src[this.pos + 1]?.toLowerCase();
      if (next === 'x' || next === 'o' || next === 'b') {
        this.pos += 2;
        const digitStart = this.pos;
        const regex =
          next === 'x'
            ? /^[0-9a-fA-F_]$/
            : next === 'o'
              ? /^[0-7_]$/
              : /^[01_]$/;
        while (this.pos < this.len && regex.test(this.src[this.pos])) {
          this.pos += 1;
        }
        if (this.pos === digitStart) {
          throw new Error(`Literal integer berbasis 0${next} tidak valid di posisi ${start}.`);
        }
        const rawDigits = this.src.slice(digitStart, this.pos).replace(/_/g, '');
        if (this.src[this.pos] === 'L' || this.src[this.pos] === 'l') {
          this.pos += 1;
        }
        const base = next === 'x' ? 16 : next === 'o' ? 8 : 2;
        const parsed = Number.parseInt(rawDigits, base);
        return Number.isFinite(parsed) ? parsed : null;
      }
    }

    let hasDigits = false;
    let isFloat = false;

    while (this.pos < this.len) {
      const ch = this.src[this.pos];
      if (ch >= '0' && ch <= '9') {
        hasDigits = true;
        this.pos += 1;
      } else if (ch === '_' && hasDigits) {
        this.pos += 1;
      } else {
        break;
      }
    }

    if (this.pos < this.len && this.src[this.pos] === '.') {
      isFloat = true;
      this.pos += 1;
      while (this.pos < this.len) {
        const ch = this.src[this.pos];
        if (ch >= '0' && ch <= '9') {
          hasDigits = true;
          this.pos += 1;
        } else if (ch === '_') {
          this.pos += 1;
        } else {
          break;
        }
      }
    }

    if (!hasDigits) {
      throw new Error(`Angka tidak valid di posisi ${start}: "${this.preview()}"`);
    }

    if (
      this.pos < this.len &&
      (this.src[this.pos] === 'e' || this.src[this.pos] === 'E')
    ) {
      isFloat = true;
      this.pos += 1;
      if (this.src[this.pos] === '+' || this.src[this.pos] === '-') {
        this.pos += 1;
      }
      const expStart = this.pos;
      while (
        this.pos < this.len &&
        this.src[this.pos] >= '0' &&
        this.src[this.pos] <= '9'
      ) {
        this.pos += 1;
      }
      if (this.pos === expStart) {
        throw new Error(`Eksponen angka tidak valid di posisi ${start}.`);
      }
    }

    // Legacy Python 2 long suffix (e.g. 123456L)
    if (!isFloat && (this.src[this.pos] === 'L' || this.src[this.pos] === 'l')) {
      this.pos += 1;
    }

    const token = this.src.slice(start, this.pos).replace(/[lL]$/, '').replace(/_/g, '');
    const value = Number(token);
    if (!Number.isFinite(value)) {
      return null;
    }
    return value;
  }

  private parseConcatenatedStrings(): string {
    let result = this.parseSingleString();
    while (true) {
      const saved = this.pos;
      this.skipWhitespaceAndComments();
      const ch = this.src[this.pos];
      if (ch === "'" || ch === '"' || this.startsWithStringPrefix()) {
        result += this.parseSingleString();
      } else {
        this.pos = saved;
        break;
      }
    }
    return result;
  }

  private parseSingleString(): string {
    let isRaw = false;
    while (this.pos < this.len) {
      const ch = this.src[this.pos];
      if (ch === "'" || ch === '"') {
        break;
      }
      const lower = ch.toLowerCase();
      if (lower === 'r') {
        isRaw = true;
      } else if (lower !== 'u' && lower !== 'b') {
        throw new Error(`Prefix string tidak valid '${ch}' di posisi ${this.pos}.`);
      }
      this.pos += 1;
    }

    const quote = this.src[this.pos];
    if (quote !== "'" && quote !== '"') {
      throw new Error(`Tanda kutip string diharapkan di posisi ${this.pos}.`);
    }

    const isTriple =
      this.src[this.pos + 1] === quote && this.src[this.pos + 2] === quote;
    this.pos += isTriple ? 3 : 1;

    let out = '';
    while (this.pos < this.len) {
      const ch = this.src[this.pos];

      if (ch === '\\') {
        if (isRaw) {
          if (this.pos + 1 < this.len) {
            out += '\\' + this.src[this.pos + 1];
            this.pos += 2;
            continue;
          }
          out += '\\';
          this.pos += 1;
          continue;
        }
        out += this.parseEscapeSequence();
        continue;
      }

      if (ch === quote) {
        if (isTriple) {
          if (
            this.src[this.pos + 1] === quote &&
            this.src[this.pos + 2] === quote
          ) {
            this.pos += 3;
            return out;
          }
        } else {
          this.pos += 1;
          return out;
        }
      }

      if (!isTriple && (ch === '\n' || ch === '\r')) {
        throw new Error(`String tidak ditutup sebelum akhir baris di posisi ${this.pos}.`);
      }

      out += ch;
      this.pos += 1;
    }

    throw new Error('String literal tidak ditutup (EOF).');
  }

  private parseHexEscape(digits: number): string {
    const hex = this.src.slice(this.pos, this.pos + digits);
    if (hex.length !== digits || !/^[0-9a-fA-F]+$/.test(hex)) {
      throw new Error(`Escape hex tidak valid di posisi ${this.pos}.`);
    }
    this.pos += digits;
    const codePoint = Number.parseInt(hex, 16);
    if (codePoint < 0 || codePoint > 0x10ffff) {
      throw new Error(`Kode Unicode di luar rentang: 0x${hex}.`);
    }
    return String.fromCodePoint(codePoint);
  }

  private parseEscapeSequence(): string {
    // Consume backslash
    this.pos += 1;
    if (this.pos >= this.len) {
      throw new Error('Escape sequence terpotong di akhir file.');
    }

    const esc = this.src[this.pos];
    this.pos += 1;

    switch (esc) {
      case 'n':
        return '\n';
      case 'r':
        return '\r';
      case 't':
        return '\t';
      case '\\':
        return '\\';
      case "'":
        return "'";
      case '"':
        return '"';
      case 'a':
        return '\u0007';
      case 'b':
        return '\b';
      case 'f':
        return '\f';
      case 'v':
        return '\v';
      case '\n':
        return '';
      case '\r':
        if (this.src[this.pos] === '\n') {
          this.pos += 1;
        }
        return '';
      case 'x':
        return this.parseHexEscape(2);
      case 'u':
        return this.parseHexEscape(4);
      case 'U':
        return this.parseHexEscape(8);
      default: {
        // Octal escape (\0 .. \377)
        if (esc >= '0' && esc <= '7') {
          let oct = esc;
          for (let i = 0; i < 2 && this.pos < this.len; i += 1) {
            const next = this.src[this.pos];
            if (next >= '0' && next <= '7') {
              oct += next;
              this.pos += 1;
            } else {
              break;
            }
          }
          return String.fromCodePoint(Number.parseInt(oct, 8));
        }
        // Preserve unknown escapes literally like Python (e.g. \s -> \s).
        return `\\${esc}`;
      }
    }
  }

  private parseDict(): Record<string, unknown> {
    this.enterContainer();
    this.pos += 1; // consume '{'
    const obj: Record<string, unknown> = {};

    this.skipWhitespaceAndComments();
    if (this.src[this.pos] === '}') {
      this.pos += 1;
      this.exitContainer();
      return obj;
    }

    while (this.pos < this.len) {
      this.skipWhitespaceAndComments();
      if (this.src[this.pos] === '}') {
        this.pos += 1;
        this.exitContainer();
        return obj;
      }

      const rawKey = this.parseValue();
      if (
        typeof rawKey !== 'string' &&
        (typeof rawKey !== 'number' || !Number.isFinite(rawKey)) &&
        typeof rawKey !== 'boolean'
      ) {
        throw new Error(
          `Key dict harus string atau angka yang valid di posisi ${this.pos}.`,
        );
      }

      const keyStr = String(rawKey);
      if (FORBIDDEN_DICT_KEYS.has(keyStr)) {
        throw new Error(
          `Key dict '${keyStr}' ditolak demi keamanan (prototype pollution guard).`,
        );
      }

      this.skipWhitespaceAndComments();
      if (this.src[this.pos] !== ':') {
        throw new Error(`Diharapkan ':' setelah key '${keyStr}' di posisi ${this.pos}.`);
      }
      this.pos += 1;

      const value = this.parseValue();
      // Define property safely without invoking setter prototypes.
      Object.defineProperty(obj, keyStr, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });

      this.skipWhitespaceAndComments();
      const sep = this.src[this.pos];
      if (sep === ',') {
        this.pos += 1;
        continue;
      }
      if (sep === '}') {
        this.pos += 1;
        this.exitContainer();
        return obj;
      }
      throw new Error(`Diharapkan ',' atau '}' dalam dict di posisi ${this.pos}.`);
    }

    throw new Error('Dict literal tidak ditutup (EOF).');
  }

  private parseList(): unknown[] {
    this.enterContainer();
    this.pos += 1; // consume '['
    const arr: unknown[] = [];

    this.skipWhitespaceAndComments();
    if (this.src[this.pos] === ']') {
      this.pos += 1;
      this.exitContainer();
      return arr;
    }

    while (this.pos < this.len) {
      this.skipWhitespaceAndComments();
      if (this.src[this.pos] === ']') {
        this.pos += 1;
        this.exitContainer();
        return arr;
      }

      arr.push(this.parseValue());
      this.skipWhitespaceAndComments();
      const sep = this.src[this.pos];
      if (sep === ',') {
        this.pos += 1;
        continue;
      }
      if (sep === ']') {
        this.pos += 1;
        this.exitContainer();
        return arr;
      }
      throw new Error(`Diharapkan ',' atau ']' dalam list di posisi ${this.pos}.`);
    }

    throw new Error('List literal tidak ditutup (EOF).');
  }

  private parseTupleOrParen(): unknown {
    this.enterContainer();
    this.pos += 1; // consume '('

    this.skipWhitespaceAndComments();
    if (this.src[this.pos] === ')') {
      this.pos += 1;
      this.exitContainer();
      return [];
    }

    const first = this.parseValue();
    this.skipWhitespaceAndComments();

    if (this.src[this.pos] === ')') {
      this.pos += 1;
      this.exitContainer();
      return first;
    }

    if (this.src[this.pos] !== ',') {
      throw new Error(`Diharapkan ',' atau ')' dalam tuple di posisi ${this.pos}.`);
    }

    // Tuple (single-element `(x,)` or multi-element `(x, y, ...)`)
    const items: unknown[] = [first];
    this.pos += 1; // consume ','

    while (this.pos < this.len) {
      this.skipWhitespaceAndComments();
      if (this.src[this.pos] === ')') {
        this.pos += 1;
        this.exitContainer();
        return items;
      }

      items.push(this.parseValue());
      this.skipWhitespaceAndComments();
      const sep = this.src[this.pos];
      if (sep === ',') {
        this.pos += 1;
        continue;
      }
      if (sep === ')') {
        this.pos += 1;
        this.exitContainer();
        return items;
      }
      throw new Error(`Diharapkan ',' atau ')' dalam tuple di posisi ${this.pos}.`);
    }

    throw new Error('Tuple literal tidak ditutup (EOF).');
  }
}

/**
 * Safely parses a Python literal subset into plain JS values using a pure recursive-descent parser.
 * Never uses `eval()`, `new Function()`, or regex-to-JSON hacks.
 */
export function parsePythonLiteral(
  input: string,
  options: ParsePythonLiteralOptions = {},
): unknown {
  if (typeof input !== 'string') {
    throw new Error('Input literal Python harus berupa string.');
  }

  const maxBytes = options.maxBytes ?? MAX_PY_LITERAL_BYTES;
  const maxDepth = options.maxDepth ?? MAX_PY_LITERAL_DEPTH;

  const byteLen = new TextEncoder().encode(input).byteLength;
  if (byteLen > maxBytes) {
    const mb = (maxBytes / (1024 * 1024)).toFixed(1);
    throw new Error(`Ukuran file melebihi batas maksimum ${mb} MB.`);
  }

  // Strip leading UTF-8 BOM if present.
  const cleaned = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const parser = new PyLiteralParser(cleaned, maxDepth);
  return parser.parse();
}
