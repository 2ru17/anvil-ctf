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

export interface PngStructureResult {
  format: 'png';
  chunks: PngChunkInfo[];
  ihdr: PngIhdrInfo | null;
  iendEndOffset: number | null;
  truncated: boolean;
}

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

  return {
    format: 'png',
    chunks,
    ihdr,
    iendEndOffset,
    truncated,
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
