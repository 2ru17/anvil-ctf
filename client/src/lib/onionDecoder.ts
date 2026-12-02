import { base64ToBytes, bytesToBase64, bytesToHex } from './encoding';

export interface OnionMagicHit {
  name: string;
  extension: string;
  hexMagic: string;
}

export interface OnionStep {
  depth: number;
  encoding: string;
  inputBytes: number;
  outputBytes: number;
  isText: boolean;
  textPreview: string;
  hexPreview: string;
  base64Payload: string;
  magic: OnionMagicHit | null;
}

export interface OnionResult {
  steps: OnionStep[];
  finalText: string;
  finalIsText: boolean;
  finalBytesLength: number;
  finalBase64: string;
  finalHexPreview: string;
  finalMagic: OnionMagicHit | null;
  stoppedReason: 'plain_text' | 'magic_detected' | 'max_depth' | 'cycle_detected' | 'no_layer';
}

const RECOGNIZED_MAGIC: { name: string; extension: string; prefix: number[]; offset?: number }[] = [
  { name: 'PNG Image', extension: 'png', prefix: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { name: 'JPEG Image', extension: 'jpg', prefix: [0xff, 0xd8, 0xff] },
  { name: 'GIF87a Image', extension: 'gif', prefix: [0x47, 0x49, 0x46, 0x38, 0x37, 0x61] },
  { name: 'GIF89a Image', extension: 'gif', prefix: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] },
  { name: 'BMP Image', extension: 'bmp', prefix: [0x42, 0x4d] },
  { name: 'PDF Document', extension: 'pdf', prefix: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  { name: 'ZIP Archive', extension: 'zip', prefix: [0x50, 0x4b, 0x03, 0x04] },
  { name: 'RAR Archive', extension: 'rar', prefix: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07] },
  { name: '7z Archive', extension: '7z', prefix: [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] },
  { name: 'XZ Stream', extension: 'xz', prefix: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00] },
  { name: 'BZIP2 Stream', extension: 'bz2', prefix: [0x42, 0x5a, 0x68] },
  { name: 'ELF Binary', extension: 'elf', prefix: [0x7f, 0x45, 0x4c, 0x46] },
  { name: 'PE/DOS Executable', extension: 'exe', prefix: [0x4d, 0x5a] },
  {
    name: 'SQLite 3 Database',
    extension: 'sqlite',
    prefix: [
      0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33,
      0x00,
    ],
  },
  { name: 'PCAP Capture (LE)', extension: 'pcap', prefix: [0xd4, 0xc3, 0xb2, 0xa1] },
  { name: 'PCAP Capture (BE)', extension: 'pcap', prefix: [0xa1, 0xb2, 0xc3, 0xd4] },
  { name: 'PCAPNG Capture', extension: 'pcapng', prefix: [0x0a, 0x0d, 0x0d, 0x0a] },
  { name: 'OGG Container', extension: 'ogg', prefix: [0x4f, 0x67, 0x67, 0x53] },
  { name: 'FLAC Audio', extension: 'flac', prefix: [0x66, 0x4c, 0x61, 0x43] },
  { name: 'RIFF Container', extension: 'riff', prefix: [0x52, 0x49, 0x46, 0x46] },
  { name: 'POSIX TAR Archive', extension: 'tar', offset: 257, prefix: [0x75, 0x73, 0x74, 0x61, 0x72] },
];

