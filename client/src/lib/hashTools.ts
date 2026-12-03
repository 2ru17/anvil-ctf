export interface HashIdentification {
  raw: string;
  normalized: string;
  formats: string[];
  clientCrackable: boolean;
  johnFormat: string | null;
}

export interface ClientCrackHit {
  hash: string;
  format: string;
  plaintext: string;
}

export interface ClientCrackResult {
  hits: ClientCrackHit[];
  testedCandidates: number;
  durationMs: number;
  cancelled: boolean;
}

function rotl32(val: number, shift: number): number {
  return ((val << shift) | (val >>> (32 - shift))) >>> 0;
}

function toHexLE(words: number[]): string {
  let out = '';
  for (const w of words) {
    for (let b = 0; b < 4; b += 1) {
      out += ((w >>> (b * 8)) & 0xff).toString(16).padStart(2, '0');
    }
  }
  return out;
}

function toHexBE(words: number[]): string {
  let out = '';
  for (const w of words) {
    for (let b = 3; b >= 0; b -= 1) {
      out += ((w >>> (b * 8)) & 0xff).toString(16).padStart(2, '0');
    }
  }
  return out;
}

function padMdBlock(bytes: Uint8Array): Uint8Array {
  const bitLen = bytes.length * 8;
  const totalLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const lo = bitLen >>> 0;
  const hi = Math.floor(bitLen / 0x100000000) >>> 0;
  const dv = new DataView(padded.buffer);
  dv.setUint32(totalLen - 8, lo, true);
  dv.setUint32(totalLen - 4, hi, true);
  return padded;
}

function padShaBlock(bytes: Uint8Array): Uint8Array {
  const bitLen = bytes.length * 8;
  const totalLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const lo = bitLen >>> 0;
  const hi = Math.floor(bitLen / 0x100000000) >>> 0;
  const dv = new DataView(padded.buffer);
  dv.setUint32(totalLen - 8, hi, false);
  dv.setUint32(totalLen - 4, lo, false);
  return padded;
}

export function md4BytesHex(bytes: Uint8Array): string {
  const padded = padMdBlock(bytes);
  const dv = new DataView(padded.buffer);
  let a = 0x67452301;
  let b = 0xefcdab89;
  let c = 0x98badcfe;
  let d = 0x10325476;

  const F = (x: number, y: number, z: number) => (x & y) | (~x & z);
  const G = (x: number, y: number, z: number) => (x & y) | (x & z) | (y & z);
  const H = (x: number, y: number, z: number) => x ^ y ^ z;

  const x = new Uint32Array(16);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i += 1) x[i] = dv.getUint32(off + i * 4, true);
    const aa = a;
    const bb = b;
    const cc = c;
    const dd = d;

    const r1 = [3, 7, 11, 19];
    for (let i = 0; i < 16; i += 4) {
      a = rotl32((a + F(b, c, d) + x[i]!) >>> 0, r1[0]!);
      d = rotl32((d + F(a, b, c) + x[i + 1]!) >>> 0, r1[1]!);
      c = rotl32((c + F(d, a, b) + x[i + 2]!) >>> 0, r1[2]!);
      b = rotl32((b + F(c, d, a) + x[i + 3]!) >>> 0, r1[3]!);
    }

    const r2 = [3, 5, 9, 13];
    for (let i = 0; i < 4; i += 1) {
      a = rotl32((a + G(b, c, d) + x[i]! + 0x5a827999) >>> 0, r2[0]!);
      d = rotl32((d + G(a, b, c) + x[i + 4]! + 0x5a827999) >>> 0, r2[1]!);
      c = rotl32((c + G(d, a, b) + x[i + 8]! + 0x5a827999) >>> 0, r2[2]!);
      b = rotl32((b + G(c, d, a) + x[i + 12]! + 0x5a827999) >>> 0, r2[3]!);
    }

    const r3Order = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];
    const r3 = [3, 9, 11, 15];
    for (let i = 0; i < 16; i += 4) {
      a = rotl32((a + H(b, c, d) + x[r3Order[i]!]! + 0x6ed9eba1) >>> 0, r3[0]!);
      d = rotl32((d + H(a, b, c) + x[r3Order[i + 1]!]! + 0x6ed9eba1) >>> 0, r3[1]!);
      c = rotl32((c + H(d, a, b) + x[r3Order[i + 2]!]! + 0x6ed9eba1) >>> 0, r3[2]!);
      b = rotl32((b + H(c, d, a) + x[r3Order[i + 3]!]! + 0x6ed9eba1) >>> 0, r3[3]!);
    }

    a = (a + aa) >>> 0;
    b = (b + bb) >>> 0;
    c = (c + cc) >>> 0;
    d = (d + dd) >>> 0;
  }

  return toHexLE([a, b, c, d]);
}

