import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { BadRequestError, ForbiddenError, NotFoundError } from '../errors.js';
import { extractArtifacts, extractionRoot } from '../exec/extract.js';
import { safeExecFile } from '../exec/safeExec.js';
import { isToolInstalled } from '../exec/toolRegistry.js';
import {
  assertValidJobId,
  resolveContainedJobPath,
  sanitizeFilename,
} from '../security/pathContainment.js';
import { collectExtractedArtifacts } from '../triage/carver.js';
import { getJob, saveJob } from '../triage/jobStore.js';
import type { TriageJob } from '../triage/types.js';
import { buildJobWordlist } from '../triage/wordlistService.js';

export const archiveRouter = Router();

function assertValidPassword(raw: unknown, field = 'password'): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw new BadRequestError(`Field "${field}" must be a string`);
  }
  if (raw.length > 256 || /[\0\r\n]/.test(raw)) {
    throw new BadRequestError(
      'Password must be <= 256 chars and contain no control characters',
    );
  }
  return raw;
}

function parseCustomPasswords(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new BadRequestError('Field "customPasswords" must be an array');
  }
  if (raw.length > 200) {
    throw new BadRequestError('Too many custom passwords (max 200)');
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const val = assertValidPassword(raw[i], `customPasswords[${i}]`);
    if (val) out.push(val);
  }
  return out;
}

async function resolveArchiveTarget(
  jobIdRaw: string | undefined,
  relativePathRaw: unknown,
): Promise<{
  jobId: string;
  job: TriageJob;
  jobRoot: string;
  targetPath: string;
  normalizedRelative: string;
}> {
  const jobId = assertValidJobId(jobIdRaw);
  const job = getJob(jobId);
  if (!job) {
    throw new NotFoundError('Triage job', jobId);
  }

  const requestedRel =
    typeof relativePathRaw === 'string' && relativePathRaw.trim()
      ? relativePathRaw.trim()
      : job.inputRelativePath;

  const { jobRoot, targetPath, normalizedRelative } = await resolveContainedJobPath(
    jobId,
    requestedRel,
    { requireExisting: true },
  );

  if (
    !normalizedRelative.startsWith('input/') &&
    !normalizedRelative.startsWith('extracted/')
  ) {
    throw new ForbiddenError(
      'Artifact operations are restricted to input/ and extracted/ directories',
    );
  }

  const stat = await fs.stat(targetPath);
  if (!stat.isFile()) {
    throw new NotFoundError('Artifact file', normalizedRelative);
  }

  return { jobId, job, jobRoot, targetPath, normalizedRelative };
}

function detectArchiveToolPreference(
  targetPath: string,
  normalizedRelative: string,
  job: TriageJob,
): boolean {
  const ext = path.extname(targetPath).toLowerCase();
  return (
    ext === '.rar' ||
    (normalizedRelative === job.inputRelativePath &&
      job.identity.detectedMime.toLowerCase().includes('rar'))
  );
}

