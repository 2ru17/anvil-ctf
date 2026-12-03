import { autoParseByteStream, type ByteStreamFormat } from './byteStreamParser';
import { bytesToHex } from './encoding';

const ENGLISH_FREQ: Record<string, number> = {
  a: 0.08167,
  b: 0.01492,
  c: 0.02782,
  d: 0.04253,
  e: 0.12702,
  f: 0.02228,
  g: 0.02015,
  h: 0.06094,
  i: 0.06966,
  j: 0.00153,
  k: 0.00772,
  l: 0.04025,
  m: 0.02406,
  n: 0.06749,
  o: 0.07507,
  p: 0.01929,
  q: 0.00095,
  r: 0.05987,
  s: 0.06327,
  t: 0.09056,
  u: 0.02758,
  v: 0.00978,
  w: 0.0236,
  x: 0.0015,
  y: 0.01974,
  z: 0.00074,
};

const VALID_AFFINE_A = [1, 3, 5, 7, 9, 11, 15, 17, 19, 21, 23, 25] as const;

export type CipherInputFormat = ByteStreamFormat;

export function scoreEnglishText(text: string): number {
  if (!text) return -1000;
  let score = 0;
  let letters = 0;
  let printable = 0;
  let control = 0;

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code >= 32 && code <= 126) || code === 10 || code === 13 || code === 9) {
      printable += 1;
    } else {
      control += 1;
      score -= 8;
    }

    const ch = text[i] ?? '';
    const lower = ch.toLowerCase();
    if (lower >= 'a' && lower <= 'z') {
      letters += 1;
      score += (ENGLISH_FREQ[lower] ?? 0.001) * 180;
    } else if (ch === ' ') {
      score += 4.5;
    } else if (ch >= '0' && ch <= '9') {
      score += 1.2;
    } else if ('_{}-.,!?:;\'"()[]'.includes(ch)) {
      score += 0.6;
    } else if (code >= 32 && code <= 126) {
      score -= 0.8;
    }
  }

  const len = text.length;
  const printableRatio = printable / len;
  if (printableRatio < 0.75) {
    score -= (1 - printableRatio) * len * 12;
  }
  if (control === 0 && letters > 0) {
    score += 15;
  }

  if (/\b(?:flag|ctf|key|pass|secret)\{[^\r\n{}]+\}/i.test(text)) {
    score += 220;
  }
  const commonHits = text.match(/\b(?:the|and|for|that|with|this|from|flag|is|to|of|in)\b/gi);
  if (commonHits) {
    score += commonHits.length * 14;
  }

  return Math.round(score * 100) / 100;
}

export function parseCipherInput(input: string, format: CipherInputFormat = 'auto'): Uint8Array {
  return autoParseByteStream(input, format);
}