const FLAG_PATTERN_RE = /\b[A-Za-z][A-Za-z0-9_-]{1,20}\{[^\r\n{}\s]{2,128}\}/;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RFC1924_ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;<=>?@^_`{|}~';

function hasBinaryBytesInHead(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 64);
  for (let i = 0; i < limit; i += 1) {
    const b = bytes[i] ?? 0;
    if ((b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) || b > 0x7e) {
      return true;
    }
  }
  return false;
}

export function detectRecognizedMagic(bytes: Uint8Array): OnionMagicHit | null {
  for (const sig of RECOGNIZED_MAGIC) {
    const start = sig.offset ?? 0;
    if (bytes.length < start + sig.prefix.length) continue;
    let match = true;
    for (let i = 0; i < sig.prefix.length; i += 1) {
      if (bytes[start + i] !== sig.prefix[i]) {
        match = false;
        break;
      }
    }
    if (match) {
      // Short 2-byte magic ('BM', 'MZ') must not trigger on pure printable ASCII (e.g. Base32 'MZ...')
      if (sig.prefix.length <= 2 && !hasBinaryBytesInHead(bytes)) {
        continue;
      }
      return {
        name: sig.name,
        extension: sig.extension,
        hexMagic: bytesToHex(bytes.subarray(start, start + sig.prefix.length), ''),
      };
    }
  }
  return null;
}

export function isGzipHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 10 && bytes[0] === 0x1f && bytes[1] === 0x8b && bytes[2] === 0x08;
}

export function isZlibHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 6) return false;
  const cmf = bytes[0] ?? 0;
  const flg = bytes[1] ?? 0;
  if ((cmf & 0x0f) !== 8) return false;
  if ((cmf >> 4) > 7) return false;
  return ((cmf << 8) + flg) % 31 === 0;
}

function isPrintableUtf8(bytes: Uint8Array): { isText: boolean; text: string; ratio: number } {
  if (bytes.length === 0) return { isText: true, text: '', ratio: 1 };
  let decoded = '';
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return {
      isText: false,
      text: new TextDecoder('utf-8', { fatal: false }).decode(bytes),
      ratio: 0,
    };
  }

  let printable = 0;
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (
      (code >= 0x20 && code <= 0x7e) ||
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      code >= 0xa0
    ) {
      printable += 1;
    } else if (code === 0x00) {
      return { isText: false, text: decoded, ratio: 0 };
    }
  }

  const ratio = decoded.length > 0 ? printable / decoded.length : 1;
  return {
    isText: ratio >= 0.85,
    text: decoded,
    ratio,
  };
}

function isPlausibleLayerResult(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  if (detectRecognizedMagic(bytes) !== null) return true;
  if (isGzipHeader(bytes) || isZlibHeader(bytes)) return true;
  const utf8 = isPrintableUtf8(bytes);
  return utf8.isText && utf8.ratio >= 0.85;
}

async function decompressStreamBytes(
  bytes: Uint8Array,
  format: 'gzip' | 'deflate' | 'deflate-raw',
  maxOutputBytes = 10 * 1024 * 1024,
): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const ds = new DecompressionStream(format);
    const writer = ds.writable.getWriter();
    const reader = ds.readable.getReader();

    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);

    const writePromise = writer
      .write(copy)
      .then(() => writer.close())
      .catch(() => undefined);

    const chunks: Uint8Array[] = [];
    let total = 0;
    const readPromise = (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        if (total + value.byteLength > maxOutputBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error('Decompressed output exceeds safety limit');
        }
        chunks.push(value);
        total += value.byteLength;
      }
    })();

    await Promise.all([writePromise, readPromise]);
    if (total === 0) return null;

    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  } catch {
    return null;
  }
}

function tryDecodeUrl(text: string): Uint8Array | null {
  const trimmed = text.trim();
  if (!/%[0-9a-fA-F]{2}/.test(trimmed)) return null;
  try {
    const decoded = decodeURIComponent(trimmed);
    if (decoded === trimmed) return null;
    return new TextEncoder().encode(decoded);
  } catch {
    // Fallback byte-level percent decode
    const out: number[] = [];
    let changed = false;
    for (let i = 0; i < trimmed.length; i += 1) {
      if (
        trimmed[i] === '%' &&
        i + 2 < trimmed.length &&
        /^[0-9a-fA-F]{2}$/.test(trimmed.slice(i + 1, i + 3))
      ) {
        out.push(Number.parseInt(trimmed.slice(i + 1, i + 3), 16));
        i += 2;
        changed = true;
      } else {
        out.push(trimmed.charCodeAt(i) & 0xff);
      }
    }
    return changed ? Uint8Array.from(out) : null;
  }
}

function tryDecodeBinaryBits(text: string): Uint8Array | null {
  const trimmed = text.trim();
  if (!/^[01\s,;:|/]+$/.test(trimmed)) return null;
  const bits = trimmed.replace(/[\s,;:|/]+/g, '');
  if (bits.length < 16 || bits.length % 8 !== 0) return null;
  const out = new Uint8Array(bits.length / 8);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  }
  return out;
}

function tryDecodeOctal(text: string): Uint8Array | null {
  const trimmed = text.trim();
  const escapedMatches = trimmed.match(/^(?:\\[0-7]{3})+$/);
  if (escapedMatches) {
    const parts = trimmed.slice(1).split('\\');
    const nums = parts.map((p) => Number.parseInt(p, 8));
    if (nums.length >= 2 && nums.every((n) => n <= 255)) {
      return Uint8Array.from(nums);
    }
  }

  if (!/^[0-7\s,;:|\\]+$/.test(trimmed)) return null;
  const tokens = trimmed.split(/[\s,;:|\\]+/).filter(Boolean);
  if (tokens.length < 4) return null;
  if (!tokens.every((t) => t.length >= 2 && t.length <= 3 && /^[0-7]+$/.test(t))) {
    return null;
  }
  const nums = tokens.map((t) => Number.parseInt(t, 8));
  if (nums.some((n) => n > 255)) return null;
  return Uint8Array.from(nums);
}

function tryDecodeHex(text: string): Uint8Array | null {
  const trimmed = text.trim();
  const hasExplicitPrefix = /(?:0x|\\x)/i.test(trimmed);
  const tokens = trimmed.split(/[\s,;:-]+/).filter(Boolean);

  let hexStr = '';
  if (tokens.length === 1) {
    hexStr = trimmed.replace(/^(?:0x|\\x)/i, '');
  } else if (
    tokens.length >= 4 &&
    tokens.every((t) => /^(?:0x|\\x)?[0-9a-fA-F]{2}$/.test(t))
  ) {
    hexStr = tokens.map((t) => t.replace(/^(?:0x|\\x)/i, '')).join('');
  } else if (hasExplicitPrefix && /^(?:(?:0x|\\x)[0-9a-fA-F]{2}[\s,;:-]*)+$/.test(trimmed)) {
    hexStr = trimmed.replace(/(?:0x|\\x|[\s,;:-])+/gi, '');
  } else {
    return null;
  }

  if (hexStr.length < 8 || hexStr.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hexStr)) {
    return null;
  }
  const out = new Uint8Array(hexStr.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hexStr.slice(i * 2, i * 2 + 2), 16);
  }
  return isPlausibleLayerResult(out) ? out : null;
}

function tryDecodeBase32(text: string): Uint8Array | null {
  const clean = text.trim().replace(/\s+/g, '');
  if (clean.length < 8 || !/^[A-Za-z2-7]+=*$/.test(clean)) return null;
  if (clean.length % 8 !== 0 && !clean.endsWith('=')) return null;

  // Reject purely alphabetic lowercase English words unless padded
  const hasDigitsOrPad = /[2-7=]/.test(clean);
  const upper = clean.toUpperCase();
  if (!hasDigitsOrPad && clean !== upper) return null;

  const stripped = upper.replace(/=+$/, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < stripped.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(stripped[i] ?? '');
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const bytes = Uint8Array.from(out);
  return isPlausibleLayerResult(bytes) ? bytes : null;
}

function tryDecodeBase64Variant(text: string): { kind: 'Base64' | 'Base64URL'; bytes: Uint8Array } | null {
  const clean = text.trim().replace(/\s+/g, '');
  if (clean.length < 4) return null;

  const isUrl = /[-_]/.test(clean) && !/[+/]/.test(clean);
  if (isUrl) {
    if (!/^[A-Za-z0-9_-]{4,}={0,2}$/.test(clean)) return null;
  } else {
    if (!/^[A-Za-z0-9+/]{4,}={0,2}$/.test(clean)) return null;
  }

  // Require >= 8 chars unless explicit '=' padding is present to avoid short word false hits
  if (clean.length < 8 && !clean.includes('=')) return null;

  try {
    const bytes = base64ToBytes(clean);
    if (!isPlausibleLayerResult(bytes)) return null;
    // Re-encode check to ensure canonical base64 characters weren't malformed length % 4 === 1
    if (clean.replace(/=+$/, '').length % 4 === 1) return null;
    return {
      kind: isUrl ? 'Base64URL' : 'Base64',
      bytes,
    };
  } catch {
    return null;
  }
}

function tryDecodeAscii85(text: string): Uint8Array | null {
  const trimmed = text.trim();
  const wrapped = trimmed.startsWith('<~') && trimmed.endsWith('~>');
  const body = (wrapped ? trimmed.slice(2, -2) : trimmed).replace(/\s+/g, '');
  if (body.length < 2) return null;

  const out: number[] = [];
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (ch === 'z') {
      out.push(0, 0, 0, 0);
      i += 1;
      continue;
    }
    const group: number[] = [];
    for (let k = 0; k < 5 && i < body.length; k += 1) {
      const code = body.charCodeAt(i);
      if (code < 33 || code > 117) return null;
      group.push(code - 33);
      i += 1;
    }
    if (group.length < 2) return null;
    const origLen = group.length;
    while (group.length < 5) group.push(84);

    let acc = 0;
    for (const digit of group) {
      acc = acc * 85 + digit;
    }
    if (acc > 0xffffffff) return null;

    const bytes = [
      (acc >>> 24) & 0xff,
      (acc >>> 16) & 0xff,
      (acc >>> 8) & 0xff,
      acc & 0xff,
    ];
    for (let b = 0; b < origLen - 1; b += 1) {
      out.push(bytes[b] ?? 0);
    }
  }

  const result = Uint8Array.from(out);
  if (wrapped) return result.length > 0 ? result : null;
  if (result.length < 4) return null;
  return isPlausibleLayerResult(result) ? result : null;
}

function tryDecodeRfc1924Base85(text: string): Uint8Array | null {
  const clean = text.trim().replace(/\s+/g, '');
  if (clean.length < 5) return null;
  for (let i = 0; i < clean.length; i += 1) {
    if (!RFC1924_ALPHABET.includes(clean[i] ?? '')) return null;
  }
  const out: number[] = [];
  let i = 0;
  while (i < clean.length) {
    const chunkLen = Math.min(5, clean.length - i);
    if (chunkLen < 2) return null;
    const group: number[] = [];
    for (let k = 0; k < chunkLen; k += 1) {
      group.push(RFC1924_ALPHABET.indexOf(clean[i + k] ?? ''));
    }
    while (group.length < 5) group.push(84);
    let acc = 0;
    for (const d of group) {
      acc = acc * 85 + d;
    }
    if (acc > 0xffffffff) return null;
    const bytes = [
      (acc >>> 24) & 0xff,
      (acc >>> 16) & 0xff,
      (acc >>> 8) & 0xff,
      acc & 0xff,
    ];
    for (let b = 0; b < chunkLen - 1; b += 1) {
      out.push(bytes[b] ?? 0);
    }
    i += chunkLen;
  }
  const result = Uint8Array.from(out);
  return result.length >= 4 && isPlausibleLayerResult(result) ? result : null;
}

function shouldSkipRawBase85(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.startsWith('<~') && trimmed.endsWith('~>')) return false;
  if (FLAG_PATTERN_RE.test(trimmed)) return true;
  if (/\s/.test(trimmed) && /[a-z]{2,}\s+[a-z]{2,}/i.test(trimmed)) return true;
  // Require at least one non-alphanumeric Base85 symbol so ordinary words don't trigger Base85
  return !/[!#$%&()*+\-;<=>?@^_`{|}~]/.test(trimmed);
}

