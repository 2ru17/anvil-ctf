import { execFile } from 'node:child_process';
import { config } from '../config.js';

export type ExecStatus = 'ok' | 'nonzero' | 'timeout' | 'not_installed' | 'error';

export interface SafeExecOptions {
  cwd?: string;
  timeoutMs?: number;
  maxBufferBytes?: number;
  maxStoredChars?: number;
  stdin?: string;
  env?: Record<string, string>;
}

export interface SafeExecResult {
  status: ExecStatus;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  durationMs: number;
}

export interface SafeExecBufferOptions {
  cwd?: string;
  timeoutMs?: number;
  maxBufferBytes?: number;
  stdin?: string | Buffer;
  env?: Record<string, string>;
}

export interface SafeExecBufferResult {
  status: ExecStatus;
  exitCode: number | null;
  stdout: Buffer;
  stderr: string;
  truncated: boolean;
  durationMs: number;
}

function clampOutput(text: string, maxChars: number): { text: string; clipped: boolean } {
  if (text.length <= maxChars) {
    return { text, clipped: false };
  }
  return {
    text: `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`,
    clipped: true,
  };
}

function boundedLimit(requested: number | undefined, fallback: number, maximum: number): number {
  if (requested === undefined || !Number.isSafeInteger(requested) || requested <= 0) return fallback;
  return Math.min(requested, maximum);
}

export function safeExecFile(
  binary: string,
  args: string[],
  options: SafeExecOptions = {},
): Promise<SafeExecResult> {
  const startedAt = Date.now();
  const timeoutMs = boundedLimit(options.timeoutMs, config.execTimeoutMs, config.carveTimeoutMs);
  const maxBufferBytes = boundedLimit(options.maxBufferBytes, config.maxExecBufferBytes, 8 * 1024 * 1024);
  const maxStoredChars = boundedLimit(options.maxStoredChars, config.maxStoredOutputChars, maxBufferBytes);

  return new Promise((resolve) => {
    let child;
    try {
      child = execFile(
        binary,
        args,
        {
          cwd: options.cwd,
          timeout: timeoutMs,
          killSignal: 'SIGKILL',
          maxBuffer: maxBufferBytes,
          shell: false,
          windowsHide: true,
          encoding: 'utf8',
          env: {
            ...process.env,
            ...options.env,
            LC_ALL: 'C.UTF-8',
            LANG: 'C.UTF-8',
          },
        },
        (error, stdout = '', stderr = '') => {
          const durationMs = Date.now() - startedAt;
          const out = clampOutput(stdout, maxStoredChars);
          const errOut = clampOutput(stderr, Math.min(maxStoredChars, 32_768));

          if (!error) {
            resolve({
              status: 'ok',
              exitCode: 0,
              stdout: out.text,
              stderr: errOut.text,
              truncated: out.clipped || errOut.clipped,
              durationMs,
            });
            return;
          }

          const nodeErr = error as NodeJS.ErrnoException & {
            killed?: boolean;
            signal?: string | null;
            code?: string | number;
          };

          if (nodeErr.code === 'ENOENT') {
            resolve({
              status: 'not_installed',
              exitCode: null,
              stdout: '',
              stderr: `Binary not found in PATH: ${binary}`,
              truncated: false,
              durationMs,
            });
            return;
          }

          if (nodeErr.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
            resolve({
              status: 'error',
              exitCode: null,
              stdout: out.text,
              stderr: errOut.text || 'Command exceeded the output limit',
              truncated: true,
              durationMs,
            });
            return;
          }

          if (nodeErr.killed || nodeErr.signal === 'SIGTERM' || nodeErr.code === 'ETIMEDOUT') {
            resolve({
              status: 'timeout',
              exitCode: null,
              stdout: out.text,
              stderr: errOut.text || `Timed out after ${timeoutMs}ms`,
              truncated: out.clipped || errOut.clipped,
              durationMs,
            });
            return;
          }

          const numericExit = typeof nodeErr.code === 'number' ? nodeErr.code : null;
          resolve({
            status: numericExit !== null ? 'nonzero' : 'error',
            exitCode: numericExit,
            stdout: out.text,
            stderr: errOut.text || `Command failed (${nodeErr.code ?? 'unknown error'})`,
            truncated: out.clipped || errOut.clipped,
            durationMs,
          });
        },
      );
    } catch (spawnErr) {
      const msg = spawnErr instanceof Error ? spawnErr.message : String(spawnErr);
      resolve({
        status: 'error',
        exitCode: null,
        stdout: '',
        stderr: msg,
        truncated: false,
        durationMs: Date.now() - startedAt,
      });
      return;
    }

    // Close stdin immediately (or write caller payload) so CLI binaries never hang on prompts.
    try {
      child.stdin?.on('error', () => undefined);
      if (options.stdin !== undefined) {
        child.stdin?.end(options.stdin, 'utf8');
      } else {
        child.stdin?.end();
      }
    } catch {
      // ignore closed stdin errors
    }
  });
}

