import { execFile } from 'node:child_process';
import { BadRequestError } from '../errors.js';
import { parseHelpText, type ParsedHelpFlag } from './helpParser.js';

export const BINARY_NAME_RE = /^[a-zA-Z0-9._+-]{1,48}$/;
const HELP_TIMEOUT_MS = 2000;
const HELP_MAX_BUFFER = 256 * 1024;
const MAX_RAW_HELP_CHARS = 65_536;
const MAX_CACHE_ENTRIES = 256;

export interface CmdBuilderHelpResult {
  binary: string;
  status: 'ok' | 'not_installed' | 'timeout' | 'empty';
  installed: boolean;
  sourceFlag: '--help' | '-h' | null;
  cached: boolean;
  usage: string;
  flags: ParsedHelpFlag[];
  rawHelp: string;
  truncated: boolean;
}

const helpCache = new Map<string, CmdBuilderHelpResult>();

export function clearHelpCache(): void {
  helpCache.clear();
}

export function validateBinaryName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new BadRequestError('Binary name is required');
  }
  const trimmed = raw.trim();
  if (
    !BINARY_NAME_RE.test(trimmed) ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.startsWith('-')
  ) {
    throw new BadRequestError('Invalid binary name');
  }
  return trimmed;
}

interface ProbeOutcome {
  notInstalled: boolean;
  timedOut: boolean;
  exitCode: number | null;
  output: string;
}

function execHelpProbe(binary: string, flag: '--help' | '-h'): Promise<ProbeOutcome> {
  return new Promise((resolve) => {
    let child;
    try {
      child = execFile(
        binary,
        [flag],
        {
          timeout: HELP_TIMEOUT_MS,
          killSignal: 'SIGKILL',
          maxBuffer: HELP_MAX_BUFFER,
          shell: false,
          windowsHide: true,
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
            LC_ALL: 'C',
            PAGER: 'cat',
            TERM: 'dumb',
          },
        },
        (error, stdout = '', stderr = '') => {
          const combined = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join('\n');
          if (!error) {
            resolve({
              notInstalled: false,
              timedOut: false,
              exitCode: 0,
              output: combined,
            });
            return;
          }

          const nodeErr = error as NodeJS.ErrnoException & {
            killed?: boolean;
            signal?: string | null;
            code?: string | number;
          };

          if (nodeErr.code === 'ENOENT' || nodeErr.code === 'EACCES') {
            resolve({
              notInstalled: true,
              timedOut: false,
              exitCode: null,
              output: '',
            });
            return;
          }

          if (
            nodeErr.killed ||
            nodeErr.signal === 'SIGKILL' ||
            nodeErr.signal === 'SIGTERM' ||
            nodeErr.code === 'ETIMEDOUT'
          ) {
            resolve({
              notInstalled: false,
              timedOut: true,
              exitCode: null,
              output: combined,
            });
            return;
          }

          resolve({
            notInstalled: false,
            timedOut: false,
            exitCode: typeof nodeErr.code === 'number' ? nodeErr.code : null,
            output: combined,
          });
        },
      );
    } catch {
      resolve({
        notInstalled: true,
        timedOut: false,
        exitCode: null,
        output: '',
      });
      return;
    }

    try {
      child.stdin?.on('error', () => undefined);
      child.stdin?.end();
    } catch {
      // ignore closed stdin errors
    }
  });
}

function isHelpRejectionStub(outcome: ProbeOutcome): boolean {
  if (!outcome.output) return true;
  if (outcome.output.length > 260) return false;
  if (outcome.exitCode === 0) return false;
  if (/usage\s*:/i.test(outcome.output)) return false;
  return /unrecognized option|illegal option|invalid option|unknown option|unknown command/i.test(
    outcome.output,
  );
}

function setCachedResult(cacheKey: string, result: CmdBuilderHelpResult): void {
  if (helpCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = helpCache.keys().next().value;
    if (oldestKey !== undefined) {
      helpCache.delete(oldestKey);
    }
  }
  helpCache.set(cacheKey, result);
}

export async function lookupBinaryHelp(
  rawBinary: unknown,
  forceRefresh = false,
): Promise<CmdBuilderHelpResult> {
  const binary = validateBinaryName(rawBinary);
  const pathKey = `${process.env.PATH ?? ''}::${binary}`;

  if (!forceRefresh) {
    const existing = helpCache.get(pathKey);
    if (existing) {
      return { ...existing, cached: true };
    }
  }

  let sourceFlag: '--help' | '-h' | null = '--help';
  let probe = await execHelpProbe(binary, '--help');

  if (probe.notInstalled) {
    const missing: CmdBuilderHelpResult = {
      binary,
      status: 'not_installed',
      installed: false,
      sourceFlag: null,
      cached: false,
      usage: '',
      flags: [],
      rawHelp: '',
      truncated: false,
    };
    setCachedResult(pathKey, missing);
    return missing;
  }

  if (isHelpRejectionStub(probe) && !probe.timedOut) {
    const fallback = await execHelpProbe(binary, '-h');
    if (fallback.output && (!isHelpRejectionStub(fallback) || !probe.output)) {
      probe = fallback;
      sourceFlag = '-h';
    }
  }

  const rawText = probe.output;
  const truncated = rawText.length > MAX_RAW_HELP_CHARS;
  const boundedRaw = truncated ? rawText.slice(0, MAX_RAW_HELP_CHARS) : rawText;
  const parsed = boundedRaw ? parseHelpText(boundedRaw) : { usage: '', flags: [] };

  const status: CmdBuilderHelpResult['status'] = probe.timedOut
    ? 'timeout'
    : boundedRaw.length === 0
      ? 'empty'
      : 'ok';

  const result: CmdBuilderHelpResult = {
    binary,
    status,
    installed: true,
    sourceFlag: boundedRaw ? sourceFlag : null,
    cached: false,
    usage: parsed.usage,
    flags: parsed.flags,
    rawHelp: boundedRaw,
    truncated,
  };

  setCachedResult(pathKey, result);
  return result;
}
