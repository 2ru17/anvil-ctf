export interface PngChunkInfo {
  index: number;
  offset: number;
  dataOffset: number;
  type: string;
  length: number;
  storedCrc: number;
  computedCrc: number;
  crcValid: boolean;
  details: string;
}

export interface PngIhdrInfo {
  chunkOffset: number;
  dataOffset: number;
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  compression: number;
  filter: number;
  interlace: number;
  storedCrc: number;
  computedCrc: number;
  crcValid: boolean;
  tail5Bytes: Uint8Array;
}

export interface TrailingDataInfo {
  offset: number;
  length: number;
  magic: string;
  hexPreview: string;
  asciiPreview: string;
}

export interface PngStructureResult {
  format: 'png';
  chunks: PngChunkInfo[];
  ihdr: PngIhdrInfo | null;
  iendEndOffset: number | null;
  truncated: boolean;
  trailingData: TrailingDataInfo | null;
}

export interface JpegMarkerInfo {
  index: number;
  offset: number;
  marker: string;
  name: string;
  length: number;
  details: string;
}

export interface JpegDqtTable {
  id: number;
  precisionBits: number;
  values: number[];
  avgValue: number;
  lsbHex: string;
  lsbAscii: string;
  isUnusedCandidate: boolean;
}

export interface JpegStructureResult {
  format: 'jpeg';
  markers: JpegMarkerInfo[];
  markerSummary: { name: string; count: number }[];
  dqtTables: JpegDqtTable[];
  width: number | null;
  height: number | null;
  eoiEndOffset: number | null;
  comments: string[];
  trailingData: TrailingDataInfo | null;
}

export type ImageStructureResult = PngStructureResult | JpegStructureResult;

export interface DimensionCandidate {
  width: number;
  height: number;
  source: 'fast' | 'search';
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IEND_CHUNK_BYTES = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0xffffffff;
  const s = Math.max(0, start);
  const e = Math.min(bytes.length, end);
  for (let i = s; i < e; i += 1) {
    crc = (CRC_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function crcStep(crc: number, byte: number): number {
  return (CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)) >>> 0;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)) >>> 0;
}

function writeUint32BE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

export function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < PNG_MAGIC.length; i += 1) {
    if (bytes[i] !== PNG_MAGIC[i]) return false;
  }
  return true;
}

export function isJpegBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8;
}

export function detectTrailingMagic(bytes: Uint8Array): string {
  if (bytes.length === 0) return 'Empty';
  const hex = Array.from(bytes.subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
  if (hex.startsWith('89504e470d0a1a0a')) return 'PNG image';
  if (hex.startsWith('ffd8ff')) return 'JPEG image';
  if (hex.startsWith('474946383761') || hex.startsWith('474946383961')) return 'GIF image';
  if (hex.startsWith('504b0304') || hex.startsWith('504b0506')) return 'ZIP archive';
  if (hex.startsWith('526172211a07')) return 'RAR archive';
  if (hex.startsWith('377abcaf271c')) return '7z archive';
  if (hex.startsWith('1f8b08')) return 'GZIP stream';
  if (hex.startsWith('425a68')) return 'BZIP2 stream';
  if (hex.startsWith('255044462d')) return 'PDF document';
  if (hex.startsWith('7f454c46')) return 'ELF binary';
  if (hex.startsWith('53514c697465')) return 'SQLite database';
  if (hex.startsWith('424d')) return 'BMP image';

  const checkLen = Math.min(bytes.length, 64);
  let printable = 0;
  for (let i = 0; i < checkLen; i += 1) {
    const b = bytes[i] ?? 0;
    if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) {
      printable += 1;
    }
  }
  if (printable === checkLen) return 'ASCII / UTF-8 text';
  return 'Binary / unknown payload';
}

function buildTrailingInfo(bytes: Uint8Array, offset: number): TrailingDataInfo | null {
  if (offset < 0 || offset >= bytes.length) return null;
  const tail = bytes.subarray(offset);
  const preview = tail.subarray(0, 128);
  const hexPreview = Array.from(preview, (b) => b.toString(16).padStart(2, '0')).join(' ');
  const asciiPreview = Array.from(preview, (b) =>
    b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.',
  ).join('');
  return {
    offset,
    length: tail.length,
    magic: detectTrailingMagic(tail),
    hexPreview,
    asciiPreview,
  };
}

