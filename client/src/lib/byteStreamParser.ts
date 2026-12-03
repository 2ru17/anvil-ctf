import { base64ToBytes } from './encoding';

export type ByteStreamFormat =
  | 'auto'
  | 'hex'
  | 'decimal'
  | 'octal'
  | 'binary'
  | 'escaped'
  | 'base64'
  | 'utf8';

const HTML_NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function stripWrappingQuotes(text: string): string {
  const trimmed = text.trim();
  const pyMatch = trimmed.match(/^[bBuUrRfF]?(['"])([\s\S]*)\1$/);
  if (pyMatch && pyMatch[2] !== undefined) {
    return pyMatch[2];
  }
  return trimmed;
}

export function tryDecodeEscapedHex(text: string): Uint8Array | null {
  const body = stripWrappingQuotes(text);
  if (!/\\x[0-9a-fA-F]{2}/.test(body)) return null;

  // Reject multiline prose that merely mentions one \xNN snippet
  const hexEscapes = body.match(/\\x[0-9a-fA-F]{2}/g) ?? [];
  if (hexEscapes.length < 2 && body.length > 16) return null;

  const out: number[] = [];
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (
      ch === '\\' &&
      i + 3 < body.length &&
      (body[i + 1] === 'x' || body[i + 1] === 'X') &&
      /^[0-9a-fA-F]{2}$/.test(body.slice(i + 2, i + 4))
    ) {
      out.push(Number.parseInt(body.slice(i + 2, i + 4), 16));
      i += 3;
      continue;
    }
    if (ch === '\\' && i + 1 < body.length) {
      const next = body[i + 1];
      if (next === 'n') {
        out.push(0x0a);
        i += 1;
        continue;
      }
      if (next === 'r') {
        out.push(0x0d);
        i += 1;
        continue;
      }
      if (next === 't') {
        out.push(0x09);
        i += 1;
        continue;
      }
      if (next === '\\' || next === "'" || next === '"') {
        out.push(next.charCodeAt(0));
        i += 1;
        continue;
      }
    }
    const code = body.charCodeAt(i);
    if (code <= 0xff) {
      out.push(code);
    } else {
      const encoded = new TextEncoder().encode(ch ?? '');
      for (const b of encoded) out.push(b);
    }
  }
  return out.length > 0 ? Uint8Array.from(out) : null;
}

export function tryDecodePrefixedHexStream(text: string): Uint8Array | null {
  const trimmed = text.trim();
  if (!/\b0[xX][0-9a-fA-F]{1,2}\b/.test(trimmed)) return null;
  const cleaned = trimmed.replace(/^[\[{(\s]+|[\]})\s]+$/g, '');
  const tokens = cleaned.split(/[\s,;:|]+/).filter(Boolean);
  if (tokens.length < 3) return null;
  if (!tokens.every((t) => /^0[xX][0-9a-fA-F]{1,2}$/.test(t))) return null;
  return Uint8Array.from(tokens.map((t) => Number.parseInt(t, 16)));
}

export function tryDecodeUnicodeEscapes(text: string): Uint8Array | null {
  const body = stripWrappingQuotes(text);
  const re = /\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})|\\U([0-9a-fA-F]{8})/g;
  const matches = Array.from(body.matchAll(re));
  if (matches.length < 2) return null;

  let changed = false;
  const decoded = body.replace(re, (full, br?: string, u4?: string, u8?: string) => {
    const hex = br ?? u4 ?? u8 ?? '';
    const cp = Number.parseInt(hex, 16);
    if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return full;
    changed = true;
    return String.fromCodePoint(cp);
  });
  if (!changed || decoded === body) return null;
  return new TextEncoder().encode(decoded);
}

export function tryDecodeHtmlEntities(text: string): Uint8Array | null {
  const trimmed = text.trim();
  const entityRe = /&#(\d{1,7});|&#x([0-9a-fA-F]{1,6});|&(amp|lt|gt|quot|apos|nbsp);/gi;
  const matches = Array.from(trimmed.matchAll(entityRe));
  if (matches.length < 2) return null;

  let changed = false;
  const decoded = trimmed.replace(
    entityRe,
    (full, dec?: string, hex?: string, named?: string) => {
      if (dec) {
        const cp = Number.parseInt(dec, 10);
        if (cp >= 0 && cp <= 0x10ffff) {
          changed = true;
          return String.fromCodePoint(cp);
        }
      } else if (hex) {
        const cp = Number.parseInt(hex, 16);
        if (cp >= 0 && cp <= 0x10ffff) {
          changed = true;
          return String.fromCodePoint(cp);
        }
      } else if (named) {
        const rep = HTML_NAMED_ENTITIES[named.toLowerCase()];
        if (rep !== undefined) {
          changed = true;
          return rep;
        }
      }
      return full;
    },
  );
  if (!changed || decoded === trimmed) return null;
  return new TextEncoder().encode(decoded);
}

