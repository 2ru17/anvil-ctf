import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { lookupBinaryHelp } from '../cmdBuilder/helpService.js';
import { ForbiddenError, NotFoundError } from '../errors.js';
import { assertValidJobId, ensureTriageRoot } from '../security/pathContainment.js';
import { getJob } from '../triage/jobStore.js';

const MAX_LISTED_FILES = 250;
const MAX_WALK_DEPTH = 4;

export interface JobFileListEntry {
  relativePath: string;
  inputCwdPath: string;
  bucket: 'input' | 'extracted';
  name: string;
  sizeBytes: number;
}

async function listBucketFiles(
  jobRoot: string,
  bucket: 'input' | 'extracted',
  out: JobFileListEntry[],
): Promise<{ truncated: boolean }> {
  const bucketDir = path.join(jobRoot, bucket);
  let realBucket: string;
  try {
    realBucket = await fs.realpath(bucketDir);
  } catch {
    return { truncated: false };
  }
  if (realBucket !== bucketDir && !realBucket.startsWith(`${jobRoot}${path.sep}`)) {
    return { truncated: false };
  }

  let truncated = false;

  async function walk(currentDir: string, depth: number): Promise<void> {
    if (out.length >= MAX_LISTED_FILES) {
      truncated = true;
      return;
    }
    if (depth > MAX_WALK_DEPTH) {
      truncated = true;
      return;
    }

    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));

    for (const entry of entries) {
      if (out.length >= MAX_LISTED_FILES) {
        truncated = true;
        return;
      }
      if (entry.isSymbolicLink()) continue;

      const fullPath = path.join(currentDir, entry.name);
      let realPath: string;
      try {
        realPath = await fs.realpath(fullPath);
      } catch {
        continue;
      }
      if (realPath !== fullPath || !realPath.startsWith(`${jobRoot}${path.sep}`)) {
        continue;
      }

      if (entry.isDirectory()) {
        await walk(fullPath, depth + 1);
        continue;
      }

      if (entry.isFile()) {
        let stat;
        try {
          stat = await fs.stat(realPath);
        } catch {
          continue;
        }
        if (!stat.isFile() || stat.nlink !== 1) continue;
        const relFromJob = path.relative(jobRoot, realPath).split(path.sep).join('/');
        const relFromBucket = path.relative(bucketDir, realPath).split(path.sep).join('/');
        const inputCwdPath = bucket === 'input' ? relFromBucket : `../extracted/${relFromBucket}`;
        out.push({
          relativePath: relFromJob,
          inputCwdPath,
          bucket,
          name: entry.name,
          sizeBytes: stat.size,
        });
      }
    }
  }

  await walk(bucketDir, 0);
  return { truncated };
}

export const cmdBuilderRouter = Router();

cmdBuilderRouter.post('/help', async (req, res, next) => {
  try {
    const body = req.body as { binary?: unknown; forceRefresh?: unknown } | undefined;
    const result = await lookupBinaryHelp(body?.binary, body?.forceRefresh === true);
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
});

cmdBuilderRouter.get('/files/:jobId', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const job = getJob(jobId);
    if (!job) {
      throw new NotFoundError('Triage job', jobId);
    }

    const triageRoot = await ensureTriageRoot();
    const expectedJobDir = path.resolve(triageRoot, jobId);
    let jobRoot: string;
    try {
      jobRoot = await fs.realpath(expectedJobDir);
    } catch {
      throw new NotFoundError('Triage job directory', jobId);
    }
    if (jobRoot !== expectedJobDir) {
      throw new ForbiddenError('Job root escaped triage directory');
    }

    const files: JobFileListEntry[] = [];
    const inputRes = await listBucketFiles(jobRoot, 'input', files);
    const extRes = await listBucketFiles(jobRoot, 'extracted', files);

    res.json({
      data: {
        jobId,
        primaryInputFile: job.identity.sanitizedName,
        files,
        truncated: inputRes.truncated || extRes.truncated,
      },
    });
  } catch (err) {
    next(err);
  }
});