function bytesToDisplayString(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function keyBytesToAscii(key: Uint8Array): string {
  return Array.from(key, (b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.')).join('');
}

export interface SingleByteXorCandidate {
  key: number;
  keyHex: string;
  keyChar: string;
  plaintext: string;
  score: number;
}

export function bruteSingleByteXor(bytes: Uint8Array): SingleByteXorCandidate[] {
  if (bytes.length === 0) return [];
  const results: SingleByteXorCandidate[] = [];
  for (let key = 0; key <= 255; key += 1) {
    const out = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i += 1) {
      out[i] = (bytes[i] ?? 0) ^ key;
    }
    const plaintext = bytesToDisplayString(out);
    results.push({
      key,
      keyHex: `0x${key.toString(16).padStart(2, '0')}`,
      keyChar: key >= 0x20 && key <= 0x7e ? String.fromCharCode(key) : '.',
      plaintext,
      score: scoreEnglishText(plaintext),
    });
  }
  results.sort((a, b) => b.score - a.score);
  return results;
}

function popcountByte(n: number): number {
  let v = n & 0xff;
  let count = 0;
  while (v > 0) {
    v &= v - 1;
    count += 1;
  }
  return count;
}

export function hammingDistanceBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  let dist = 0;
  for (let i = 0; i < len; i += 1) {
    dist += popcountByte((a[i] ?? 0) ^ (b[i] ?? 0));
  }
  return dist;
}

export interface KeyLengthEstimate {
  keyLength: number;
  normalizedDistance: number;
}

export function estimateXorKeyLengths(
  bytes: Uint8Array,
  minLen = 2,
  maxLen = 40,
): KeyLengthEstimate[] {
  const sampleLen = Math.min(bytes.length, 4096);
  const upper = Math.min(maxLen, Math.floor(sampleLen / 2));
  const estimates: KeyLengthEstimate[] = [];
  for (let k = Math.max(1, minLen); k <= upper; k += 1) {
    let totalDist = 0;
    let totalPairs = 0;
    for (let lag = 1; lag <= 4; lag += 1) {
      const shift = lag * k;
      if (shift >= sampleLen) break;
      for (let i = 0; i < sampleLen - shift; i += 1) {
        totalDist += popcountByte((bytes[i] ?? 0) ^ (bytes[i + shift] ?? 0));
        totalPairs += 1;
      }
    }
    if (totalPairs > 0) {
      estimates.push({
        keyLength: k,
        normalizedDistance: Math.round((totalDist / totalPairs) * 10000) / 10000,
      });
    }
  }
  estimates.sort((a, b) => a.normalizedDistance - b.normalizedDistance || a.keyLength - b.keyLength);
  return estimates;
}

export function applyRepeatingXor(bytes: Uint8Array, keyBytes: Uint8Array): Uint8Array {
  if (bytes.length === 0 || keyBytes.length === 0) return new Uint8Array(bytes);
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    out[i] = (bytes[i] ?? 0) ^ (keyBytes[i % keyBytes.length] ?? 0);
  }
  return out;
}

export interface RepeatingXorSolution {
  keyLength: number;
  keyBytes: Uint8Array;
  keyHex: string;
  keyAscii: string;
  plaintext: string;
  score: number;
}

export function breakRepeatingKeyXor(
  bytes: Uint8Array,
  keyLength: number,
): RepeatingXorSolution {
  const kLen = Math.max(1, Math.min(keyLength, bytes.length));
  const keyBytes = new Uint8Array(kLen);

  for (let col = 0; col < kLen; col += 1) {
    const slice: number[] = [];
    for (let i = col; i < bytes.length; i += kLen) {
      slice.push(bytes[i] ?? 0);
    }
    const colBest = bruteSingleByteXor(Uint8Array.from(slice))[0];
    keyBytes[col] = colBest ? colBest.key : 0;
  }

  const decrypted = applyRepeatingXor(bytes, keyBytes);
  const plaintext = bytesToDisplayString(decrypted);
  return {
    keyLength: kLen,
    keyBytes,
    keyHex: bytesToHex(keyBytes, ''),
    keyAscii: keyBytesToAscii(keyBytes),
    plaintext,
    score: scoreEnglishText(plaintext),
  };
}

export interface CribDragHit {
  offset: number;
  keyFragmentHex: string;
  keyFragmentAscii: string;
  inferredFullKeyAscii: string | null;
  inferredFullKeyHex: string | null;
  fullDecryption: string | null;
  score: number;
}

function isPrintableKeyByte(b: number): boolean {
  return b >= 0x20 && b <= 0x7e;
}

