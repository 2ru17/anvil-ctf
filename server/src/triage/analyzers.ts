import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  Base64SignatureHit,
  ByteEntropyProfile,
  CheckCategory,
  EntropyWindow,
  ExtractedIndicators,
  MagicMismatch,
} from './types.js';

const BASE64_MAGIC_SIGNATURES: { prefix: string; detectedType: string }[] = [
  { prefix: 'iVBORw0KGgo', detectedType: 'PNG image' },
  { prefix: '/9j/', detectedType: 'JPEG image' },
  { prefix: 'R0lGOD', detectedType: 'GIF image' },
  { prefix: 'Qk', detectedType: 'BMP image' },
  { prefix: 'UEsDB', detectedType: 'ZIP / Office archive' },
  { prefix: 'JVBERi0', detectedType: 'PDF document' },
  { prefix: 'H4sI', detectedType: 'GZIP compressed stream' },
  { prefix: 'UmFyIRo', detectedType: 'RAR archive' },
  { prefix: 'N3q8rycc', detectedType: '7z archive' },
  { prefix: 'f0VMRg', detectedType: 'ELF executable' },
  { prefix: 'TVqQ', detectedType: 'PE/MZ executable' },
  { prefix: 'U1FMaXRl', detectedType: 'SQLite database' },
  { prefix: 'eyJ', detectedType: 'JSON object / JWT segment' },
];

export interface RawFileMetrics {
  sizeBytes: number;
  sha256: string;
  md5: string;
  magicBytesHex: string;
  magicBytesAscii: string;
  magicSignature: string;
}

export function identifyMagicSignature(head: Buffer): string {
  if (head.length === 0) return 'Empty file (0 bytes)';

  const hex = head.subarray(0, 16).toString('hex').toLowerCase();

  if (hex.startsWith('89504e470d0a1a0a')) return 'PNG image';
  if (hex.startsWith('ffd8ff')) return 'JPEG image';
  if (hex.startsWith('474946383761') || hex.startsWith('474946383961')) return 'GIF image';
  if (hex.startsWith('424d')) return 'BMP image';
  if (hex.startsWith('52494646') && head.subarray(8, 12).toString('ascii') === 'WAVE') return 'WAV audio (RIFF)';
  if (hex.startsWith('52494646') && head.subarray(8, 12).toString('ascii') === 'WEBP') return 'WEBP image (RIFF)';
  if (hex.startsWith('4f676753')) return 'OGG audio';
  if (hex.startsWith('664c6143')) return 'FLAC audio';
  if (hex.startsWith('494433') || hex.startsWith('fffb')) return 'MP3 audio';
  if (hex.startsWith('255044462d')) return 'PDF document';
  if (hex.startsWith('504b0304') || hex.startsWith('504b0506') || hex.startsWith('504b0708')) return 'ZIP archive';
  if (hex.startsWith('526172211a07')) return 'RAR archive';
  if (hex.startsWith('377abcaf271c')) return '7z archive';
  if (hex.startsWith('1f8b08')) return 'GZIP stream';
  if (hex.startsWith('425a68')) return 'BZIP2 stream';
  if (hex.startsWith('fd377a585a00')) return 'XZ stream';
  if (hex.startsWith('7f454c46')) return 'ELF binary';
  if (hex.startsWith('4d5a')) return 'PE/DOS executable (MZ)';
  if (hex.startsWith('53514c69746520666f726d6174203300')) return 'SQLite 3 database';
  if (hex.startsWith('d4c3b2a1') || hex.startsWith('a1b2c3d4')) return 'PCAP capture (microsecond)';
  if (hex.startsWith('4d3cb2a1') || hex.startsWith('a1b23c4d')) return 'PCAP capture (nanosecond)';
  if (hex.startsWith('0a0d0d0a')) return 'PCAPNG capture';

  if (head.length >= 263 && head.subarray(257, 262).toString('ascii') === 'ustar') {
    return 'POSIX TAR archive';
  }

  let printable = 0;
  const checkLen = Math.min(head.length, 64);
  for (let i = 0; i < checkLen; i += 1) {
    const b = head[i] ?? 0;
    if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) {
      printable += 1;
    }
  }
  if (printable === checkLen) {
    return 'ASCII / UTF-8 text';
  }

  return 'Binary / unknown signature';
}

