import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { config } from '../config.js';
import { BadRequestError, NotFoundError } from '../errors.js';
import { safeExecFile } from '../exec/safeExec.js';
import { isToolInstalled } from '../exec/toolRegistry.js';
import { assertValidJobId, ensureTriageRoot } from '../security/pathContainment.js';
import { getJob } from '../triage/jobStore.js';
import { buildJobWordlist, getMiniWordlist } from '../triage/wordlistService.js';

const INT_VALUE_RE = /^(?:0[xX][0-9a-fA-F_\s]+|\d[\d_\s]*)$/;
const ALLOWED_ATTACKS = new Set([
  'auto',
  'direct',
  'common_modulus',
  'low_e',
  'wiener',
  'trial_division',
  'fermat',
  'pollard_rho',
]);

function parseOptionalIntField(raw: unknown, field: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      throw new BadRequestError(`Field "${field}" must be a non-negative integer`);
    }
    return String(raw);
  }
  if (typeof raw !== 'string') {
    throw new BadRequestError(`Field "${field}" must be a decimal or 0x hex string`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 10_000) {
    throw new BadRequestError(`Field "${field}" exceeds maximum length (10000 chars)`);
  }
  if (!INT_VALUE_RE.test(trimmed)) {
    throw new BadRequestError(`Field "${field}" must be a non-negative decimal or 0x hex integer`);
  }
  return trimmed.replace(/[\s_]+/g, '');
}

export const cryptoRouter = Router();

cryptoRouter.post('/rsa-attack', async (req, res, next) => {
  try {
    const body = req.body as
      | {
          n?: unknown;
          e?: unknown;
          c?: unknown;
          p?: unknown;
          q?: unknown;
          dp?: unknown;
          e2?: unknown;
          c2?: unknown;
          attack?: unknown;
          timeoutMs?: unknown;
        }
      | undefined;

    const n = parseOptionalIntField(body?.n, 'n');
    const e = parseOptionalIntField(body?.e, 'e');
    const c = parseOptionalIntField(body?.c, 'c');
    const p = parseOptionalIntField(body?.p, 'p');
    const q = parseOptionalIntField(body?.q, 'q');
    const dp = parseOptionalIntField(body?.dp, 'dp');
    const e2 = parseOptionalIntField(body?.e2, 'e2');
    const c2 = parseOptionalIntField(body?.c2, 'c2');

    if (!e || !c) {
      throw new BadRequestError('Fields "e" and "c" are required');
    }
    if (!n && !(p && q) && !(p && dp)) {
      throw new BadRequestError('Provide modulus "n" (or prime factors "p" and "q")');
    }

    const attack =
      typeof body?.attack === 'string' && body.attack.trim()
        ? body.attack.trim()
        : 'auto';
    if (!ALLOWED_ATTACKS.has(attack)) {
      throw new BadRequestError(`Unsupported RSA attack: ${attack}`);
    }

    const requestedTimeout =
      typeof body?.timeoutMs === 'number' && Number.isFinite(body.timeoutMs)
        ? Math.floor(body.timeoutMs)
        : config.rsaTimeoutMs;
    const timeoutMs = Math.min(15_000, Math.max(1_000, requestedTimeout));
    const timeoutSec = Math.max(0.5, (timeoutMs - 350) / 1000);

    if (!(await isToolInstalled('python3'))) {
      res.json({
        data: {
          installed: false,
          usedPycryptodome: false,
          solved: false,
          attackUsed: null,
          modulusBits: null,
          plaintext: null,
          recoveredFactors: null,
          attempts: [],
          durationMs: 0,
          error: 'python3 is not installed on this host.',
        },
      });
      return;
    }

    const stdinPayload = JSON.stringify({
      n,
      e,
      c,
      p,
      q,
      dp,
      e2,
      c2,
      attack,
      timeoutSec,
    });

    const execRes = await safeExecFile('python3', [config.rsaScriptPath], {
      stdin: stdinPayload,
      timeoutMs,
      maxBufferBytes: 1024 * 1024,
    });

    if (execRes.status === 'not_installed') {
      res.json({
        data: {
          installed: false,
          usedPycryptodome: false,
          solved: false,
          attackUsed: null,
          modulusBits: null,
          plaintext: null,
          recoveredFactors: null,
          attempts: [],
          durationMs: execRes.durationMs,
          error: 'python3 is not installed on this host.',
        },
      });
      return;
    }

    if (execRes.status === 'timeout') {
      res.json({
        data: {
          installed: true,
          usedPycryptodome: false,
          solved: false,
          attackUsed: null,
          modulusBits: null,
          plaintext: null,
          recoveredFactors: null,
          attempts: [],
          durationMs: execRes.durationMs,
          error: `RSA solver timed out after ${timeoutMs}ms`,
        },
      });
      return;
    }

    try {
      const parsed = JSON.parse(execRes.stdout) as Record<string, unknown>;
      if (
        parsed &&
        typeof parsed.error === 'string' &&
        !parsed.solved &&
        (!Array.isArray(parsed.attempts) || parsed.attempts.length === 0)
      ) {
        throw new BadRequestError(parsed.error);
      }
      res.json({ data: parsed });
    } catch (parseErr) {
      if (parseErr instanceof BadRequestError) throw parseErr;
      res.json({
        data: {
          installed: true,
          usedPycryptodome: false,
          solved: false,
          attackUsed: null,
          modulusBits: null,
          plaintext: null,
          recoveredFactors: null,
          attempts: [],
          durationMs: execRes.durationMs,
          error: execRes.stderr.trim() || 'RSA solver returned invalid output',
        },
      });
    }
  } catch (err) {
    next(err);
  }
});