export function cribDragXor(
  bytes: Uint8Array,
  crib: string,
  keyLengthHint?: number,
): CribDragHit[] {
  const cribBytes = new TextEncoder().encode(crib);
  if (cribBytes.length === 0 || bytes.length < cribBytes.length) return [];

  const hits: CribDragHit[] = [];
  for (let offset = 0; offset <= bytes.length - cribBytes.length; offset += 1) {
    const frag = new Uint8Array(cribBytes.length);
    let printableCount = 0;
    for (let j = 0; j < cribBytes.length; j += 1) {
      const kByte = (bytes[offset + j] ?? 0) ^ (cribBytes[j] ?? 0);
      frag[j] = kByte;
      if (isPrintableKeyByte(kByte)) printableCount += 1;
    }

    const keyFragAscii = keyBytesToAscii(frag);
    const keyFragHex = bytesToHex(frag, '');

    let inferredFullKeyAscii: string | null = null;
    let inferredFullKeyHex: string | null = null;
    let fullDecryption: string | null = null;
    let score = (printableCount / frag.length) * 100;

    if (keyLengthHint && keyLengthHint > 0 && keyLengthHint <= cribBytes.length) {
      // Align key fragment modulo keyLengthHint
      const candidateKey = new Uint8Array(keyLengthHint);
      let consistent = true;
      const seenAtSlot = new Map<number, number>();
      for (let j = 0; j < frag.length; j += 1) {
        const slot = (offset + j) % keyLengthHint;
        const val = frag[j] ?? 0;
        if (seenAtSlot.has(slot) && seenAtSlot.get(slot) !== val) {
          consistent = false;
          break;
        }
        seenAtSlot.set(slot, val);
        candidateKey[slot] = val;
      }
      if (consistent && seenAtSlot.size === keyLengthHint) {
        inferredFullKeyAscii = keyBytesToAscii(candidateKey);
        inferredFullKeyHex = bytesToHex(candidateKey, '');
        fullDecryption = bytesToDisplayString(applyRepeatingXor(bytes, candidateKey));
        score = scoreEnglishText(fullDecryption) + (printableCount === frag.length ? 40 : 0);
      }
    } else if (/^[a-zA-Z0-9_-]{3,}$/.test(keyFragAscii)) {
      score += 40;
    }

    hits.push({
      offset,
      keyFragmentHex: keyFragHex,
      keyFragmentAscii: keyFragAscii,
      inferredFullKeyAscii,
      inferredFullKeyHex,
      fullDecryption,
      score: Math.round(score * 100) / 100,
    });
  }

  hits.sort((a, b) => b.score - a.score);
  return hits;
}

export interface CaesarCandidate {
  shift: number;
  plaintext: string;
  score: number;
}

export function caesarShift(text: string, shift: number): string {
  const norm = ((shift % 26) + 26) % 26;
  return text.replace(/[a-zA-Z]/g, (ch) => {
    const base = ch >= 'a' ? 97 : 65;
    return String.fromCharCode(((ch.charCodeAt(0) - base + norm) % 26) + base);
  });
}