function findBytesPattern(bytes: Uint8Array, pattern: number[], start = 0): number {
  outer: for (let i = Math.max(0, start); i <= bytes.length - pattern.length; i += 1) {
    for (let j = 0; j < pattern.length; j += 1) {
      if (bytes[i + j] !== pattern[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function decodeAsciiText(bytes: Uint8Array, maxLen = 160): string {
  const slice = bytes.subarray(0, maxLen);
  let out = '';
  for (let i = 0; i < slice.length; i += 1) {
    const b = slice[i] ?? 0;
    if (b === 0) out += ': ';
    else if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
    else if (b === 0x0a || b === 0x0d || b === 0x09) out += ' ';
    else out += '.';
  }
  return out.trim();
}

const PNG_COLOR_TYPES: Record<number, string> = {
  0: 'Grayscale',
  2: 'RGB',
  3: 'Indexed',
  4: 'Grayscale+Alpha',
  6: 'RGBA',
};

export function parsePngStructure(bytes: Uint8Array): PngStructureResult | null {
  if (!isPngBytes(bytes)) return null;

  const chunks: PngChunkInfo[] = [];
  let ihdr: PngIhdrInfo | null = null;
  let iendEndOffset: number | null = null;
  let truncated = false;
  let offset = 8;
  let index = 0;

  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const type = String.fromCharCode(
      bytes[offset + 4] ?? 0,
      bytes[offset + 5] ?? 0,
      bytes[offset + 6] ?? 0,
      bytes[offset + 7] ?? 0,
    );

    if (offset + 12 + length > bytes.length) {
      truncated = true;
      break;
    }

    const dataOffset = offset + 8;
    const crcOffset = dataOffset + length;
    const storedCrc = readUint32BE(bytes, crcOffset);
    const computedCrc = crc32(bytes, offset + 4, crcOffset);
    const crcValid = storedCrc === computedCrc;

    let details = '';
    if (type === 'IHDR' && length === 13) {
      const width = readUint32BE(bytes, dataOffset);
      const height = readUint32BE(bytes, dataOffset + 4);
      const bitDepth = bytes[dataOffset + 8] ?? 0;
      const colorType = bytes[dataOffset + 9] ?? 0;
      const compression = bytes[dataOffset + 10] ?? 0;
      const filter = bytes[dataOffset + 11] ?? 0;
      const interlace = bytes[dataOffset + 12] ?? 0;
      ihdr = {
        chunkOffset: offset,
        dataOffset,
        width,
        height,
        bitDepth,
        colorType,
        compression,
        filter,
        interlace,
        storedCrc,
        computedCrc,
        crcValid,
        tail5Bytes: bytes.slice(dataOffset + 8, dataOffset + 13),
      };
      details = `${width}x${height}, ${bitDepth}-bit ${PNG_COLOR_TYPES[colorType] ?? `type ${colorType}`}`;
    } else if (type === 'tEXt' || type === 'iTXt') {
      details = decodeAsciiText(bytes.subarray(dataOffset, crcOffset));
    } else if (type === 'zTXt') {
      const nul = bytes.subarray(dataOffset, crcOffset).indexOf(0);
      const kw = nul >= 0 ? decodeAsciiText(bytes.subarray(dataOffset, dataOffset + nul), 48) : 'zTXt';
      details = `${kw} (zlib compressed, ${length} B)`;
    } else if (type === 'PLTE') {
      details = `${Math.floor(length / 3)} palette entries`;
    } else if (type === 'pHYs' && length === 9) {
      const ppuX = readUint32BE(bytes, dataOffset);
      const ppuY = readUint32BE(bytes, dataOffset + 4);
      details = `${ppuX}x${ppuY} px/unit`;
    }

    chunks.push({
      index,
      offset,
      dataOffset,
      type,
      length,
      storedCrc,
      computedCrc,
      crcValid,
      details,
    });

    offset = crcOffset + 4;
    index += 1;

    if (type === 'IEND') {
      iendEndOffset = offset;
      break;
    }
  }

  if (iendEndOffset === null) {
    const fallbackIend = findBytesPattern(bytes, IEND_CHUNK_BYTES, 8);
    if (fallbackIend >= 0) {
      iendEndOffset = fallbackIend + IEND_CHUNK_BYTES.length;
    }
  }

  const trailingData =
    iendEndOffset !== null && iendEndOffset < bytes.length
      ? buildTrailingInfo(bytes, iendEndOffset)
      : null;

  return {
    format: 'png',
    chunks,
    ihdr,
    iendEndOffset,
    truncated,
    trailingData,
  };
}

function jpegMarkerName(marker: number): string {
  if (marker === 0xd8) return 'SOI';
  if (marker === 0xd9) return 'EOI';
  if (marker === 0xda) return 'SOS';
  if (marker === 0xdb) return 'DQT';
  if (marker === 0xc4) return 'DHT';
  if (marker === 0xdd) return 'DRI';
  if (marker === 0xfe) return 'COM';
  if (marker >= 0xc0 && marker <= 0xc3) return `SOF${marker - 0xc0}`;
  if (marker >= 0xe0 && marker <= 0xef) return `APP${marker - 0xe0}`;
  if (marker >= 0xd0 && marker <= 0xd7) return `RST${marker - 0xd0}`;
  return `0xFF${marker.toString(16).padStart(2, '0').toUpperCase()}`;
}

export function parseJpegStructure(bytes: Uint8Array): JpegStructureResult | null {
  if (!isJpegBytes(bytes)) return null;

  const markers: JpegMarkerInfo[] = [
    {
      index: 0,
      offset: 0,
      marker: 'FFD8',
      name: 'SOI',
      length: 2,
      details: 'Start of Image',
    },
  ];
  const comments: string[] = [];
  const dqtTables: JpegDqtTable[] = [];
  const markerCounts = new Map<string, number>([['SOI', 1]]);
  let width: number | null = null;
  let height: number | null = null;
  let eoiEndOffset: number | null = null;
  let pos = 2;
  let index = 1;

  while (pos + 1 < bytes.length) {
    if (bytes[pos] !== 0xff) {
      pos += 1;
      continue;
    }
    const markerStart = pos;
    while (pos < bytes.length && bytes[pos] === 0xff) {
      pos += 1;
    }
    if (pos >= bytes.length) break;
    const marker = bytes[pos] ?? 0;
    pos += 1;

    if (marker === 0x00) continue;

    const markerHex = `FF${marker.toString(16).padStart(2, '0').toUpperCase()}`;
    const name = jpegMarkerName(marker);
    markerCounts.set(name, (markerCounts.get(name) ?? 0) + 1);

    if (marker === 0xd9) {
      markers.push({
        index,
        offset: markerStart,
        marker: markerHex,
        name,
        length: pos - markerStart,
        details: 'End of Image',
      });
      eoiEndOffset = pos;
      break;
    }

    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      markers.push({
        index,
        offset: markerStart,
        marker: markerHex,
        name,
        length: pos - markerStart,
        details: '',
      });
      index += 1;
      continue;
    }

    if (pos + 2 > bytes.length) break;
    const segLen = readUint16BE(bytes, pos);
    if (segLen < 2 || pos + segLen > bytes.length) break;

    const payloadStart = pos + 2;
    const payloadEnd = pos + segLen;
    let details = '';

    if (marker === 0xdb) {
      let qPos = payloadStart;
      const ids: number[] = [];
      while (qPos < payloadEnd) {
        const pqTq = bytes[qPos] ?? 0;
        const pq = (pqTq >> 4) & 0x0f;
        const tq = pqTq & 0x0f;
        const elemBytes = pq === 0 ? 1 : 2;
        qPos += 1;
        if (qPos + 64 * elemBytes > payloadEnd) break;
        const values: number[] = [];
        let sum = 0;
        for (let k = 0; k < 64; k += 1) {
          const val =
            pq === 0
              ? (bytes[qPos + k] ?? 0)
              : readUint16BE(bytes, qPos + k * 2);
          values.push(val);
          sum += val;
        }
        qPos += 64 * elemBytes;
        const lsbBytes: number[] = [];
        for (let b = 0; b < 8; b += 1) {
          let ch = 0;
          for (let bit = 0; bit < 8; bit += 1) {
            ch = (ch << 1) | ((values[b * 8 + bit] ?? 0) & 1);
          }
          lsbBytes.push(ch);
        }
        const lsbHex = lsbBytes.map((x) => x.toString(16).padStart(2, '0')).join(' ');
        const lsbAscii = lsbBytes
          .map((x) => (x >= 0x20 && x <= 0x7e ? String.fromCharCode(x) : '.'))
          .join('');
        ids.push(tq);
        dqtTables.push({
          id: tq,
          precisionBits: pq === 0 ? 8 : 16,
          values,
          avgValue: Math.round((sum / 64) * 10) / 10,
          lsbHex,
          lsbAscii,
          isUnusedCandidate: tq >= 2,
        });
      }
      details = `Table ID(s): ${ids.join(', ')}`;
    } else if (marker >= 0xc0 && marker <= 0xc2 && segLen >= 8) {
      const precision = bytes[payloadStart] ?? 0;
      const h = readUint16BE(bytes, payloadStart + 1);
      const w = readUint16BE(bytes, payloadStart + 3);
      const comps = bytes[payloadStart + 5] ?? 0;
      height = h;
      width = w;
      details = `${w}x${h}, ${precision}-bit, ${comps} components`;
    } else if (marker === 0xfe) {
      const commentText = decodeAsciiText(bytes.subarray(payloadStart, payloadEnd), 200);
      if (commentText) comments.push(commentText);
      details = commentText;
    } else if (marker >= 0xe0 && marker <= 0xef) {
      details = decodeAsciiText(bytes.subarray(payloadStart, Math.min(payloadEnd, payloadStart + 24)), 24);
    }

    markers.push({
      index,
      offset: markerStart,
      marker: markerHex,
      name,
      length: segLen + 2,
      details,
    });
    index += 1;
    pos = payloadEnd;

    if (marker === 0xda) {
      // Scan entropy stream, skipping stuffed FF 00 and restart markers FF D0..D7
      while (pos + 1 < bytes.length) {
        if (bytes[pos] === 0xff) {
          const next = bytes[pos + 1] ?? 0;
          if (next === 0x00 || next === 0xff || (next >= 0xd0 && next <= 0xd7)) {
            pos += next === 0xff ? 1 : 2;
            continue;
          }
          break;
        }
        pos += 1;
      }
    }
  }

  if (eoiEndOffset === null) {
    const fallback = findBytesPattern(bytes, [0xff, 0xd9], 2);
    if (fallback >= 0) {
      eoiEndOffset = fallback + 2;
    }
  }

  const trailingData =
    eoiEndOffset !== null && eoiEndOffset < bytes.length
      ? buildTrailingInfo(bytes, eoiEndOffset)
      : null;

  const markerSummary = Array.from(markerCounts.entries()).map(([name, count]) => ({
    name,
    count,
  }));

  return {
    format: 'jpeg',
    markers,
    markerSummary,
    dqtTables,
    width,
    height,
    eoiEndOffset,
    comments,
    trailingData,
  };
}

export function buildRepairedPng(
  originalBytes: Uint8Array,
  ihdrDataOffset: number,
  width: number,
  height: number,
): Uint8Array {
  const out = new Uint8Array(originalBytes);
  writeUint32BE(out, ihdrDataOffset, width >>> 0);
  writeUint32BE(out, ihdrDataOffset + 4, height >>> 0);
  const newCrc = crc32(out, ihdrDataOffset - 4, ihdrDataOffset + 13);
  writeUint32BE(out, ihdrDataOffset + 13, newCrc);
  return out;
}

export async function bruteForcePngDimensionsAsync(params: {
  tail5Bytes: Uint8Array;
  storedCrc: number;
  currentWidth: number;
  currentHeight: number;
  maxWidth?: number;
  maxHeight?: number;
  onProgress?: (pct: number) => void;
  signal?: AbortSignal;
}): Promise<DimensionCandidate[]> {
  const maxWidth = Math.max(1, Math.min(16_384, Math.floor(params.maxWidth ?? 4096)));
  const maxHeight = Math.max(1, Math.min(16_384, Math.floor(params.maxHeight ?? 4096)));
  const targetRaw = (params.storedCrc ^ 0xffffffff) >>> 0;
  const t0 = params.tail5Bytes[0] ?? 0;
  const t1 = params.tail5Bytes[1] ?? 0;
  const t2 = params.tail5Bytes[2] ?? 0;
  const t3 = params.tail5Bytes[3] ?? 0;
  const t4 = params.tail5Bytes[4] ?? 0;

  // Precompute CRC state after 'IHDR'
  let crcIhdr = 0xffffffff;
  crcIhdr = crcStep(crcIhdr, 0x49);
  crcIhdr = crcStep(crcIhdr, 0x48);
  crcIhdr = crcStep(crcIhdr, 0x44);
  crcIhdr = crcStep(crcIhdr, 0x52);

  const candidates: DimensionCandidate[] = [];
  const seen = new Set<string>();
  const addMatch = (width: number, height: number, source: 'fast' | 'search') => {
    const key = `${width}x${height}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ width, height, source });
  };

  const checkPair = (w: number, h: number): boolean => {
    let c = crcIhdr;
    c = crcStep(c, (w >>> 24) & 0xff);
    c = crcStep(c, (w >>> 16) & 0xff);
    c = crcStep(c, (w >>> 8) & 0xff);
    c = crcStep(c, w & 0xff);
    c = crcStep(c, (h >>> 24) & 0xff);
    c = crcStep(c, (h >>> 16) & 0xff);
    c = crcStep(c, (h >>> 8) & 0xff);
    c = crcStep(c, h & 0xff);
    c = crcStep(c, t0);
    c = crcStep(c, t1);
    c = crcStep(c, t2);
    c = crcStep(c, t3);
    c = crcStep(c, t4);
    return c === targetRaw;
  };

  // Fast pass 1: single-dimension corruption (height-only or width-only)
  if (params.currentWidth >= 1 && params.currentWidth <= maxWidth) {
    for (let h = 1; h <= maxHeight; h += 1) {
      if (checkPair(params.currentWidth, h)) {
        addMatch(params.currentWidth, h, 'fast');
      }
    }
  }
  if (params.currentHeight >= 1 && params.currentHeight <= maxHeight) {
    for (let w = 1; w <= maxWidth; w += 1) {
      if (checkPair(w, params.currentHeight)) {
        addMatch(w, params.currentHeight, 'fast');
      }
    }
  }

  if (candidates.length > 0) {
    params.onProgress?.(100);
    return candidates;
  }

  // Full 2D search chunked across event loop ticks so UI remains responsive
  const chunkWidths = 128;
  for (let wStart = 1; wStart <= maxWidth; wStart += chunkWidths) {
    if (params.signal?.aborted) break;
    const wEnd = Math.min(maxWidth, wStart + chunkWidths - 1);

    for (let w = wStart; w <= wEnd; w += 1) {
      let cw = crcIhdr;
      cw = crcStep(cw, (w >>> 24) & 0xff);
      cw = crcStep(cw, (w >>> 16) & 0xff);
      cw = crcStep(cw, (w >>> 8) & 0xff);
      cw = crcStep(cw, w & 0xff);

      for (let h = 1; h <= maxHeight; h += 1) {
        let ch = cw;
        ch = crcStep(ch, (h >>> 24) & 0xff);
        ch = crcStep(ch, (h >>> 16) & 0xff);
        ch = crcStep(ch, (h >>> 8) & 0xff);
        ch = crcStep(ch, h & 0xff);
        ch = crcStep(ch, t0);
        ch = crcStep(ch, t1);
        ch = crcStep(ch, t2);
        ch = crcStep(ch, t3);
        ch = crcStep(ch, t4);
        if (ch === targetRaw) {
          addMatch(w, h, 'search');
          if (candidates.length >= 16) {
            params.onProgress?.(100);
            return candidates;
          }
        }
      }
    }

    params.onProgress?.(Math.min(99, Math.round((wEnd / maxWidth) * 100)));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  params.onProgress?.(100);
  return candidates;
}