const HASHCAT_MODE_BY_FORMAT: Record<string, string> = {
  'raw-md5': '0',
  'raw-sha1': '100',
  'raw-sha256': '1400',
  'raw-sha512': '1700',
  nt: '1000',
  bcrypt: '3200',
  md5crypt: '500',
  sha256crypt: '7400',
  sha512crypt: '1800',
};

const ALLOWED_HASH_FORMATS = new Set([
  'auto',
  'raw-md5',
  'raw-sha1',
  'raw-sha256',
  'raw-sha512',
  'nt',
  'bcrypt',
  'md5crypt',
  'sha256crypt',
  'sha512crypt',
  'yescrypt',
]);

function inferHashFormat(hashValue: string): string | null {
  if (/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(hashValue)) return 'bcrypt';
  if (/^\$1\$/.test(hashValue)) return 'md5crypt';
  if (/^\$5\$/.test(hashValue)) return 'sha256crypt';
  if (/^\$6\$/.test(hashValue)) return 'sha512crypt';
  if (/^\$y\$/.test(hashValue)) return 'yescrypt';
  if (/^[0-9a-fA-F]{32}$/.test(hashValue)) return 'raw-md5';
  if (/^[0-9a-fA-F]{40}$/.test(hashValue)) return 'raw-sha1';
  if (/^[0-9a-fA-F]{64}$/.test(hashValue)) return 'raw-sha256';
  if (/^[0-9a-fA-F]{128}$/.test(hashValue)) return 'raw-sha512';
  return null;
}

function sanitizeCrackLog(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !line.includes('mkdir:') && !line.includes('/home/') && !line.includes('/Users/'))
    .join('\n')
    .trim();
}