export function tryDecodePercentEncoding(text: string): Uint8Array | null {
  const trimmed = text.trim();
  if (!/%[0-9a-fA-F]{2}/.test(trimmed)) return null;
  const out: number[] = [];
  let hits = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (
      trimmed[i] === '%' &&
      i + 2 < trimmed.length &&
      /^[0-9a-fA-F]{2}$/.test(trimmed.slice(i + 1, i + 3))
    ) {
      out.push(Number.parseInt(trimmed.slice(i + 1, i + 3), 16));
      i += 2;
      hits += 1;
    } else {
      const encoded = new TextEncoder().encode(trimmed[i] ?? '');
      for (const b of encoded) out.push(b);
    }
  }
  return hits > 0 ? Uint8Array.from(out) : null;
}

export function tryDecodeBinaryStream(text: string): Uint8Array | null {
  const trimmed = text.trim().replace(/^[\[{(\s]+|[\]})\s]+$/g, '');
  if (!/^[01\s,;:|/]+$/.test(trimmed)) return null;
  const bits = trimmed.replace(/[\s,;:|/]+/g, '');
  if (bits.length < 16 || bits.length % 8 !== 0) return null;
  const out = new Uint8Array(bits.length / 8);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  }
  return out;
}

export function tryDecodeOctalStream(text: string): {
  bytes: Uint8Array;
  explicit: boolean;
} | null {
  const trimmed = text.trim().replace(/^[\[{(\s]+|[\]})\s]+$/g, '');
  if (/^(?:\\[0-7]{3})+$/.test(trimmed)) {
    const parts = trimmed.slice(1).split('\\');
    const nums = parts.map((p) => Number.parseInt(p, 8));
    if (nums.length >= 2 && nums.every((n) => n <= 255)) {
      return { bytes: Uint8Array.from(nums), explicit: true };
    }
  }

  if (/^(?:0o[0-7]{1,3}[\s,;:|]*)+$/i.test(trimmed)) {
    const tokens = trimmed.split(/[\s,;:|]+/).filter(Boolean);
    const nums = tokens.map((t) => Number.parseInt(t.slice(2), 8));
    if (tokens.length >= 2 && nums.every((n) => n <= 255)) {
      return { bytes: Uint8Array.from(nums), explicit: true };
    }
  }

  if (!/^[0-7\s,;:|\\]+$/.test(trimmed)) return null;
  const tokens = trimmed.split(/[\s,;:|\\]+/).filter(Boolean);
  if (tokens.length < 4) return null;
  if (!tokens.every((t) => /^(?:0[0-7]{1,3}|[1-7][0-7]{1,2})$/.test(t))) {
    return null;
  }
  const nums = tokens.map((t) => Number.parseInt(t, 8));
  if (nums.some((n) => n > 255)) return null;
  const allZeroPadded = tokens.every((t) => t.startsWith('0'));
  return { bytes: Uint8Array.from(nums), explicit: allZeroPadded };
}

export function tryDecodeDecimalStream(text: string): Uint8Array | null {
  const trimmed = text.trim().replace(/^[\[{(\s]+|[\]})\s]+$/g, '');
  if (!trimmed || /[.a-zA-Z]/.test(trimmed)) return null;
  if (!/^[0-9\s,;|]+$/.test(trimmed)) return null;

  const tokens = trimmed.split(/[\s,;|]+/).filter(Boolean);
  if (tokens.length < 3) return null;

  const nums: number[] = [];
  for (const tok of tokens) {
    if (!/^\d{1,3}$/.test(tok)) return null;
    const val = Number.parseInt(tok, 10);
    if (val < 0 || val > 255) return null;
    nums.push(val);
  }

  if (tokens.length === 3) {
    const allPrintable = nums.every((n) => (n >= 0x20 && n <= 0x7e) || n === 0x0a || n === 0x0d);
    if (!allPrintable) return null;
  }

  return Uint8Array.from(nums);
}

