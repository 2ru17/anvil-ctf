import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import type { TriageJob } from './types.js';

export interface JobWordlistOptions {
  includeMini?: boolean;
  includePermutations?: boolean;
  maxCandidates?: number;
}

export interface JobWordlistResult {
  jobId: string;
  jobSeedCount: number;
  permutationCount: number;
  miniCount: number;
  totalCount: number;
  preview: string[];
  candidates: string[];
}

let cachedMiniWordlist: string[] | null = null;

const BOILERPLATE_EXIF_TAGS = new Set([
  'exiftool version number',
  'file name',
  'directory',
  'file size',
  'file modification date/time',
  'file access date/time',
  'file inode change date/time',
  'file permissions',
  'file type',
  'file type extension',
  'mime type',
]);

const HIGH_SIGNAL_EXIF_RE =
  /comment|author|artist|creator|title|subject|description|keyword|copyright|software|notes|owner|warning|label|caption/i;

export async function getMiniWordlist(): Promise<string[]> {
  if (cachedMiniWordlist !== null) {
    return cachedMiniWordlist;
  }
  try {
    const raw = await fs.readFile(config.miniWordlistPath, 'utf8');
    const seen = new Set<string>();
    const list: string[] = [];
    for (const rawLine of raw.split(/\r?\n/)) {
      const token = rawLine.trim();
      if (!token || token.length > 256 || seen.has(token)) continue;
      seen.add(token);
      list.push(token);
    }
    cachedMiniWordlist = list;
    return list;
  } catch {
    return [];
  }
}