export function ntlmHex(text: string): string {
  const utf16 = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    utf16[i * 2] = code & 0xff;
    utf16[i * 2 + 1] = (code >>> 8) & 0xff;
  }
  return md4BytesHex(utf16);
}

const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i += 1) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}
const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

export function md5Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const padded = padMdBlock(bytes);
  const dv = new DataView(padded.buffer);
  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const m = new Uint32Array(16);

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i += 1) m[i] = dv.getUint32(off + i * 4, true);
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i += 1) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const temp = d;
      d = c;
      c = b;
      b = (b + rotl32((a + f + MD5_K[i]! + m[g]!) >>> 0, MD5_S[i]!)) >>> 0;
      a = temp;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  return toHexLE([a0, b0, c0, d0]);
}

export function sha1Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const padded = padShaBlock(bytes);
  const dv = new DataView(padded.buffer);
  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 80; i += 1) {
      w[i] = rotl32(w[i - 3]! ^ w[i - 8]! ^ w[i - 14]! ^ w[i - 16]!, 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i += 1) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl32(a, 5) + f + e + k + w[i]!) >>> 0;
      e = d;
      d = c;
      c = rotl32(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  return toHexBE([h0, h1, h2, h3, h4]);
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(val: number, shift: number): number {
  return ((val >>> shift) | (val << (32 - shift))) >>> 0;
}

export function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const padded = padShaBlock(bytes);
  const dv = new DataView(padded.buffer);
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr32(w[i - 15]!, 7) ^ rotr32(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr32(w[i - 2]!, 17) ^ rotr32(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return toHexBE([h0, h1, h2, h3, h4, h5, h6, h7]);
}

export function identifySingleHash(raw: string): HashIdentification | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(trimmed)) {
    return {
      raw: trimmed,
      normalized: trimmed,
      formats: ['bcrypt'],
      clientCrackable: false,
      johnFormat: 'bcrypt',
    };
  }
  if (/^\$1\$[./A-Za-z0-9]{1,16}\$[./A-Za-z0-9]{22}$/.test(trimmed)) {
    return {
      raw: trimmed,
      normalized: trimmed,
      formats: ['MD5-crypt ($1$)'],
      clientCrackable: false,
      johnFormat: 'md5crypt',
    };
  }
  if (/^\$5\$(?:rounds=\d+\$)?[./A-Za-z0-9]{1,32}\$[./A-Za-z0-9]{43}$/.test(trimmed)) {
    return {
      raw: trimmed,
      normalized: trimmed,
      formats: ['SHA-256-crypt ($5$)'],
      clientCrackable: false,
      johnFormat: 'sha256crypt',
    };
  }
  if (/^\$6\$(?:rounds=\d+\$)?[./A-Za-z0-9]{1,32}\$[./A-Za-z0-9]{86}$/.test(trimmed)) {
    return {
      raw: trimmed,
      normalized: trimmed,
      formats: ['SHA-512-crypt ($6$)'],
      clientCrackable: false,
      johnFormat: 'sha512crypt',
    };
  }
  if (/^\$y\$[./A-Za-z0-9]+\$[./A-Za-z0-9]+\$[./A-Za-z0-9]{20,}$/.test(trimmed)) {
    return {
      raw: trimmed,
      normalized: trimmed,
      formats: ['yescrypt ($y$)'],
      clientCrackable: false,
      johnFormat: 'yescrypt',
    };
  }

  const lmNt = trimmed.match(/^([0-9a-fA-F]{32}):([0-9a-fA-F]{32})$/);
  if (lmNt && lmNt[2]) {
    return {
      raw: trimmed,
      normalized: lmNt[2].toLowerCase(),
      formats: ['NTLM (LM:NT)'],
      clientCrackable: true,
      johnFormat: 'nt',
    };
  }

  if (/^[0-9a-fA-F]{32}$/.test(trimmed)) {
    return {
      raw: trimmed,
      normalized: trimmed.toLowerCase(),
      formats: ['MD5', 'NTLM'],
      clientCrackable: true,
      johnFormat: 'raw-md5',
    };
  }
  if (/^[0-9a-fA-F]{40}$/.test(trimmed)) {
    return {
      raw: trimmed,
      normalized: trimmed.toLowerCase(),
      formats: ['SHA-1'],
      clientCrackable: true,
      johnFormat: 'raw-sha1',
    };
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return {
      raw: trimmed,
      normalized: trimmed.toLowerCase(),
      formats: ['SHA-256'],
      clientCrackable: true,
      johnFormat: 'raw-sha256',
    };
  }
  if (/^[0-9a-fA-F]{128}$/.test(trimmed)) {
    return {
      raw: trimmed,
      normalized: trimmed.toLowerCase(),
      formats: ['SHA-512'],
      clientCrackable: false,
      johnFormat: 'raw-sha512',
    };
  }

  return {
    raw: trimmed,
    normalized: trimmed.toLowerCase(),
    formats: ['Unknown'],
    clientCrackable: false,
    johnFormat: null,
  };
}

