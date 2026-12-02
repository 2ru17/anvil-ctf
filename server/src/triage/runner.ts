import crypto from 'node:crypto';
import {
  computeFileMetrics,
  detectDomainTags,
  detectMagicMismatch,
  extractIndicators,
} from './analyzers.js';
import type { TriageCheckResult, TriageJob } from './types.js';

export async function runInitialTriage(params: {
  jobId?: string;
  workspacePath: string;
  inputFilePath: string;
  inputRelativePath: string;
  originalName: string;
  sanitizedName: string;
}): Promise<TriageJob> {
  const jobId = params.jobId ?? crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  const absFile = params.inputFilePath;

  const metrics = await computeFileMetrics(absFile);
  const fileDescription = metrics.magicSignature;
  const detectedMime = 'application/octet-stream';
  const domainTags = detectDomainTags(detectedMime, fileDescription, params.sanitizedName);
  const magicMismatch = detectMagicMismatch(params.sanitizedName, fileDescription, detectedMime);
  const indicators = extractIndicators('');
  const checks: TriageCheckResult[] = [];
  return {
    jobId,
    createdAt: new Date().toISOString(),
    workspacePath: params.workspacePath,
    inputRelativePath: params.inputRelativePath,
    identity: {
      originalName: params.originalName,
      sanitizedName: params.sanitizedName,
      sizeBytes: metrics.sizeBytes,
      sha256: metrics.sha256,
      md5: metrics.md5,
      magicBytesHex: metrics.magicBytesHex,
      magicBytesAscii: metrics.magicBytesAscii,
      magicSignature: metrics.magicSignature,
      detectedMime,
      fileDescription,
      domainTags,
      magicMismatch,
    },
    indicators,
    checks,
    artifacts: [],
    carveHistory: [],
  };
}