export async function computeFileMetrics(filePath: string): Promise<RawFileMetrics> {
  const handle = await fs.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    const sha256 = crypto.createHash('sha256');
    const md5 = crypto.createHash('md5');
    const chunkSize = 65_536;
    const buffer = Buffer.allocUnsafe(chunkSize);
    let firstBytes: Buffer | null = null;
    let offset = 0;

    while (offset < stat.size) {
      const { bytesRead } = await handle.read(buffer, 0, chunkSize, offset);
      if (bytesRead === 0) break;
      const slice = buffer.subarray(0, bytesRead);
      if (firstBytes === null) {
        firstBytes = Buffer.from(slice.subarray(0, 512));
      }
      sha256.update(slice);
      md5.update(slice);
      offset += bytesRead;
    }

    const header = firstBytes ?? Buffer.alloc(0);
    const magicSlice = header.subarray(0, 64);
    const hexPairs: string[] = [];
    let ascii = '';

    for (let i = 0; i < magicSlice.length; i += 1) {
      const byte = magicSlice[i] ?? 0;
      hexPairs.push(byte.toString(16).padStart(2, '0'));
      ascii += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '.';
    }

    return {
      sizeBytes: stat.size,
      sha256: sha256.digest('hex'),
      md5: md5.digest('hex'),
      magicBytesHex: hexPairs.join(' '),
      magicBytesAscii: ascii,
      magicSignature: identifyMagicSignature(header),
    };
  } finally {
    await handle.close();
  }
}

function roundEntropy(value: number): number {
  const clamped = Math.max(0, Math.min(8, value));
  return Math.round(clamped * 1000) / 1000;
}

function entropyFromHistogram(counts: Uint32Array, length: number): number {
  if (length <= 0) return 0;
  let entropy = 0;
  const invLen = 1 / length;
  for (let i = 0; i < 256; i += 1) {
    const count = counts[i] ?? 0;
    if (count === 0) continue;
    const p = count * invLen;
    entropy -= p * Math.log2(p);
  }
  return roundEntropy(entropy);
}

export function computeShannonEntropy(
  bytes: Uint8Array,
  start = 0,
  end = bytes.length,
): number {
  const s = Math.max(0, start);
  const e = Math.min(bytes.length, end);
  if (e <= s) return 0;
  const counts = new Uint32Array(256);
  for (let i = s; i < e; i += 1) {
    const idx = bytes[i] ?? 0;
    counts[idx] = (counts[idx] ?? 0) + 1;
  }
  return entropyFromHistogram(counts, e - s);
}

