import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { extractArtifacts, extractionRoot } from '../exec/extract.js';
import { isToolInstalled, resolveBinwalkBinary } from '../exec/toolRegistry.js';
import { parseBinwalk3Json } from './binwalkParser.js';
import { saveJob } from './jobStore.js';
import type { TriageArtifact, TriageJob } from './types.js';

async function sha256File(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

export async function collectExtractedArtifacts(
  jobId: string,
  jobRoot: string,
  extractedDir: string,
): Promise<TriageArtifact[]> {
  const artifacts: TriageArtifact[] = [];
  const realJobRoot = await fs.realpath(jobRoot);

  async function walk(currentDir: string): Promise<void> {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      let realPath: string;
      try {
        realPath = await fs.realpath(fullPath);
      } catch {
        continue;
      }

      // Guard against zip-slip / malicious symlinks pointing outside the job directory
      if (realPath !== realJobRoot && !realPath.startsWith(`${realJobRoot}${path.sep}`)) {
        continue;
      }

      if (entry.isSymbolicLink()) {
        continue;
      }

      if (entry.isDirectory()) {
        await walk(fullPath);
        continue;
      }

      if (entry.isFile()) {
        const stat = await fs.stat(realPath);
        if (stat.nlink !== 1) continue;
        const relFromJob = path.relative(realJobRoot, realPath).split(path.sep).join('/');
        const encodedSegments = relFromJob.split('/').map(encodeURIComponent).join('/');
        artifacts.push({
          relativePath: relFromJob,
          name: entry.name,
          sizeBytes: stat.size,
          sha256: await sha256File(realPath),
          downloadUrl: `/api/triage/${encodeURIComponent(jobId)}/files/${encodedSegments}`,
        });
      }
    }
  }

  await walk(extractedDir);
  artifacts.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return artifacts;
}

export async function carveJobArtifacts(job: TriageJob): Promise<{
  methodsUsed: string[];
  logs: string[];
  artifacts: TriageArtifact[];
}> {
  const extractedDir = await extractionRoot(job.jobId);
  const methodsUsed: string[] = [];
  const logs: string[] = [];
  const isArchive = job.identity.domainTags.includes('archive');
  const ext = path.extname(job.identity.sanitizedName).toLowerCase();
  const isRar = job.identity.detectedMime.includes('rar') || ext === '.rar';

  if (isArchive) {
    if (isRar && (await isToolInstalled('unrar'))) {
      methodsUsed.push('unrar');
      const { result: res } = await extractArtifacts(job.jobId, job.inputRelativePath, 'unrar',
        (input, output) => ['x', '-y', '-p-', '--', input, output + '/']);
      logs.push(`[unrar x] status=${res.status} exit=${res.exitCode ?? 'n/a'}\n${res.stdout || res.stderr}`.trim());
    } else if (await isToolInstalled('7z')) {
      methodsUsed.push('7z');
      const { result: res } = await extractArtifacts(job.jobId, job.inputRelativePath, '7z',
        (input, output) => ['x', '-y', '-p', `-o${output}`, '--', input]);
      logs.push(`[7z x] status=${res.status} exit=${res.exitCode ?? 'n/a'}\n${res.stdout || res.stderr}`.trim());
    } else {
      logs.push('[archive] Neither 7z nor unrar is installed on this host.');
    }
  }

  const binwalkChoice = await resolveBinwalkBinary();
  if (binwalkChoice) {
    methodsUsed.push(binwalkChoice.binary);
    if (binwalkChoice.isV3) {
      const { result: bwRes } = await extractArtifacts(
        job.jobId,
        job.inputRelativePath,
        binwalkChoice.binary,
        (input, output) => ['-Me', '-C', output, '--log', '-', '--', input],
      );
      const parsed = parseBinwalk3Json(bwRes.stdout);
      const detail = parsed ? parsed.formatted : bwRes.stdout || bwRes.stderr;
      logs.push(
        `[${binwalkChoice.binary} -Me] status=${bwRes.status} exit=${bwRes.exitCode ?? 'n/a'}\n${detail}`.trim(),
      );
    } else {
      const { result: bwRes } = await extractArtifacts(
        job.jobId,
        job.inputRelativePath,
        binwalkChoice.binary,
        (input) => ['-Me', '--', input],
      );
      logs.push(
        `[${binwalkChoice.binary} -Me] status=${bwRes.status} exit=${bwRes.exitCode ?? 'n/a'}\n${bwRes.stdout || bwRes.stderr}`.trim(),
      );
    }
  } else {
    logs.push('[binwalk] Neither binwalk3 nor binwalk is installed on this host.');
  }

  const artifacts = await collectExtractedArtifacts(job.jobId, job.workspacePath, extractedDir);
  job.artifacts = artifacts;
  job.carveHistory.push({
    ranAt: new Date().toISOString(),
    methodsUsed,
    logs,
  });
  await saveJob(job);

  return {
    methodsUsed,
    logs,
    artifacts,
  };
}