export function safeExecFileBuffer(
  binary: string,
  args: string[],
  options: SafeExecBufferOptions = {},
): Promise<SafeExecBufferResult> {
  const startedAt = Date.now();
  const hardMaxBytes = Math.max(1024 * 1024, Math.min(config.maxUploadBytes, 32 * 1024 * 1024));
  const timeoutMs = boundedLimit(options.timeoutMs, config.execTimeoutMs, config.carveTimeoutMs);
  const maxBufferBytes = boundedLimit(options.maxBufferBytes, 16 * 1024 * 1024, hardMaxBytes);

  return new Promise((resolve) => {
    let child;
    try {
      child = execFile(
        binary,
        args,
        {
          cwd: options.cwd,
          timeout: timeoutMs,
          killSignal: 'SIGKILL',
          maxBuffer: maxBufferBytes,
          shell: false,
          windowsHide: true,
          encoding: 'buffer',
          env: {
            ...process.env,
            ...options.env,
            LC_ALL: 'C.UTF-8',
            LANG: 'C.UTF-8',
          },
        },
        (error, stdout, stderr) => {
          const durationMs = Date.now() - startedAt;
          const outBuf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? '');
          const errStr = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? '');
          const errOut = clampOutput(errStr, 32_768);

          if (!error) {
            resolve({
              status: 'ok',
              exitCode: 0,
              stdout: outBuf,
              stderr: errOut.text,
              truncated: errOut.clipped,
              durationMs,
            });
            return;
          }

          const nodeErr = error as NodeJS.ErrnoException & {
            killed?: boolean;
            signal?: string | null;
            code?: string | number;
          };

          if (nodeErr.code === 'ENOENT') {
            resolve({
              status: 'not_installed',
              exitCode: null,
              stdout: Buffer.alloc(0),
              stderr: `Binary not found in PATH: ${binary}`,
              truncated: false,
              durationMs,
            });
            return;
          }

          if (nodeErr.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
            resolve({
              status: 'error',
              exitCode: null,
              stdout: outBuf,
              stderr: errOut.text || 'Command exceeded the output limit',
              truncated: true,
              durationMs,
            });
            return;
          }

          if (nodeErr.killed || nodeErr.signal === 'SIGTERM' || nodeErr.code === 'ETIMEDOUT') {
            resolve({
              status: 'timeout',
              exitCode: null,
              stdout: outBuf,
              stderr: errOut.text || `Timed out after ${timeoutMs}ms`,
              truncated: errOut.clipped,
              durationMs,
            });
            return;
          }

          const numericExit = typeof nodeErr.code === 'number' ? nodeErr.code : null;
          resolve({
            status: numericExit !== null ? 'nonzero' : 'error',
            exitCode: numericExit,
            stdout: outBuf,
            stderr: errOut.text || `Command failed (${nodeErr.code ?? 'unknown error'})`,
            truncated: errOut.clipped,
            durationMs,
          });
        },
      );
    } catch (spawnErr) {
      const msg = spawnErr instanceof Error ? spawnErr.message : String(spawnErr);
      resolve({
        status: 'error',
        exitCode: null,
        stdout: Buffer.alloc(0),
        stderr: msg,
        truncated: false,
        durationMs: Date.now() - startedAt,
      });
      return;
    }

    try {
      child.stdin?.on('error', () => undefined);
      if (options.stdin !== undefined) {
        child.stdin?.end(options.stdin);
      } else {
        child.stdin?.end();
      }
    } catch {
      // ignore closed stdin errors
    }
  });
}