function fingerprintBytes(bytes: Uint8Array): string {
  const head = bytesToHex(bytes.subarray(0, 24), '');
  const tail = bytesToHex(bytes.subarray(Math.max(0, bytes.length - 16)), '');
  return `${bytes.length}:${head}:${tail}`;
}

async function decodeNextLayer(
  bytes: Uint8Array,
): Promise<{ encoding: string; nextBytes: Uint8Array } | null> {
  if (isGzipHeader(bytes)) {
    const out = await decompressStreamBytes(bytes, 'gzip');
    if (out && out.length > 0) {
      return { encoding: 'Gzip', nextBytes: out };
    }
  }

  if (isZlibHeader(bytes)) {
    const out =
      (await decompressStreamBytes(bytes, 'deflate')) ??
      (await decompressStreamBytes(bytes, 'deflate-raw'));
    if (out && out.length > 0) {
      return { encoding: 'Zlib / Deflate', nextBytes: out };
    }
  }

  const utf8 = isPrintableUtf8(bytes);
  if (!utf8.isText) return null;

  const text = utf8.text.trim();
  if (!text) return null;

  if (text.startsWith('<~') && text.endsWith('~>')) {
    const a85 = tryDecodeAscii85(text);
    if (a85) return { encoding: 'ASCII85', nextBytes: a85 };
  }

  const urlBytes = tryDecodeUrl(text);
  if (urlBytes && isPlausibleLayerResult(urlBytes)) {
    return { encoding: 'URL-Encoding', nextBytes: urlBytes };
  }

  const binBytes = tryDecodeBinaryBits(text);
  if (binBytes && isPlausibleLayerResult(binBytes)) {
    return { encoding: 'Binary (8-bit)', nextBytes: binBytes };
  }

  const octBytes = tryDecodeOctal(text);
  if (octBytes && isPlausibleLayerResult(octBytes)) {
    return { encoding: 'Octal', nextBytes: octBytes };
  }

  const hexBytes = tryDecodeHex(text);
  if (hexBytes) {
    return { encoding: 'Hex', nextBytes: hexBytes };
  }

  const b32Bytes = tryDecodeBase32(text);
  if (b32Bytes) {
    return { encoding: 'Base32', nextBytes: b32Bytes };
  }

  const b64Hit = tryDecodeBase64Variant(text);
  if (b64Hit) {
    return { encoding: b64Hit.kind, nextBytes: b64Hit.bytes };
  }

  if (!shouldSkipRawBase85(text)) {
    const a85Raw = tryDecodeAscii85(text);
    if (a85Raw) return { encoding: 'ASCII85', nextBytes: a85Raw };

    const b85Rfc = tryDecodeRfc1924Base85(text);
    if (b85Rfc) return { encoding: 'Base85 (RFC 1924)', nextBytes: b85Rfc };
  }

  return null;
}

