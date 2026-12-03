import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { BadRequestError, PayloadTooLargeError } from '../errors.js';
import { ensureTriageRoot, sanitizeFilename } from '../security/pathContainment.js';
import { saveJob } from './jobStore.js';
import { runInitialTriage } from './runner.js';
import type { TriageJob } from './types.js';

export async function createTriageJobFromBuffer(
  buffer: Buffer,
  originalName: string,
): Promise<TriageJob> {
  if (buffer.length === 0) {
    throw new BadRequestError('Extracted artifact payload is empty');
  }
  if (buffer.length > config.maxUploadBytes) {
    throw new PayloadTooLargeError('Extracted artifact exceeds maximum upload size limit');
  }

  const sanitizedName = sanitizeFilename(originalName);
  const newJobId = crypto.randomBytes(8).toString('hex');
  const triageRoot = await ensureTriageRoot();
  const newJobDir = path.join(triageRoot, newJobId);
  const inputDir = path.join(newJobDir, 'input');

  await fs.mkdir(newJobDir, { mode: 0o700 });
  await fs.mkdir(inputDir, { mode: 0o700 });

  try {
    const destPath = path.join(inputDir, sanitizedName);
    await fs.writeFile(destPath, buffer, { mode: 0o600 });

    const newJob = await runInitialTriage({
      jobId: newJobId,
      workspacePath: newJobDir,
      inputFilePath: destPath,
      inputRelativePath: `input/${sanitizedName}`,
      originalName: originalName || sanitizedName,
      sanitizedName,
    });

    await saveJob(newJob);
    return newJob;
  } catch (err) {
    await fs.rm(newJobDir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}
