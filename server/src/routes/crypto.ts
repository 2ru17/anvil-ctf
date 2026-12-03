import { Router } from 'express';
import { config } from '../config.js';
import { BadRequestError } from '../errors.js';
import { safeExecFile } from '../exec/safeExec.js';
import { isToolInstalled } from '../exec/toolRegistry.js';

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
