import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { ensureTriageRoot, isValidJobId, resolveContainedJobPath } from '../security/pathContainment.js';
import type { TriageJob, TriageJobSummary } from './types.js';

const jobsMap = new Map<string, TriageJob>();

function toSummary(job: TriageJob): TriageJobSummary {
  return {
    jobId: job.jobId,
    createdAt: job.createdAt,
    filename: job.identity.sanitizedName,
    sizeBytes: job.identity.sizeBytes,
    detectedMime: job.identity.detectedMime,
    magicSignature: job.identity.magicSignature,
    domainTags: job.identity.domainTags,
    flagCount: job.indicators.flags.length,
    artifactCount: job.artifacts.length,
  };
}

export async function loadExistingJobs(): Promise<void> {
  const root = await ensureTriageRoot();
  const entries = await fs.readdir(root, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidJobId(entry.name)) {
      continue;
    }
    try {
      const { jobRoot, targetPath: manifestPath } = await resolveContainedJobPath(entry.name, 'job.json', { requireExisting: true });
      const raw = await fs.readFile(manifestPath, 'utf8');
      const parsed = JSON.parse(raw) as TriageJob;
      if (parsed?.jobId === entry.name && typeof parsed.inputRelativePath === 'string' && parsed.inputRelativePath.startsWith('input/') && parsed.identity && Array.isArray(parsed.indicators?.flags) && Array.isArray(parsed.artifacts) && Array.isArray(parsed.carveHistory) && typeof parsed.createdAt === 'string') {
        const input = await resolveContainedJobPath(entry.name, parsed.inputRelativePath, { requireExisting: true });
        if (!input.normalizedRelative.startsWith('input/') || !(await fs.stat(input.targetPath)).isFile()) continue;
        parsed.workspacePath = jobRoot;
        if (parsed.identity && parsed.identity.magicMismatch === undefined) {
          parsed.identity.magicMismatch = null;
        }
        if (parsed.indicators && !Array.isArray(parsed.indicators.hashes)) {
          parsed.indicators.hashes = [];
        }
        jobsMap.set(parsed.jobId, parsed);
      }
    } catch {
      // Ignore incomplete or manually created folders without job.json
    }
  }
}

export async function saveJob(job: TriageJob): Promise<void> {
  const { jobRoot, targetPath: manifestPath } = await resolveContainedJobPath(job.jobId, 'job.json');
  const temp = path.join(jobRoot, `.manifest-${randomUUID()}`);
  await fs.writeFile(temp, JSON.stringify(job, null, 2), { flag: 'wx', mode: 0o600 });
  await fs.rename(temp, manifestPath);
  jobsMap.set(job.jobId, job);
}

export function getJob(jobId: string): TriageJob | undefined {
  return jobsMap.get(jobId);
}

export function listJobSummaries(): TriageJobSummary[] {
  return Array.from(jobsMap.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(toSummary);
}