export async function computeByteEntropy(filePath: string): Promise<ByteEntropyProfile> {
  const handle = await fs.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    const fileSize = stat.size;
    if (fileSize === 0) {
      return {
        windowSize: 256,
        fileSize: 0,
        overall: 0,
        min: 0,
        max: 0,
        highEntropyCount: 0,
        totalWindows: 0,
        bins: [],
      };
    }

    const windowSize = fileSize <= 65_536 ? 256 : 1024;
    const maxBins = 256;
    const expectedWindows = Math.max(1, Math.ceil(fileSize / windowSize));
    const downsample = expectedWindows > maxBins;

    const globalCounts = new Uint32Array(256);
    const winCounts = new Uint32Array(256);
    const directBins: EntropyWindow[] = [];
    const bucketBest: (EntropyWindow | null)[] = downsample
      ? new Array<EntropyWindow | null>(maxBins).fill(null)
      : [];

    const chunkSize = 65_536;
    const buf = Buffer.allocUnsafe(chunkSize);
    let fileOffset = 0;
    let totalBytesRead = 0;
    let winOffset = 0;
    let winLen = 0;
    let winIdx = 0;
    let minEntropy = 8;
    let maxEntropy = 0;
    let highEntropyCount = 0;

    const flushWindow = () => {
      if (winLen === 0) return;
      const e = entropyFromHistogram(winCounts, winLen);
      if (e < minEntropy) minEntropy = e;
      if (e > maxEntropy) maxEntropy = e;
      if (e >= 7.2) highEntropyCount += 1;

      const point: EntropyWindow = {
        offset: winOffset,
        length: winLen,
        entropy: e,
      };

      if (!downsample) {
        directBins.push(point);
      } else {
        const bucketIdx = Math.min(maxBins - 1, Math.floor((winIdx * maxBins) / expectedWindows));
        const existing = bucketBest[bucketIdx];
        if (!existing || e > existing.entropy) {
          bucketBest[bucketIdx] = point;
        }
      }

      winIdx += 1;
      winOffset += winLen;
      winLen = 0;
      winCounts.fill(0);
    };

    while (fileOffset < fileSize) {
      const { bytesRead } = await handle.read(buf, 0, chunkSize, fileOffset);
      if (bytesRead === 0) break;
      for (let i = 0; i < bytesRead; i += 1) {
        const b = buf[i] ?? 0;
        globalCounts[b] = (globalCounts[b] ?? 0) + 1;
        winCounts[b] = (winCounts[b] ?? 0) + 1;
        winLen += 1;
        if (winLen === windowSize) {
          flushWindow();
        }
      }
      fileOffset += bytesRead;
      totalBytesRead += bytesRead;
    }

    flushWindow();

    const bins = downsample
      ? bucketBest.filter((b): b is EntropyWindow => b !== null)
      : directBins;

    return {
      windowSize,
      fileSize: totalBytesRead,
      overall: entropyFromHistogram(globalCounts, totalBytesRead),
      min: winIdx > 0 ? minEntropy : 0,
      max: winIdx > 0 ? maxEntropy : 0,
      highEntropyCount,
      totalWindows: winIdx,
      bins,
    };
  } finally {
    await handle.close();
  }
}

function uniqueCap(matches: Iterable<string>, limit = 60): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of matches) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= limit) break;
  }
  return out;
}

export function scanBase64Signatures(text: string): Base64SignatureHit[] {
  const hits: Base64SignatureHit[] = [];
  const seen = new Set<string>();
  const tokenRe = /[A-Za-z0-9+/]{12,}={0,2}/g;

  for (const match of text.matchAll(tokenRe)) {
    const token = match[0];
    for (const sig of BASE64_MAGIC_SIGNATURES) {
      if (token.startsWith(sig.prefix)) {
        const key = `${sig.prefix}:${token.slice(0, 32)}`;
        if (!seen.has(key)) {
          seen.add(key);
          hits.push({
            prefix: sig.prefix,
            detectedType: sig.detectedType,
            sample: token.length > 96 ? `${token.slice(0, 96)}...` : token,
          });
        }
        break;
      }
    }
    if (hits.length >= 25) break;
  }

  return hits;
}

