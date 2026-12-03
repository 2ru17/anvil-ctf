import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { Router } from 'express';
import { config } from '../config.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../errors.js';
import { safeExecFile } from '../exec/safeExec.js';
import { isToolInstalled } from '../exec/toolRegistry.js';
import { assertValidJobId, resolveContainedJobPath } from '../security/pathContainment.js';
import { getJob } from '../triage/jobStore.js';
import type { TriageJob } from '../triage/types.js';

const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');

async function resolveJobSqliteTarget(
  jobIdRaw: string | undefined,
  relativePathRaw: unknown,
): Promise<{ job: TriageJob; filePath: string; normalizedRelative: string }> {
  const jobId = assertValidJobId(jobIdRaw);
  const job = getJob(jobId);
  if (!job) {
    throw new NotFoundError('Triage job', jobId);
  }

  const relativePath =
    typeof relativePathRaw === 'string' && relativePathRaw.trim()
      ? relativePathRaw.trim()
      : job.inputRelativePath;

  const { targetPath, normalizedRelative } = await resolveContainedJobPath(jobId, relativePath, {
    requireExisting: true,
  });

  if (
    !normalizedRelative.startsWith('input/') &&
    !normalizedRelative.startsWith('extracted/')
  ) {
    throw new ForbiddenError('SQLite reads are restricted to input/ and extracted/ directories');
  }

  const file = await fs.open(
    targetPath,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const openedPath = await fs.realpath(`/proc/self/fd/${file.fd}`);
    const stat = await file.stat();
    if (openedPath !== targetPath || stat.nlink !== 1) {
      throw new ForbiddenError('Artifact path changed before read');
    }
    if (!stat.isFile()) {
      throw new NotFoundError('SQLite artifact', normalizedRelative);
    }
    const magicBuf = Buffer.alloc(16);
    const { bytesRead } = await file.read(magicBuf, 0, 16, 0);
    if (bytesRead < 16 || !magicBuf.subarray(0, 16).equals(SQLITE_MAGIC)) {
      throw new BadRequestError('Target file is not a valid SQLite 3 database');
    }
  } finally {
    await file.close();
  }

  return { job, filePath: targetPath, normalizedRelative };
}

async function runSqliteInspector(
  payload: Record<string, unknown>,
): Promise<
  | { installed: false }
  | { installed: true; ok: boolean; data: Record<string, unknown>; error?: string }
> {
  if (!(await isToolInstalled('python3'))) {
    return { installed: false };
  }

  const execRes = await safeExecFile('python3', [config.sqliteScriptPath], {
    stdin: JSON.stringify(payload),
    timeoutMs: config.sqliteTimeoutMs,
    maxBufferBytes: 4 * 1024 * 1024,
  });

  if (execRes.status === 'not_installed') {
    return { installed: false };
  }
  if (execRes.status === 'timeout') {
    return {
      installed: true,
      ok: false,
      data: {},
      error: `SQLite inspection timed out after ${config.sqliteTimeoutMs}ms`,
    };
  }

  try {
    const parsed = JSON.parse(execRes.stdout) as Record<string, unknown>;
    return {
      installed: true,
      ok: Boolean(parsed.ok),
      data: parsed,
      error: typeof parsed.error === 'string' ? parsed.error : undefined,
    };
  } catch {
    return {
      installed: true,
      ok: false,
      data: {},
      error: execRes.stderr.trim() || 'SQLite inspector returned invalid JSON output',
    };
  }
}

export const sqliteRouter = Router();