cryptoRouter.post('/hash-crack', async (req, res, next) => {
  try {
    const body = req.body as
      | {
          hash?: unknown;
          format?: unknown;
          engine?: unknown;
          jobId?: unknown;
          includeMini?: unknown;
          customWords?: unknown;
          timeoutMs?: unknown;
        }
      | undefined;

    const rawHash = typeof body?.hash === 'string' ? body.hash.trim() : '';
    if (!rawHash || rawHash.length < 8 || rawHash.length > 512 || /[\0\r\n]/.test(rawHash)) {
      throw new BadRequestError('Field "hash" must be 8..512 characters with no control bytes');
    }

    const format =
      typeof body?.format === 'string' && body.format.trim() ? body.format.trim() : 'auto';
    if (!ALLOWED_HASH_FORMATS.has(format)) {
      throw new BadRequestError(`Unsupported hash format: ${format}`);
    }

    const requestedEngine =
      typeof body?.engine === 'string' && body.engine.trim() ? body.engine.trim() : 'auto';
    if (!['auto', 'john', 'hashcat'].includes(requestedEngine)) {
      throw new BadRequestError('Field "engine" must be auto, john, or hashcat');
    }

    let customWords: string[] = [];
    if (body?.customWords !== undefined) {
      if (!Array.isArray(body.customWords) || body.customWords.length > 500) {
        throw new BadRequestError('Field "customWords" must be an array of at most 500 strings');
      }
      customWords = body.customWords
        .filter((w): w is string => typeof w === 'string')
        .map((w) => w.trim())
        .filter((w) => w.length > 0 && w.length <= 128 && !/[\0\r\n]/.test(w));
    }

    const timeoutMs = Math.min(
      15_000,
      Math.max(
        1_000,
        typeof body?.timeoutMs === 'number' && Number.isFinite(body.timeoutMs)
          ? Math.floor(body.timeoutMs)
          : config.hashCrackTimeoutMs,
      ),
    );

    let job = null;
    if (typeof body?.jobId === 'string' && body.jobId.trim()) {
      const jobId = assertValidJobId(body.jobId.trim());
      job = getJob(jobId) ?? null;
      if (!job) throw new NotFoundError('Triage job', jobId);
    }

    const [hasJohn, hasHashcat] = await Promise.all([
      isToolInstalled('john'),
      isToolInstalled('hashcat'),
    ]);

    let engine: 'john' | 'hashcat' | null = null;
    if (requestedEngine === 'john' && hasJohn) engine = 'john';
    else if (requestedEngine === 'hashcat' && hasHashcat) engine = 'hashcat';
    else if (requestedEngine === 'auto') {
      engine = hasJohn ? 'john' : hasHashcat ? 'hashcat' : null;
    }

    if (!engine) {
      res.json({
        data: {
          installed: false,
          engine: requestedEngine === 'auto' ? 'john' : requestedEngine,
          cracked: false,
          plaintext: null,
          durationMs: 0,
          wordlistSize: 0,
          log: `${requestedEngine === 'auto' ? 'Neither john nor hashcat' : requestedEngine} is installed on this host.`,
        },
      });
      return;
    }

    const candidates: string[] = [];
    const seen = new Set<string>();
    const pushWord = (w: string) => {
      if (candidates.length >= 15_000 || !w || w.length > 128 || /[\0\r\n]/.test(w) || seen.has(w)) {
        return;
      }
      seen.add(w);
      candidates.push(w);
    };

    for (const w of customWords) pushWord(w);
    const includeMini = body?.includeMini !== false;
    if (job) {
      const wl = await buildJobWordlist(job, {
        includeMini,
        includePermutations: true,
        maxCandidates: 15_000,
      });
      for (const w of wl.candidates) pushWord(w);
    } else if (includeMini) {
      for (const w of await getMiniWordlist()) pushWord(w);
    }

    if (candidates.length === 0) {
      throw new BadRequestError('No wordlist candidates available to crack');
    }

    const root = await ensureTriageRoot();
    const staging = await fs.mkdtemp(path.join(root, '.crack-'));
    const hashFile = path.join(staging, 'hashes.txt');
    const wordlistFile = path.join(staging, 'wordlist.txt');
    const startedAt = Date.now();

    try {
      const colonIdx = rawHash.indexOf(':');
      const hasSafeUser = colonIdx > 0 && /^[\w.-]{1,64}$/.test(rawHash.slice(0, colonIdx));
      const expectedUser = hasSafeUser ? rawHash.slice(0, colonIdx) : 'anvil';
      const normalizedHash = hasSafeUser ? rawHash : `anvil:${rawHash}`;
      await fs.writeFile(hashFile, `${engine === 'john' ? normalizedHash : rawHash}\n`, {
        mode: 0o600,
      });
      await fs.writeFile(wordlistFile, `${candidates.join('\n')}\n`, { mode: 0o600 });

      const resolvedFormat = format === 'auto' ? inferHashFormat(rawHash) : format;
      let plaintext: string | null = null;
      let logText = '';

      if (engine === 'john') {
        const potFile = path.join(staging, 'john.pot');
        const sessionPrefix = path.join(staging, 'sess');
        const args = [
          `--pot=${potFile}`,
          `--session=${sessionPrefix}`,
          `--wordlist=${wordlistFile}`,
        ];
        if (resolvedFormat) {
          args.push(`--format=${resolvedFormat}`);
        }
        args.push(hashFile);

        const crackRes = await safeExecFile('john', args, {
          cwd: staging,
          timeoutMs,
          maxBufferBytes: 1024 * 1024,
          env: { HOME: staging },
        });
        const showArgs = [`--pot=${potFile}`, '--show'];
        if (resolvedFormat) showArgs.push(`--format=${resolvedFormat}`);
        showArgs.push(hashFile);
        const showRes = await safeExecFile('john', showArgs, {
          cwd: staging,
          timeoutMs: 3_000,
          maxBufferBytes: 256 * 1024,
          env: { HOME: staging },
        });

        const prefix = `${expectedUser}:`;
        for (const line of showRes.stdout.split(/\r?\n/)) {
          if (line.startsWith(prefix)) {
            const rest = line.slice(prefix.length);
            plaintext = hasSafeUser && rawHash.split(':').length > 2 ? (rest.split(':')[0] ?? rest) : rest;
            break;
          }
        }
        logText = sanitizeCrackLog(
          [crackRes.stdout, crackRes.stderr, showRes.stdout].filter(Boolean).join('\n'),
        );
        if (crackRes.status !== 'ok' && crackRes.stderr.includes('Read-only file system') && !logText) {
          logText = 'john could not initialize its profile directory in a read-only environment.';
        }
      } else {
        const modeCode = resolvedFormat ? HASHCAT_MODE_BY_FORMAT[resolvedFormat] : undefined;
        if (!modeCode) {
          throw new BadRequestError(
            'Could not map hash format to a hashcat mode; select an explicit format.',
          );
        }
        const outFile = path.join(staging, 'cracked.txt');
        const args = [
          '--potfile-disable',
          '--quiet',
          '-a',
          '0',
          '-m',
          modeCode,
          '--outfile-format=2',
          `--outfile=${outFile}`,
          hashFile,
          wordlistFile,
        ];
        const hcRes = await safeExecFile('hashcat', args, {
          cwd: staging,
          timeoutMs,
          maxBufferBytes: 1024 * 1024,
          env: { HOME: staging },
        });
        const outRaw = await fs.readFile(outFile, 'utf8').catch(() => '');
        const firstLine = outRaw.split(/\r?\n/).find((l) => l.length > 0);
        if (firstLine !== undefined) {
          plaintext = firstLine;
        }
        logText = sanitizeCrackLog([hcRes.stdout, hcRes.stderr].filter(Boolean).join('\n'));
      }

      res.json({
        data: {
          installed: true,
          engine,
          formatUsed: resolvedFormat ?? 'auto',
          cracked: plaintext !== null,
          plaintext,
          durationMs: Date.now() - startedAt,
          wordlistSize: candidates.length,
          log: logText || (plaintext !== null ? 'Cracked.' : 'No match in wordlist.'),
        },
      });
    } finally {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch (err) {
    next(err);
  }
});