export function autoParseByteStream(
  input: string,
  format: ByteStreamFormat = 'auto',
): Uint8Array {
  const trimmed = input.trim();
  if (!trimmed) return new Uint8Array(0);

  if (format === 'utf8') {
    return new TextEncoder().encode(input);
  }

  if (format === 'base64') {
    return base64ToBytes(trimmed);
  }

  if (format === 'binary') {
    const bin = tryDecodeBinaryStream(trimmed);
    if (!bin) throw new Error('Invalid binary input: expected 8-bit groups of 0 and 1');
    return bin;
  }

  if (format === 'octal') {
    const oct = tryDecodeOctalStream(trimmed);
    if (!oct) throw new Error('Invalid octal input: expected octal byte tokens (000..377)');
    return oct.bytes;
  }

  if (format === 'decimal') {
    const dec = tryDecodeDecimalStream(trimmed);
    if (!dec) throw new Error('Invalid decimal input: expected 0..255 integers separated by whitespace or commas');
    return dec;
  }

  if (format === 'escaped') {
    const esc =
      tryDecodeEscapedHex(trimmed) ??
      tryDecodePrefixedHexStream(trimmed) ??
      tryDecodeUnicodeEscapes(trimmed) ??
      tryDecodeHtmlEntities(trimmed) ??
      tryDecodePercentEncoding(trimmed);
    if (!esc) throw new Error('No \\xNN, 0xNN, %NN, \\uXXXX, or HTML entity escapes recognized');
    return esc;
  }

  if (format === 'hex') {
    const escHex = tryDecodeEscapedHex(trimmed);
    if (escHex) return escHex;
    const cleanHex = trimmed.replace(/(?:0x|\\x|[\s,;:-])+/gi, '');
    if (cleanHex.length === 0 || cleanHex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(cleanHex)) {
      throw new Error('Invalid hex input: expected even number of hexadecimal digits');
    }
    const out = new Uint8Array(cleanHex.length / 2);
    for (let i = 0; i < out.length; i += 1) {
      out[i] = Number.parseInt(cleanHex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }

  // Auto mode
  const escapedHex = tryDecodeEscapedHex(trimmed);
  if (escapedHex) return escapedHex;

  const prefixedHex = tryDecodePrefixedHexStream(trimmed);
  if (prefixedHex) return prefixedHex;

  const pct = tryDecodePercentEncoding(trimmed);
  if (pct && (trimmed.match(/%[0-9a-fA-F]{2}/g)?.length ?? 0) >= 2) return pct;

  const uni = tryDecodeUnicodeEscapes(trimmed);
  if (uni) return uni;

  const html = tryDecodeHtmlEntities(trimmed);
  if (html) return html;

  const bin = tryDecodeBinaryStream(trimmed);
  if (bin) return bin;

  const oct = tryDecodeOctalStream(trimmed);
  if (oct?.explicit) return oct.bytes;

  const dec = tryDecodeDecimalStream(trimmed);
  if (dec) return dec;

  if (oct) return oct.bytes;

  const maybeHex = trimmed.replace(/(?:0x|\\x|[\s,;:-])+/gi, '');
  if (
    maybeHex.length >= 4 &&
    maybeHex.length % 2 === 0 &&
    /^[0-9a-fA-F]+$/.test(maybeHex) &&
    (/^(?:(?:0x|\\x)?[0-9a-fA-F]{2}(?:[\s,;:-]+|$))+$/i.test(trimmed) ||
      (/^[0-9a-fA-F]{8,}$/.test(trimmed) && trimmed.length % 2 === 0))
  ) {
    const out = new Uint8Array(maybeHex.length / 2);
    for (let i = 0; i < out.length; i += 1) {
      out[i] = Number.parseInt(maybeHex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }

  if (
    trimmed.length >= 8 &&
    trimmed.length % 4 === 0 &&
    /^[A-Za-z0-9+/_-]+={0,2}$/.test(trimmed) &&
    (/[+/=_-]/.test(trimmed) || (/[A-Z]/.test(trimmed) && /\d/.test(trimmed)))
  ) {
    try {
      return base64ToBytes(trimmed);
    } catch {
      // fall through to UTF-8
    }
  }

  return new TextEncoder().encode(input);
}