archiveRouter.post('/:jobId/extract', async (req, res, next) => {
  try {
    const body = req.body as { password?: unknown; relativePath?: unknown } | undefined;
    const password = assertValidPassword(body?.password, 'password');

    const { jobId, job, targetPath, normalizedRelative } = await resolveArchiveTarget(
      req.params.jobId,
      body?.relativePath,
    );

    const isRar = detectArchiveToolPreference(targetPath, normalizedRelative, job);

    let tool: 'unrar' | '7z' = isRar ? 'unrar' : '7z';
    let extraction;

    if (isRar && (await isToolInstalled('unrar'))) {
      tool = 'unrar';
      extraction = await extractArtifacts(
        jobId,
        normalizedRelative,
        tool,
        (input, output) => [
          'x',
          '-y',
          password ? `-p${password}` : '-p-',
          '--',
          input,
          `${output}/`,
        ],
      );
    } else if (await isToolInstalled('7z')) {
      tool = '7z';
      extraction = await extractArtifacts(
        jobId,
        normalizedRelative,
        tool,
        (input, output) => ['x', '-y', `-p${password}`, `-o${output}`, '--', input],
      );
    }

    if (!extraction) {
      res.json({
        data: {
          installed: false,
          success: false,
          tool,
          wrongPassword: false,
          log: 'Neither 7z nor unrar is installed on this host.',
          extractedFiles: [],
          allArtifacts: job.artifacts,
        },
      });
      return;
    }

    const { result: execRes, directory } = extraction;
    const extractedRoot = await extractionRoot(jobId);
    const combinedOutput = [execRes.stdout, execRes.stderr].filter(Boolean).join('\n').trim();
    const wrongPassword =
      execRes.status === 'nonzero' &&
      /wrong password|incorrect password|data error in encrypted file|cannot open encrypted archive/i.test(
        combinedOutput,
      );
    const success = execRes.status === 'ok' && !wrongPassword;

    const extractedFiles = directory
      ? await collectExtractedArtifacts(job.jobId, job.workspacePath, directory)
      : [];
    const allArtifacts = await collectExtractedArtifacts(
      job.jobId,
      job.workspacePath,
      extractedRoot,
    );

    const logText = `[${tool} x] status=${execRes.status} exit=${execRes.exitCode ?? 'n/a'}\n${
      combinedOutput || '(no output)'
    }`;

    job.artifacts = allArtifacts;
    job.carveHistory.push({
      ranAt: new Date().toISOString(),
      methodsUsed: [tool],
      logs: [logText],
    });
    await saveJob(job);

    res.json({
      data: {
        installed: true,
        success,
        tool,
        wrongPassword,
        log: logText,
        extractedFiles,
        allArtifacts,
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('Archive file'));
      return;
    }
    next(err);
  }
});

archiveRouter.post('/:jobId/probe', async (req, res, next) => {
  try {
    const body = req.body as
      | {
          relativePath?: unknown;
          useJobWordlist?: unknown;
          includeMini?: unknown;
          customPasswords?: unknown;
          maxAttempts?: unknown;
        }
      | undefined;

    const { jobId, job, targetPath, normalizedRelative } = await resolveArchiveTarget(
      req.params.jobId,
      body?.relativePath,
    );

    const isRar = detectArchiveToolPreference(targetPath, normalizedRelative, job);
    let tool: 'unrar' | '7z' | null = null;
    if (isRar && (await isToolInstalled('unrar'))) {
      tool = 'unrar';
    } else if (await isToolInstalled('7z')) {
      tool = '7z';
    }

    if (!tool) {
      res.json({
        data: {
          installed: false,
          found: false,
          matchedPassword: null,
          tool: isRar ? 'unrar' : '7z',
          attempts: 0,
          totalCandidates: 0,
          durationMs: 0,
          timedOut: false,
          extractedFiles: [],
          allArtifacts: job.artifacts,
          log: 'Neither 7z nor unrar is installed on this host.',
        },
      });
      return;
    }

    const customPasswords = parseCustomPasswords(body?.customPasswords);
    const useJobWordlist = body?.useJobWordlist !== false;
    const includeMini = body?.includeMini !== false;
    const rawMax =
      typeof body?.maxAttempts === 'number' && Number.isFinite(body.maxAttempts)
        ? Math.floor(body.maxAttempts)
        : 250;
    const maxAttempts = Math.min(600, Math.max(1, rawMax));

    const seen = new Set<string>();
    const candidates: string[] = [];
    const pushCand = (pw: string) => {
      if (candidates.length >= maxAttempts) return;
      if (pw.length > 256 || /[\0\r\n]/.test(pw) || seen.has(pw)) return;
      seen.add(pw);
      candidates.push(pw);
    };

    pushCand('');
    for (const pw of customPasswords) pushCand(pw);
    if (useJobWordlist && candidates.length < maxAttempts) {
      const wl = await buildJobWordlist(job, {
        includeMini,
        includePermutations: true,
        maxCandidates: maxAttempts + 64,
      });
      for (const pw of wl.candidates) pushCand(pw);
    }

    const startedAt = Date.now();
    const deadlineMs = startedAt + 20_000;
    let attempts = 0;
    let matchedPassword: string | null = null;
    let timedOut = false;
    let lastExecLog = '';

    for (let i = 0; i < candidates.length; i += 4) {
      if (Date.now() >= deadlineMs) {
        timedOut = true;
        break;
      }
      const batch = candidates.slice(i, i + 4);
      const results = await Promise.all(
        batch.map(async (pw) => {
          const args =
            tool === 'unrar'
              ? ['t', '-y', pw ? `-p${pw}` : '-p-', '--', targetPath]
              : ['t', '-y', `-p${pw}`, '--', targetPath];
          const execRes = await safeExecFile(tool, args, {
            timeoutMs: 3_500,
            maxBufferBytes: 512 * 1024,
          });
          return { pw, execRes };
        }),
      );

      for (const item of results) {
        attempts += 1;
        const combined = [item.execRes.stdout, item.execRes.stderr]
          .filter(Boolean)
          .join('\n')
          .trim();
        lastExecLog = combined;
        if (item.execRes.status === 'ok') {
          matchedPassword = item.pw;
          break;
        }
      }
      if (matchedPassword !== null) break;
    }

    if (matchedPassword === null) {
      res.json({
        data: {
          installed: true,
          found: false,
          matchedPassword: null,
          tool,
          attempts,
          totalCandidates: candidates.length,
          durationMs: Date.now() - startedAt,
          timedOut,
          extractedFiles: [],
          allArtifacts: job.artifacts,
          log: `[${tool} probe] Tested ${attempts}/${candidates.length} password(s); no match.${
            lastExecLog ? `\n${lastExecLog.slice(0, 400)}` : ''
          }`,
        },
      });
      return;
    }

    const matchedPw = matchedPassword;
    // Extract with matched password inside isolated bwrap extraction flow.
    const extraction = await extractArtifacts(
      jobId,
      normalizedRelative,
      tool,
      tool === 'unrar'
        ? (input, output) => [
            'x',
            '-y',
            matchedPw ? `-p${matchedPw}` : '-p-',
            '--',
            input,
            `${output}/`,
          ]
        : (input, output) => [
            'x',
            '-y',
            `-p${matchedPw}`,
            `-o${output}`,
            '--',
            input,
          ],
    );

    const extractedRoot = await extractionRoot(jobId);
    const extractedFiles = extraction.directory
      ? await collectExtractedArtifacts(job.jobId, job.workspacePath, extraction.directory)
      : [];
    const allArtifacts = await collectExtractedArtifacts(
      job.jobId,
      job.workspacePath,
      extractedRoot,
    );
    const extractOutput = [extraction.result.stdout, extraction.result.stderr]
      .filter(Boolean)
      .join('\n')
      .trim();
    const logText = `[${tool} probe] Match found at attempt #${attempts}: ${
      matchedPassword === '' ? '(empty password)' : matchedPassword
    }\n[${tool} x] status=${extraction.result.status}\n${extractOutput || '(done)'}`;

    job.artifacts = allArtifacts;
    job.carveHistory.push({
      ranAt: new Date().toISOString(),
      methodsUsed: [`${tool}-probe`],
      logs: [logText],
    });
    await saveJob(job);

    res.json({
      data: {
        installed: true,
        found: true,
        matchedPassword,
        tool,
        attempts,
        totalCandidates: candidates.length,
        durationMs: Date.now() - startedAt,
        timedOut: false,
        extractedFiles,
        allArtifacts,
        log: logText,
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('Archive file'));
      return;
    }
    next(err);
  }
});

archiveRouter.post('/:jobId/steghide-probe', async (req, res, next) => {
  try {
    const body = req.body as
      | {
          relativePath?: unknown;
          password?: unknown;
          mode?: unknown;
          useJobWordlist?: unknown;
          includeMini?: unknown;
          customPasswords?: unknown;
          maxAttempts?: unknown;
        }
      | undefined;

    const { jobId, job, jobRoot, targetPath } = await resolveArchiveTarget(
      req.params.jobId,
      body?.relativePath,
    );

    if (!(await isToolInstalled('steghide'))) {
      res.json({
        data: {
          installed: false,
          found: false,
          matchedPassword: null,
          attempts: 0,
          totalCandidates: 0,
          durationMs: 0,
          timedOut: false,
          extractedFiles: [],
          allArtifacts: job.artifacts,
          log: 'steghide is not installed on this host.',
        },
      });
      return;
    }

    const mode = body?.mode === 'single' ? 'single' : 'wordlist';
    const singlePassword = assertValidPassword(body?.password, 'password');
    const customPasswords = parseCustomPasswords(body?.customPasswords);
    const useJobWordlist = body?.useJobWordlist !== false;
    const includeMini = body?.includeMini !== false;
    const rawMax =
      typeof body?.maxAttempts === 'number' && Number.isFinite(body.maxAttempts)
        ? Math.floor(body.maxAttempts)
        : 250;
    const maxAttempts = Math.min(600, Math.max(1, rawMax));

    const candidates: string[] = [];
    const seen = new Set<string>();
    const pushCand = (pw: string) => {
      if (candidates.length >= maxAttempts) return;
      if (pw.length > 256 || /[\0\r\n]/.test(pw) || seen.has(pw)) return;
      seen.add(pw);
      candidates.push(pw);
    };

    if (mode === 'single') {
      pushCand(singlePassword);
    } else {
      if (singlePassword) pushCand(singlePassword);
      pushCand('');
      for (const pw of customPasswords) pushCand(pw);
      if (useJobWordlist && candidates.length < maxAttempts) {
        const wl = await buildJobWordlist(job, {
          includeMini,
          includePermutations: true,
          maxCandidates: maxAttempts + 64,
        });
        for (const pw of wl.candidates) pushCand(pw);
      }
    }

    const startedAt = Date.now();
    const deadlineMs = startedAt + 20_000;
    const staging = await fs.mkdtemp(path.join(jobRoot, '.steghide-'));
    let attempts = 0;
    let matchedPassword: string | null = null;
    let matchedStagedPath: string | null = null;
    let timedOut = false;
    let lastOutput = '';

    try {
      for (let i = 0; i < candidates.length; i += 4) {
        if (Date.now() >= deadlineMs) {
          timedOut = true;
          break;
        }
        const batch = candidates.slice(i, i + 4);
        const batchResults = await Promise.all(
          batch.map(async (pw, batchIdx) => {
            const outFile = path.join(staging, `out-${i + batchIdx}.bin`);
            const execRes = await safeExecFile(
              'steghide',
              ['extract', '-sf', targetPath, '-xf', outFile, '-p', pw, '-f', '-q'],
              { timeoutMs: 4_000, maxBufferBytes: 512 * 1024 },
            );
            return { pw, outFile, execRes };
          }),
        );

        for (const item of batchResults) {
          attempts += 1;
          const combined = [item.execRes.stdout, item.execRes.stderr]
            .filter(Boolean)
            .join('\n')
            .trim();
          if (combined) lastOutput = combined;

          if (item.execRes.status === 'ok' && matchedPassword === null) {
            const st = await fs.lstat(item.outFile).catch(() => null);
            if (st?.isFile() && !st.isSymbolicLink()) {
              matchedPassword = item.pw;
              matchedStagedPath = item.outFile;
            }
          }
        }
        if (matchedPassword !== null) break;
      }

      if (matchedPassword === null || !matchedStagedPath) {
        res.json({
          data: {
            installed: true,
            found: false,
            matchedPassword: null,
            attempts,
            totalCandidates: candidates.length,
            durationMs: Date.now() - startedAt,
            timedOut,
            extractedFiles: [],
            allArtifacts: job.artifacts,
            log: `[steghide probe] Tested ${attempts}/${candidates.length} passphrase(s); no hidden payload extracted.${
              lastOutput ? `\n${lastOutput}` : ''
            }`,
          },
        });
        return;
      }

      // Inspect original embedded filename if reported by steghide info
      let embeddedName = 'steghide_extracted.bin';
      const infoRes = await safeExecFile(
        'steghide',
        ['info', '-p', matchedPassword, targetPath],
        { timeoutMs: 3_000, maxBufferBytes: 256 * 1024 },
      );
      const infoText = `${infoRes.stdout}\n${infoRes.stderr}`;
      const nameMatch = infoText.match(/embedded file\s+"([^"]+)"/i);
      if (nameMatch?.[1]) {
        embeddedName = sanitizeFilename(nameMatch[1]);
      }

      const extractedRoot = await extractionRoot(jobId);
      const destDir = path.join(
        extractedRoot,
        `steghide-${crypto.randomBytes(3).toString('hex')}`,
      );
      await fs.mkdir(destDir, { recursive: true, mode: 0o700 });
      const destFile = path.join(destDir, embeddedName);
      await fs.rename(matchedStagedPath, destFile);
      await fs.chmod(destFile, 0o600);

      const extractedFiles = await collectExtractedArtifacts(
        job.jobId,
        job.workspacePath,
        destDir,
      );
      const allArtifacts = await collectExtractedArtifacts(
        job.jobId,
        job.workspacePath,
        extractedRoot,
      );

      const logText = `[steghide extract] Passphrase matched at attempt #${attempts}: ${
        matchedPassword === '' ? '(empty passphrase)' : matchedPassword
      }\nExtracted artifact: ${embeddedName}`;

      job.artifacts = allArtifacts;
      job.carveHistory.push({
        ranAt: new Date().toISOString(),
        methodsUsed: ['steghide'],
        logs: [logText],
      });
      await saveJob(job);

      res.json({
        data: {
          installed: true,
          found: true,
          matchedPassword,
          attempts,
          totalCandidates: candidates.length,
          durationMs: Date.now() - startedAt,
          timedOut: false,
          extractedFiles,
          allArtifacts,
          log: logText,
        },
      });
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('Stego carrier file'));
      return;
    }
    next(err);
  }
});