export async function unwrapOnion(
  input: string | Uint8Array,
  options: { maxDepth?: number } = {},
): Promise<OnionResult> {
  const maxDepth = Math.min(50, Math.max(1, Math.floor(options.maxDepth ?? 20)));
  let currentBytes: Uint8Array =
    typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);

  const steps: OnionStep[] = [];
  const seen = new Set<string>([fingerprintBytes(currentBytes)]);
  let stoppedReason: OnionResult['stoppedReason'] = 'no_layer';

  for (let depth = 1; depth <= maxDepth; depth += 1) {
    const magicNow = detectRecognizedMagic(currentBytes);
    if (magicNow && !isGzipHeader(currentBytes) && !isZlibHeader(currentBytes)) {
      stoppedReason = 'magic_detected';
      break;
    }

    const utf8Now = isPrintableUtf8(currentBytes);
    if (utf8Now.isText && FLAG_PATTERN_RE.test(utf8Now.text) && !/%[0-9a-fA-F]{2}/.test(utf8Now.text)) {
      stoppedReason = 'plain_text';
      break;
    }

    const decoded = await decodeNextLayer(currentBytes);
    if (!decoded) {
      stoppedReason = utf8Now.isText ? 'plain_text' : 'no_layer';
      break;
    }

    const fp = fingerprintBytes(decoded.nextBytes);
    if (seen.has(fp)) {
      stoppedReason = 'cycle_detected';
      break;
    }
    seen.add(fp);

    const outUtf8 = isPrintableUtf8(decoded.nextBytes);
    const outMagic = detectRecognizedMagic(decoded.nextBytes);

    steps.push({
      depth,
      encoding: decoded.encoding,
      inputBytes: currentBytes.length,
      outputBytes: decoded.nextBytes.length,
      isText: outUtf8.isText,
      textPreview: outUtf8.isText
        ? outUtf8.text.slice(0, 16_384)
        : `[binary ${decoded.nextBytes.length} bytes]`,
      hexPreview: bytesToHex(decoded.nextBytes.subarray(0, 64), ' '),
      base64Payload: bytesToBase64(decoded.nextBytes),
      magic: outMagic,
    });

    currentBytes = decoded.nextBytes;

    if (outMagic && !isGzipHeader(currentBytes) && !isZlibHeader(currentBytes)) {
      stoppedReason = 'magic_detected';
      break;
    }
    if (depth === maxDepth) {
      stoppedReason = 'max_depth';
    }
  }

  const finalUtf8 = isPrintableUtf8(currentBytes);
  const finalMagic = detectRecognizedMagic(currentBytes);

  return {
    steps,
    finalText: finalUtf8.isText ? finalUtf8.text : '',
    finalIsText: finalUtf8.isText,
    finalBytesLength: currentBytes.length,
    finalBase64: bytesToBase64(currentBytes),
    finalHexPreview: bytesToHex(currentBytes.subarray(0, 128), ' '),
    finalMagic,
    stoppedReason,
  };
}