export function identifyHashes(rawInput: string): HashIdentification[] {
  const seen = new Set<string>();
  const out: HashIdentification[] = [];
  for (const rawLine of rawInput.split(/[\r\n]+/)) {
    const line = rawLine.trim();
    if (!line || seen.has(line)) continue;
    seen.add(line);
    const id = identifySingleHash(line);
    if (id) out.push(id);
    if (out.length >= 100) break;
  }
  return out;
}

export async function crackHashesClientSide(params: {
  hashes: HashIdentification[];
  candidates: string[];
  includeMutations?: boolean;
  onProgress?: (tested: number, total: number) => void;
  signal?: AbortSignal;
}): Promise<ClientCrackResult> {
  const started = performance.now();
  const crackable = params.hashes.filter((h) => h.clientCrackable);
  if (crackable.length === 0 || params.candidates.length === 0) {
    return { hits: [], testedCandidates: 0, durationMs: 0, cancelled: false };
  }

  const md5Targets = new Map<string, HashIdentification[]>();
  const ntlmTargets = new Map<string, HashIdentification[]>();
  const sha1Targets = new Map<string, HashIdentification[]>();
  const sha256Targets = new Map<string, HashIdentification[]>();

  const addTarget = (map: Map<string, HashIdentification[]>, item: HashIdentification) => {
    const list = map.get(item.normalized) ?? [];
    list.push(item);
    map.set(item.normalized, list);
  };

  for (const h of crackable) {
    if (h.formats.includes('MD5')) addTarget(md5Targets, h);
    if (h.formats.includes('NTLM') || h.formats.includes('NTLM (LM:NT)')) addTarget(ntlmTargets, h);
    if (h.formats.includes('SHA-1')) addTarget(sha1Targets, h);
    if (h.formats.includes('SHA-256')) addTarget(sha256Targets, h);
  }

  const wordSet = new Set<string>();
  const words: string[] = [];
  const pushWord = (w: string) => {
    if (!w || wordSet.has(w) || words.length >= 25_000) return;
    wordSet.add(w);
    words.push(w);
  };

  for (const w of params.candidates) {
    pushWord(w);
    if (params.includeMutations) {
      pushWord(w.toLowerCase());
      pushWord(`${w}123`);
      pushWord(`${w}!`);
    }
  }

  const hits: ClientCrackHit[] = [];
  const solvedRaw = new Set<string>();
  const batchSize = 400;
  let tested = 0;
  let cancelled = false;

  for (let i = 0; i < words.length; i += batchSize) {
    if (params.signal?.aborted) {
      cancelled = true;
      break;
    }
    const end = Math.min(words.length, i + batchSize);
    for (let j = i; j < end; j += 1) {
      const word = words[j]!;
      tested += 1;

      if (md5Targets.size > 0) {
        const d = md5Hex(word);
        const matched = md5Targets.get(d);
        if (matched) {
          for (const item of matched) {
            if (!solvedRaw.has(item.raw)) {
              solvedRaw.add(item.raw);
              hits.push({ hash: item.raw, format: 'MD5', plaintext: word });
            }
          }
        }
      }

      if (ntlmTargets.size > 0) {
        const d = ntlmHex(word);
        const matched = ntlmTargets.get(d);
        if (matched) {
          for (const item of matched) {
            if (!solvedRaw.has(item.raw)) {
              solvedRaw.add(item.raw);
              hits.push({ hash: item.raw, format: 'NTLM', plaintext: word });
            }
          }
        }
      }

      if (sha1Targets.size > 0) {
        const d = sha1Hex(word);
        const matched = sha1Targets.get(d);
        if (matched) {
          for (const item of matched) {
            if (!solvedRaw.has(item.raw)) {
              solvedRaw.add(item.raw);
              hits.push({ hash: item.raw, format: 'SHA-1', plaintext: word });
            }
          }
        }
      }

      if (sha256Targets.size > 0) {
        const d = sha256Hex(word);
        const matched = sha256Targets.get(d);
        if (matched) {
          for (const item of matched) {
            if (!solvedRaw.has(item.raw)) {
              solvedRaw.add(item.raw);
              hits.push({ hash: item.raw, format: 'SHA-256', plaintext: word });
            }
          }
        }
      }

      if (solvedRaw.size >= crackable.length) {
        params.onProgress?.(tested, words.length);
        return {
          hits,
          testedCandidates: tested,
          durationMs: Math.round(performance.now() - started),
          cancelled: false,
        };
      }
    }

    params.onProgress?.(tested, words.length);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  return {
    hits,
    testedCandidates: tested,
    durationMs: Math.round(performance.now() - started),
    cancelled,
  };
}