function isCleanCandidate(token: string): boolean {
  if (!token || token.length > 128) return false;
  if (/[\0\r\n]/.test(token)) return false;
  for (let i = 0; i < token.length; i += 1) {
    const code = token.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

function extractStemTokens(filename: string): string[] {
  const base = path.basename(filename);
  const ext = path.extname(base);
  const stem = (ext ? base.slice(0, -ext.length) : base).trim();
  if (!stem) return [];
  const out: string[] = [stem];
  const parts = stem.split(/[-_.\s]+/).filter((p) => p.length >= 2 && p.length <= 48);
  out.push(...parts);
  if (parts.length > 1) {
    out.push(parts.join(''));
  }
  return out;
}

function extractWordsFromText(text: string, minLen = 3, maxLen = 36): string[] {
  const tokens: string[] = [];
  for (const raw of text.split(/[\s,;|/"'()[\]{}<>=:\\]+/)) {
    const cleaned = raw.trim();
    if (cleaned.length >= minLen && cleaned.length <= maxLen && isCleanCandidate(cleaned)) {
      tokens.push(cleaned);
    }
  }
  return tokens;
}

function parseExifCandidates(output: string): string[] {
  const priority: string[] = [];
  const secondary: string[] = [];

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const grpMatch = line.match(/^\[([^\]]+)\]\s+([^:]+?)\s*:\s*(.*)$/);
    let tag = '';
    let value = '';
    if (grpMatch) {
      tag = (grpMatch[2] ?? '').trim();
      value = (grpMatch[3] ?? '').trim();
    } else {
      const colonIdx = line.indexOf(':');
      if (colonIdx <= 0) continue;
      tag = line.slice(0, colonIdx).trim();
      value = line.slice(colonIdx + 1).trim();
    }

    if (!tag || !value) continue;
    if (BOILERPLATE_EXIF_TAGS.has(tag.toLowerCase())) continue;
    if (value.startsWith('(Binary data')) continue;

    const bucket = HIGH_SIGNAL_EXIF_RE.test(tag) ? priority : secondary;
    if (value.length >= 2 && value.length <= 48 && isCleanCandidate(value)) {
      bucket.push(value);
    }
    bucket.push(...extractWordsFromText(value, 3, 32));
  }

  return [...priority, ...secondary];
}

function capitalizeWord(word: string): string {
  if (!word) return word;
  return `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
}

export async function buildJobWordlist(
  job: TriageJob,
  options: JobWordlistOptions = {},
): Promise<JobWordlistResult> {
  const includeMini = options.includeMini !== false;
  const includePermutations = options.includePermutations !== false;
  const maxCandidates = Math.min(
    15_000,
    Math.max(1, Math.floor(options.maxCandidates ?? 10_000)),
  );

  const rawSeeds: string[] = [];

  // 1. Filename stems
  rawSeeds.push(...extractStemTokens(job.identity.originalName));
  if (job.identity.sanitizedName !== job.identity.originalName) {
    rawSeeds.push(...extractStemTokens(job.identity.sanitizedName));
  }
  for (const artifact of job.artifacts.slice(0, 30)) {
    rawSeeds.push(...extractStemTokens(artifact.name));
  }

  // 2. Exiftool metadata values (comments, author, title, software, etc.)
  const exifCheck = job.checks.find((c) => c.id === 'exiftool');
  if (exifCheck && exifCheck.status !== 'not_installed' && exifCheck.output) {
    rawSeeds.push(...parseExifCandidates(exifCheck.output));
  }

  // 3. Extracted indicators (flag inner content, email local parts, URL segments)
  for (const flag of job.indicators.flags) {
    const innerMatch = flag.match(/\{([^}]{2,64})\}/);
    if (innerMatch?.[1]) {
      rawSeeds.push(innerMatch[1], ...extractWordsFromText(innerMatch[1], 3, 32));
    }
    rawSeeds.push(flag);
  }
  for (const email of job.indicators.emails) {
    const [localPart, domainPart] = email.split('@');
    if (localPart) rawSeeds.push(localPart);
    if (domainPart) {
      const host = domainPart.split('.')[0];
      if (host) rawSeeds.push(host);
    }
  }
  for (const rawUrl of job.indicators.urls.slice(0, 20)) {
    try {
      const parsed = new URL(rawUrl);
      for (const seg of parsed.pathname.split('/')) {
        if (seg.length >= 3 && seg.length <= 32) {
          rawSeeds.push(...extractStemTokens(seg));
        }
      }
    } catch {
      // ignore invalid URL strings
    }
  }

  // 4. Printable strings & text-structure comments/tokens (bounded)
  const textSources = [
    job.checks.find((c) => c.id === 'text-structure')?.output ?? '',
    job.checks.find((c) => c.id === 'strings')?.output ?? '',
  ];
  let stringTokensCount = 0;
  for (const source of textSources) {
    if (!source) continue;
    const lines = source.split(/\r?\n/).slice(0, 500);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (
        (trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith('/*')) &&
        trimmed.length <= 80
      ) {
        const body = trimmed.replace(/^(\/\/|\/\*+|#+)\s*/, '').replace(/\*\/$/, '').trim();
        if (body.length >= 3 && body.length <= 48 && isCleanCandidate(body)) {
          rawSeeds.push(body);
        }
      }
      for (const tok of extractWordsFromText(trimmed, 3, 28)) {
        rawSeeds.push(tok);
        stringTokensCount += 1;
        if (stringTokensCount >= 350) break;
      }
      if (stringTokensCount >= 350) break;
    }
  }

  const seen = new Set<string>();
  const candidates: string[] = [];

  const pushUnique = (token: string): boolean => {
    if (candidates.length >= maxCandidates) return false;
    const cleaned = token.trim();
    if (!isCleanCandidate(cleaned) || seen.has(cleaned)) return false;
    seen.add(cleaned);
    candidates.push(cleaned);
    return true;
  };

  for (const seed of rawSeeds) {
    pushUnique(seed);
    if (candidates.length >= 1_200) break;
  }
  const jobSeedCount = candidates.length;

  let permutationCount = 0;
  if (includePermutations && candidates.length < maxCandidates) {
    const seedSnapshot = candidates.slice(0, 150);
    const suffixes = ['1', '123', '!', '2023', '2024', '2025', '2026'];
    for (const base of seedSnapshot) {
      if (candidates.length >= maxCandidates) break;
      if (base.length < 2 || base.length > 32) continue;
      const variants = [
        base.toLowerCase(),
        base.toUpperCase(),
        capitalizeWord(base.toLowerCase()),
        ...suffixes.map((s) => `${base}${s}`),
        ...suffixes.map((s) => `${base.toLowerCase()}${s}`),
      ];
      for (const variant of variants) {
        if (pushUnique(variant)) {
          permutationCount += 1;
        }
        if (candidates.length >= maxCandidates) break;
      }
    }
  }

  let miniCount = 0;
  if (includeMini && candidates.length < maxCandidates) {
    const mini = await getMiniWordlist();
    for (const word of mini) {
      if (pushUnique(word)) {
        miniCount += 1;
      }
      if (candidates.length >= maxCandidates) break;
    }
  }

  return {
    jobId: job.jobId,
    jobSeedCount,
    permutationCount,
    miniCount,
    totalCount: candidates.length,
    preview: candidates.slice(0, 60),
    candidates,
  };
}