export function extractIndicators(text: string): ExtractedIndicators {
  const flagRe = /\b[A-Za-z][A-Za-z0-9_-]{1,20}\{[^\r\n{}\s]{2,128}\}/g;
  const urlRe = /https?:\/\/[^\s"'<>`\\]+/gi;
  const emailRe = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
  const ipRe = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
  const jwtRe = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
  const b64Re = /\b(?:[A-Za-z0-9+/]{4}){5,}(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?\b/g;

  const flags = uniqueCap(
    Array.from(text.matchAll(flagRe), (m) => m[0]).filter((candidate) => {
      // Skip common CSS/JS/code template placeholders that are clearly not CTF flags
      return !candidate.startsWith('function{') && !candidate.startsWith('return{');
    }),
    50,
  );

  const urls = uniqueCap(Array.from(text.matchAll(urlRe), (m) => m[0]), 60);
  const emails = uniqueCap(Array.from(text.matchAll(emailRe), (m) => m[0]), 50);
  const ips = uniqueCap(Array.from(text.matchAll(ipRe), (m) => m[0]), 50);
  const jwts = uniqueCap(Array.from(text.matchAll(jwtRe), (m) => m[0]), 25);
  const base64Blobs = uniqueCap(
    Array.from(text.matchAll(b64Re), (m) => m[0]).filter((blob) => blob.length >= 20),
    40,
  );
  const base64Signatures = scanBase64Signatures(text);

  return {
    flags,
    urls,
    emails,
    ips,
    jwts,
    base64Blobs,
    base64Signatures,
  };
}

interface ExtensionSignatureExpectation {
  expectedLabel: string;
  matches: (sigLower: string, mimeLower: string) => boolean;
}

const EXTENSION_SIGNATURE_EXPECTATIONS: Record<string, ExtensionSignatureExpectation> = {
  '.png': {
    expectedLabel: 'PNG image',
    matches: (sig, mime) => sig.includes('png') || mime.includes('image/png'),
  },
  '.jpg': {
    expectedLabel: 'JPEG image',
    matches: (sig, mime) => sig.includes('jpeg') || mime.includes('image/jpeg'),
  },
  '.jpeg': {
    expectedLabel: 'JPEG image',
    matches: (sig, mime) => sig.includes('jpeg') || mime.includes('image/jpeg'),
  },
  '.gif': {
    expectedLabel: 'GIF image',
    matches: (sig, mime) => sig.includes('gif') || mime.includes('image/gif'),
  },
  '.bmp': {
    expectedLabel: 'BMP image',
    matches: (sig, mime) => sig.includes('bmp') || mime.includes('bmp'),
  },
  '.webp': {
    expectedLabel: 'WEBP image',
    matches: (sig, mime) => sig.includes('webp') || mime.includes('image/webp'),
  },
  '.pdf': {
    expectedLabel: 'PDF document',
    matches: (sig, mime) => sig.includes('pdf') || mime.includes('application/pdf'),
  },
  '.zip': {
    expectedLabel: 'ZIP archive',
    matches: (sig, mime) => sig.includes('zip') || mime.includes('zip'),
  },
  '.rar': {
    expectedLabel: 'RAR archive',
    matches: (sig, mime) => sig.includes('rar') || mime.includes('rar'),
  },
  '.7z': {
    expectedLabel: '7z archive',
    matches: (sig, mime) => sig.includes('7z') || mime.includes('7z'),
  },
  '.gz': {
    expectedLabel: 'GZIP stream',
    matches: (sig, mime) => sig.includes('gzip') || mime.includes('gzip'),
  },
  '.bz2': {
    expectedLabel: 'BZIP2 stream',
    matches: (sig, mime) => sig.includes('bzip2') || mime.includes('bzip2'),
  },
  '.xz': {
    expectedLabel: 'XZ stream',
    matches: (sig, mime) => sig.includes('xz') || mime.includes('xz'),
  },
  '.tar': {
    expectedLabel: 'POSIX TAR archive',
    matches: (sig, mime) => sig.includes('tar') || mime.includes('tar'),
  },
  '.pcap': {
    expectedLabel: 'PCAP capture',
    matches: (sig, mime) => sig.includes('pcap') || mime.includes('pcap'),
  },
  '.pcapng': {
    expectedLabel: 'PCAPNG capture',
    matches: (sig, mime) => sig.includes('pcap') || mime.includes('pcap'),
  },
  '.wav': {
    expectedLabel: 'WAV audio',
    matches: (sig, mime) => sig.includes('wav') || mime.includes('wav'),
  },
  '.mp3': {
    expectedLabel: 'MP3 audio',
    matches: (sig, mime) => sig.includes('mp3') || mime.includes('mpeg') || mime.includes('mp3'),
  },
  '.ogg': {
    expectedLabel: 'OGG audio',
    matches: (sig, mime) => sig.includes('ogg') || mime.includes('ogg'),
  },
  '.flac': {
    expectedLabel: 'FLAC audio',
    matches: (sig, mime) => sig.includes('flac') || mime.includes('flac'),
  },
  '.elf': {
    expectedLabel: 'ELF binary',
    matches: (sig, mime) =>
      sig.includes('elf') || mime.includes('elf') || mime.includes('sharedlib') || mime.includes('executable'),
  },
  '.exe': {
    expectedLabel: 'PE/DOS executable (MZ)',
    matches: (sig, mime) =>
      sig.includes('pe/dos') || sig.includes('mz') || mime.includes('dosexec') || mime.includes('msdownload'),
  },
  '.sqlite': {
    expectedLabel: 'SQLite database',
    matches: (sig, mime) => sig.includes('sqlite') || mime.includes('sqlite'),
  },
  '.sqlite3': {
    expectedLabel: 'SQLite database',
    matches: (sig, mime) => sig.includes('sqlite') || mime.includes('sqlite'),
  },
  '.db': {
    expectedLabel: 'SQLite database',
    matches: (sig, mime) => sig.includes('sqlite') || mime.includes('sqlite'),
  },
};

export function detectMagicMismatch(
  sanitizedName: string,
  magicSignature: string,
  detectedMime: string,
): MagicMismatch | null {
  if (!magicSignature || magicSignature === 'Empty file (0 bytes)') {
    return null;
  }

  const ext = path.extname(sanitizedName).toLowerCase();
  if (!ext) {
    return null;
  }

  const expectation = EXTENSION_SIGNATURE_EXPECTATIONS[ext];
  if (!expectation) {
    return null;
  }

  const sigLower = magicSignature.toLowerCase();
  const mimeLower = detectedMime.toLowerCase();
  if (expectation.matches(sigLower, mimeLower)) {
    return null;
  }

  const detected =
    magicSignature !== 'Binary / unknown signature'
      ? `${magicSignature} (${detectedMime})`
      : detectedMime;

  return {
    extension: ext,
    expected: expectation.expectedLabel,
    detected,
  };
}

export function detectDomainTags(
  detectedMime: string,
  magicSignature: string,
  sanitizedName: string,
): CheckCategory[] {
  const tags = new Set<CheckCategory>();
  const mime = detectedMime.toLowerCase();
  const sig = magicSignature.toLowerCase();
  const ext = path.extname(sanitizedName).toLowerCase();

  if (
    mime.startsWith('image/') ||
    sig.includes('png') ||
    sig.includes('jpeg') ||
    sig.includes('gif') ||
    sig.includes('bmp') ||
    sig.includes('webp') ||
    ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.tif', '.tiff'].includes(ext)
  ) {
    tags.add('image');
  }

  if (
    mime.startsWith('audio/') ||
    sig.includes('wav') ||
    sig.includes('mp3') ||
    sig.includes('ogg') ||
    sig.includes('flac') ||
    ['.wav', '.mp3', '.ogg', '.flac'].includes(ext)
  ) {
    tags.add('audio');
  }

  if (
    mime.includes('pcap') ||
    sig.includes('pcap') ||
    ['.pcap', '.pcapng', '.cap'].includes(ext)
  ) {
    tags.add('pcap');
  }

  if (
    mime.includes('zip') ||
    mime.includes('rar') ||
    mime.includes('7z') ||
    mime.includes('tar') ||
    mime.includes('gzip') ||
    mime.includes('bzip2') ||
    mime.includes('xz') ||
    mime.includes('compressed') ||
    sig.includes('archive') ||
    sig.includes('gzip stream') ||
    sig.includes('bzip2 stream') ||
    sig.includes('xz stream') ||
    ['.zip', '.rar', '.7z', '.tar', '.gz', '.tgz', '.bz2', '.xz'].includes(ext)
  ) {
    tags.add('archive');
  }

  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/csv' ||
    mime === 'application/javascript' ||
    mime === 'application/xml' ||
    sig.includes('utf-8 text') ||
    ['.txt', '.csv', '.tsv', '.json', '.jsonl', '.ndjson', '.log', '.md', '.xml', '.yaml', '.yml'].includes(ext)
  ) {
    tags.add('text');
  }

  if (
    mime.includes('sqlite') ||
    sig.includes('sqlite') ||
    ['.sqlite', '.sqlite3', '.db'].includes(ext)
  ) {
    tags.add('sqlite');
  }

  return Array.from(tags);
}

function splitDelimitedRow(line: string, delimiter: string): string[] {
  if (delimiter !== ',') {
    return line.split(delimiter).map((cell) => cell.trim());
  }
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function detectDelimiter(sampleLines: string[]): string | null {
  const candidates = [',', '\t', ';', '|'];
  for (const delim of candidates) {
    const counts = sampleLines.map((l) => splitDelimitedRow(l, delim).length);
    const first = counts[0] ?? 0;
    if (first >= 2 && counts.every((c) => c === first)) {
      return delim;
    }
  }
  return null;
}

export async function analyzeStructuredText(
  filePath: string,
  sanitizedName: string,
  mime: string,
): Promise<{ output: string; summary: string; rawTextSample: string }> {
  const stat = await fs.stat(filePath);
  const maxReadBytes = Math.min(stat.size, 2 * 1024 * 1024);
  const handle = await fs.open(filePath, 'r');
  let text = '';
  try {
    const buf = Buffer.allocUnsafe(maxReadBytes);
    const { bytesRead } = await handle.read(buf, 0, maxReadBytes, 0);
    text = buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }

  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  const nonEmptyLines = lines.filter((l) => l.trim().length > 0);
  const ext = path.extname(sanitizedName).toLowerCase();

  const sections: string[] = [
    `Bytes inspected: ${maxReadBytes} / ${stat.size}`,
    `Total lines: ${lines.length} (${nonEmptyLines.length} non-empty)`,
  ];

  let summary = `${lines.length} lines`;

  const trimmed = text.trim();
  if (ext === '.json' || mime === 'application/json' || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        sections.push(`JSON Type: Array (${parsed.length} items)`);
        if (parsed.length > 0 && typeof parsed[0] === 'object' && parsed[0] !== null) {
          sections.push(`Sample item keys: ${Object.keys(parsed[0] as Record<string, unknown>).join(', ')}`);
        }
        summary = `JSON array (${parsed.length} items)`;
      } else if (typeof parsed === 'object' && parsed !== null) {
        const keys = Object.keys(parsed as Record<string, unknown>);
        sections.push(`JSON Type: Object (${keys.length} top-level keys)`);
        sections.push(`Top-level keys: ${keys.slice(0, 30).join(', ')}`);
        summary = `JSON object (${keys.length} keys)`;
      }
      sections.push('');
      sections.push('--- JSON Preview ---');
      sections.push(JSON.stringify(parsed, null, 2).slice(0, 4096));
    } catch {
      sections.push('JSON parse check: invalid or truncated JSON');
    }
  } else {
    const sample = nonEmptyLines.slice(0, 6);
    const delimiter = detectDelimiter(sample);
    if (delimiter || ext === '.csv' || ext === '.tsv') {
      const activeDelim = delimiter ?? (ext === '.tsv' ? '\t' : ',');
      const delimLabel = activeDelim === '\t' ? 'TAB' : `'${activeDelim}'`;
      const headers = nonEmptyLines[0] ? splitDelimitedRow(nonEmptyLines[0], activeDelim) : [];
      sections.push(`Detected delimiter: ${delimLabel} (${headers.length} columns)`);
      sections.push(`Columns: ${headers.join(' | ')}`);
      sections.push('');
      sections.push('--- Top Rows Preview ---');
      for (const row of nonEmptyLines.slice(0, 12)) {
        sections.push(splitDelimitedRow(row, activeDelim).join(' | '));
      }
      summary = `${lines.length} lines, ${headers.length} cols (${delimLabel})`;
    } else {
      sections.push('');
      sections.push('--- Text Head Preview ---');
      sections.push(lines.slice(0, 25).join('\n'));
    }
  }

  const sigHits = scanBase64Signatures(text);
  sections.push('');
  sections.push('--- Base64 File-Signature Hits ---');
  if (sigHits.length === 0) {
    sections.push('No embedded Base64 magic-byte signatures detected.');
  } else {
    for (const hit of sigHits) {
      sections.push(`[${hit.detectedType}] prefix=${hit.prefix} sample=${hit.sample}`);
    }
    summary += `, ${sigHits.length} b64 sig(s)`;
  }

  return {
    output: sections.join('\n'),
    summary,
    rawTextSample: text,
  };
}