sqliteRouter.get('/:jobId/schema', async (req, res, next) => {
  try {
    const { filePath, normalizedRelative } = await resolveJobSqliteTarget(
      req.params.jobId,
      req.query.relativePath,
    );

    const outcome = await runSqliteInspector({
      action: 'schema',
      dbPath: filePath,
      timeoutSec: 5.0,
    });

    if (!outcome.installed) {
      res.json({
        data: {
          installed: false,
          relativePath: normalizedRelative,
          header: null,
          tables: [],
          indexes: [],
          triggers: [],
          freelistSnippets: [],
          error: 'python3 is not installed on this host.',
        },
      });
      return;
    }

    if (!outcome.ok) {
      throw new BadRequestError(outcome.error ?? 'Failed to inspect SQLite schema');
    }

    res.json({
      data: {
        installed: true,
        relativePath: normalizedRelative,
        ...outcome.data,
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('SQLite artifact'));
      return;
    }
    next(err);
  }
});

sqliteRouter.post('/:jobId/query', async (req, res, next) => {
  try {
    const body = req.body as
      | {
          sql?: unknown;
          table?: unknown;
          limit?: unknown;
          offset?: unknown;
          relativePath?: unknown;
        }
      | undefined;

    const { filePath, normalizedRelative } = await resolveJobSqliteTarget(
      req.params.jobId,
      body?.relativePath,
    );

    const sql = typeof body?.sql === 'string' ? body.sql : undefined;
    const table = typeof body?.table === 'string' ? body.table : undefined;
    if (!sql?.trim() && !table?.trim()) {
      throw new BadRequestError('Provide either "sql" or "table"');
    }

    const limit =
      typeof body?.limit === 'number' && Number.isFinite(body.limit)
        ? Math.min(1000, Math.max(1, Math.floor(body.limit)))
        : 200;
    const offset =
      typeof body?.offset === 'number' && Number.isFinite(body.offset)
        ? Math.max(0, Math.floor(body.offset))
        : 0;

    const outcome = await runSqliteInspector({
      action: 'query',
      dbPath: filePath,
      sql,
      table,
      limit,
      offset,
      timeoutSec: 5.0,
    });

    if (!outcome.installed) {
      res.json({
        data: {
          installed: false,
          relativePath: normalizedRelative,
          columns: [],
          rows: [],
          rowCount: 0,
          truncated: false,
          error: 'python3 is not installed on this host.',
        },
      });
      return;
    }

    if (!outcome.ok) {
      throw new BadRequestError(outcome.error ?? 'SQLite read-only query failed');
    }

    res.json({
      data: {
        installed: true,
        relativePath: normalizedRelative,
        ...outcome.data,
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('SQLite artifact'));
      return;
    }
    next(err);
  }
});

sqliteRouter.post('/:jobId/search', async (req, res, next) => {
  try {
    const body = req.body as
      | {
          keyword?: unknown;
          mode?: unknown;
          maxMatches?: unknown;
          relativePath?: unknown;
        }
      | undefined;

    const { filePath, normalizedRelative } = await resolveJobSqliteTarget(
      req.params.jobId,
      body?.relativePath,
    );

    const mode =
      body?.mode === 'keyword' || body?.mode === 'regex' || body?.mode === 'flags'
        ? body.mode
        : 'flags';
    const keyword = typeof body?.keyword === 'string' ? body.keyword : '';
    const maxMatches =
      typeof body?.maxMatches === 'number' && Number.isFinite(body.maxMatches)
        ? Math.min(500, Math.max(1, Math.floor(body.maxMatches)))
        : 200;

    const outcome = await runSqliteInspector({
      action: 'search',
      dbPath: filePath,
      mode,
      keyword,
      maxMatches,
      timeoutSec: 5.5,
    });

    if (!outcome.installed) {
      res.json({
        data: {
          installed: false,
          relativePath: normalizedRelative,
          mode,
          tablesScanned: 0,
          matchCount: 0,
          truncated: false,
          matches: [],
          error: 'python3 is not installed on this host.',
        },
      });
      return;
    }

    if (!outcome.ok) {
      throw new BadRequestError(outcome.error ?? 'SQLite search failed');
    }

    res.json({
      data: {
        installed: true,
        relativePath: normalizedRelative,
        ...outcome.data,
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('SQLite artifact'));
      return;
    }
    next(err);
  }
});