export function bruteCaesar(text: string): CaesarCandidate[] {
  if (!text) return [];
  const out: CaesarCandidate[] = [];
  for (let shift = 1; shift <= 25; shift += 1) {
    // Decrypting by shifting backwards by shift (or equivalently ROT1..25 forward)
    const plaintext = caesarShift(text, shift);
    out.push({
      shift,
      plaintext,
      score: scoreEnglishText(plaintext),
    });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

export function vigenereDecrypt(text: string, key: string): string {
  const cleanKey = key.replace(/[^a-zA-Z]/g, '').toUpperCase();
  if (!cleanKey) return text;
  let ki = 0;
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? '';
    if (/[a-zA-Z]/.test(ch)) {
      const base = ch >= 'a' ? 97 : 65;
      const shift = cleanKey.charCodeAt(ki % cleanKey.length) - 65;
      out += String.fromCharCode(((ch.charCodeAt(0) - base - shift + 26) % 26) + base);
      ki += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

export function vigenereEncrypt(text: string, key: string): string {
  const cleanKey = key.replace(/[^a-zA-Z]/g, '').toUpperCase();
  if (!cleanKey) return text;
  let ki = 0;
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? '';
    if (/[a-zA-Z]/.test(ch)) {
      const base = ch >= 'a' ? 97 : 65;
      const shift = cleanKey.charCodeAt(ki % cleanKey.length) - 65;
      out += String.fromCharCode(((ch.charCodeAt(0) - base + shift) % 26) + base);
      ki += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

function indexOfCoincidence(letters: string): number {
  const n = letters.length;
  if (n < 2) return 0;
  const counts = new Uint32Array(26);
  for (let i = 0; i < n; i += 1) {
    const idx = letters.charCodeAt(i) - 65;
    if (idx >= 0 && idx < 26) {
      counts[idx] = (counts[idx] ?? 0) + 1;
    }
  }
  let num = 0;
  for (let i = 0; i < 26; i += 1) {
    const c = counts[i] ?? 0;
    num += c * (c - 1);
  }
  return num / (n * (n - 1));
}

export interface VigenereKeyLengthEstimate {
  keyLength: number;
  ioc: number;
}

export function estimateVigenereKeyLengths(
  text: string,
  maxLen = 20,
): VigenereKeyLengthEstimate[] {
  const alpha = text.replace(/[^a-zA-Z]/g, '').toUpperCase();
  if (alpha.length < 4) return [];
  const upper = Math.min(maxLen, Math.floor(alpha.length / 2));
  const estimates: VigenereKeyLengthEstimate[] = [];

  for (let kLen = 1; kLen <= upper; kLen += 1) {
    let iocSum = 0;
    let validCols = 0;
    for (let col = 0; col < kLen; col += 1) {
      let colStr = '';
      for (let i = col; i < alpha.length; i += kLen) {
        colStr += alpha[i] ?? '';
      }
      if (colStr.length >= 2) {
        iocSum += indexOfCoincidence(colStr);
        validCols += 1;
      }
    }
    if (validCols > 0) {
      estimates.push({
        keyLength: kLen,
        ioc: Math.round((iocSum / validCols) * 10000) / 10000,
      });
    }
  }

  // Sort closest to English IoC (~0.0667), slightly preferring higher IoC & shorter period ties
  estimates.sort((a, b) => b.ioc - a.ioc || a.keyLength - b.keyLength);
  return estimates;
}

export interface VigenereSolution {
  keyLength: number;
  key: string;
  ioc: number;
  plaintext: string;
  score: number;
}

function solveVigenereForLength(text: string, alpha: string, kLen: number, ioc: number): VigenereSolution {
  let recoveredKey = '';
  for (let col = 0; col < kLen; col += 1) {
    const counts = new Uint32Array(26);
    let total = 0;
    for (let i = col; i < alpha.length; i += kLen) {
      const idx = alpha.charCodeAt(i) - 65;
      if (idx >= 0 && idx < 26) {
        counts[idx] = (counts[idx] ?? 0) + 1;
        total += 1;
      }
    }

    let bestShift = 0;
    let bestChi = Number.POSITIVE_INFINITY;
    for (let shift = 0; shift < 26; shift += 1) {
      let chi = 0;
      for (let j = 0; j < 26; j += 1) {
        const obs = counts[(j + shift) % 26] ?? 0;
        const letter = String.fromCharCode(97 + j);
        const exp = Math.max(1e-6, (ENGLISH_FREQ[letter] ?? 0.001) * Math.max(1, total));
        const diff = obs - exp;
        chi += (diff * diff) / exp;
      }
      if (chi < bestChi) {
        bestChi = chi;
        bestShift = shift;
      }
    }
    recoveredKey += String.fromCharCode(65 + bestShift);
  }

  const plaintext = vigenereDecrypt(text, recoveredKey);
  return {
    keyLength: kLen,
    key: recoveredKey,
    ioc,
    plaintext,
    score: scoreEnglishText(plaintext),
  };
}

export function attackVigenere(
  text: string,
  explicitKeyLength?: number,
): VigenereSolution[] {
  const alpha = text.replace(/[^a-zA-Z]/g, '').toUpperCase();
  if (alpha.length < 4) return [];

  if (explicitKeyLength && explicitKeyLength >= 1) {
    const bounded = Math.min(explicitKeyLength, alpha.length);
    const est = estimateVigenereKeyLengths(text, bounded).find((e) => e.keyLength === bounded);
    return [solveVigenereForLength(text, alpha, bounded, est?.ioc ?? 0)];
  }

  const estimates = estimateVigenereKeyLengths(text, 16);
  const topCandidates = estimates.slice(0, 6);
  const solutions = topCandidates.map((cand) =>
    solveVigenereForLength(text, alpha, cand.keyLength, cand.ioc),
  );
  solutions.sort((a, b) => b.score - a.score);
  return solutions;
}

export function atbashTransform(text: string): string {
  return text.replace(/[a-zA-Z]/g, (ch) => {
    const base = ch >= 'a' ? 97 : 65;
    return String.fromCharCode(base + (25 - (ch.charCodeAt(0) - base)));
  });
}

export interface RailFenceCandidate {
  rails: number;
  plaintext: string;
  score: number;
}

export function decryptRailFence(cipher: string, rails: number): string {
  if (rails <= 1 || cipher.length <= 1 || rails >= cipher.length) return cipher;
  const pattern: number[] = [];
  let row = 0;
  let dir = 1;
  for (let i = 0; i < cipher.length; i += 1) {
    pattern.push(row);
    if (row === 0) dir = 1;
    else if (row === rails - 1) dir = -1;
    row += dir;
  }

  const counts = new Uint32Array(rails);
  for (const r of pattern) {
    counts[r] = (counts[r] ?? 0) + 1;
  }

  const railSlices: string[] = [];
  let cursor = 0;
  for (let r = 0; r < rails; r += 1) {
    const len = counts[r] ?? 0;
    railSlices.push(cipher.slice(cursor, cursor + len));
    cursor += len;
  }

  const indices = new Uint32Array(rails);
  let out = '';
  for (const r of pattern) {
    const pos = indices[r] ?? 0;
    out += railSlices[r]?.[pos] ?? '';
    indices[r] = pos + 1;
  }
  return out;
}

export function bruteRailFence(
  cipher: string,
  minRails = 2,
  maxRails = 10,
): RailFenceCandidate[] {
  if (!cipher) return [];
  const results: RailFenceCandidate[] = [];
  const upper = Math.min(maxRails, Math.max(minRails, cipher.length));
  for (let rails = Math.max(2, minRails); rails <= upper; rails += 1) {
    const plaintext = decryptRailFence(cipher, rails);
    results.push({
      rails,
      plaintext,
      score: scoreEnglishText(plaintext),
    });
  }
  results.sort((a, b) => b.score - a.score);
  return results;
}

export interface AffineCandidate {
  a: number;
  b: number;
  plaintext: string;
  score: number;
}

function modInverse26(a: number): number {
  for (let x = 1; x < 26; x += 1) {
    if ((a * x) % 26 === 1) return x;
  }
  return 1;
}

export function decryptAffine(text: string, a: number, b: number): string {
  const aInv = modInverse26(a);
  return text.replace(/[a-zA-Z]/g, (ch) => {
    const base = ch >= 'a' ? 97 : 65;
    const y = ch.charCodeAt(0) - base;
    const x = (((aInv * (y - b)) % 26) + 26) % 26;
    return String.fromCharCode(base + x);
  });
}

export function bruteAffine(text: string): AffineCandidate[] {
  if (!text) return [];
  const candidates: AffineCandidate[] = [];
  for (const a of VALID_AFFINE_A) {
    for (let b = 0; b < 26; b += 1) {
      const plaintext = decryptAffine(text, a, b);
      candidates.push({
        a,
        b,
        plaintext,
        score: scoreEnglishText(plaintext),
      });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

export function rot47(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 33 && code <= 126) {
      out += String.fromCharCode(33 + ((code - 33 + 47) % 94));
    } else {
      out += text[i] ?? '';
    }
  }
  return out;
}

export function applyByteAdditiveShift(bytes: Uint8Array, offset: number): Uint8Array {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    out[i] = ((bytes[i] ?? 0) + offset) & 0xff;
  }
  return out;
}

export function reverseString(text: string): string {
  return Array.from(text).reverse().join('');
}

export interface CipherSweepCandidate {
  id: string;
  method: 'ROT' | 'ROT47' | 'Byte Shift' | 'XOR' | 'Atbash' | 'Reversed';
  param: string;
  plaintext: string;
  printableRatio: number;
  cribHit: boolean;
  score: number;
}

export function scoreSweepCandidate(
  text: string,
  customCrib?: string,
): { score: number; printableRatio: number; cribHit: boolean } {
  if (!text) return { score: -1000, printableRatio: 0, cribHit: false };
  let printable = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code >= 32 && code <= 126) || code === 9 || code === 10 || code === 13) {
      printable += 1;
    }
  }
  const printableRatio = printable / text.length;
  let score = scoreEnglishText(text) + printableRatio * 40;
  const trimmedCrib = customCrib?.trim();
  const hasDefaultCrib = /\b(?:flag|ctf)\{[^\r\n{}]{2,128}\}/i.test(text);
  const hasCustomCrib = Boolean(trimmedCrib && text.toLowerCase().includes(trimmedCrib.toLowerCase()));
  const cribHit = hasDefaultCrib || hasCustomCrib;
  if (hasDefaultCrib) score += 400;
  if (hasCustomCrib) score += 450;
  return {
    score: Math.round(score * 100) / 100,
    printableRatio: Math.round(printableRatio * 1000) / 1000,
    cribHit,
  };
}

export function runFinalCipherSweep(
  bytes: Uint8Array,
  options: { customCrib?: string; maxResults?: number } = {},
): CipherSweepCandidate[] {
  if (bytes.length === 0) return [];
  const maxResults = Math.min(200, Math.max(5, options.maxResults ?? 40));
  const customCrib = options.customCrib?.trim();
  const baseText = bytesToDisplayString(bytes);
  const candidates: CipherSweepCandidate[] = [];
  const seenPlaintexts = new Map<string, CipherSweepCandidate>();

  const pushCandidate = (
    id: string,
    method: CipherSweepCandidate['method'],
    param: string,
    plaintext: string,
  ) => {
    const { score, printableRatio, cribHit } = scoreSweepCandidate(plaintext, customCrib);
    const existing = seenPlaintexts.get(plaintext);
    const entry: CipherSweepCandidate = {
      id,
      method,
      param,
      plaintext: plaintext.slice(0, 8192),
      printableRatio,
      cribHit,
      score,
    };
    if (!existing) {
      seenPlaintexts.set(plaintext, entry);
      candidates.push(entry);
    } else if (score > existing.score) {
      existing.score = score;
    }
  };

  for (let shift = 1; shift <= 25; shift += 1) {
    pushCandidate(`rot-${shift}`, 'ROT', `ROT${shift}`, caesarShift(baseText, shift));
  }

  pushCandidate('rot47', 'ROT47', 'ROT47', rot47(baseText));
  pushCandidate('atbash', 'Atbash', 'A<->Z', atbashTransform(baseText));
  pushCandidate('rev-str', 'Reversed', 'reverse(text)', reverseString(baseText));

  const revBytes = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    revBytes[i] = bytes[bytes.length - 1 - i] ?? 0;
  }
  pushCandidate('rev-bytes', 'Reversed', 'reverse(bytes)', bytesToDisplayString(revBytes));

  for (let offset = -128; offset <= 127; offset += 1) {
    if (offset === 0) continue;
    const shifted = applyByteAdditiveShift(bytes, offset);
    const text = bytesToDisplayString(shifted);
    pushCandidate(
      `shift-${offset}`,
      'Byte Shift',
      offset > 0 ? `+${offset}` : `${offset}`,
      text,
    );
  }

  for (let key = 1; key <= 255; key += 1) {
    const xored = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i += 1) {
      xored[i] = (bytes[i] ?? 0) ^ key;
    }
    const text = bytesToDisplayString(xored);
    const ch = key >= 0x20 && key <= 0x7e ? ` '${String.fromCharCode(key)}'` : '';
    pushCandidate(
      `xor-${key}`,
      'XOR',
      `0x${key.toString(16).padStart(2, '0')}${ch}`,
      text,
    );
  }

  candidates.sort(
    (a, b) =>
      Number(b.cribHit) - Number(a.cribHit) ||
      b.score - a.score ||
      b.printableRatio - a.printableRatio,
  );
  return candidates.slice(0, maxResults);
}
