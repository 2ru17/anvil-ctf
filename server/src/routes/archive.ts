import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { BadRequestError, ForbiddenError, NotFoundError } from '../errors.js';
import { extractArtifacts, extractionRoot } from '../exec/extract.js';
import { isToolInstalled } from '../exec/toolRegistry.js';
import { assertValidJobId, resolveContainedJobPath } from '../security/pathContainment.js';
import { collectExtractedArtifacts } from '../triage/carver.js';
import { getJob, saveJob } from '../triage/jobStore.js';

export const archiveRouter = Router();

archiveRouter.post('/:jobId/extract', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const job = getJob(jobId);
    if (!job) {
      throw new NotFoundError('Triage job', jobId);
    }

    const body = req.body as { password?: unknown; relativePath?: unknown } | undefined;
    let password = '';
    if (body?.password !== undefined && body.password !== null) {
      if (typeof body.password !== 'string') {
        throw new BadRequestError('Field "password" must be a string');
      }
      if (body.password.length > 256 || /[\0\r\n]/.test(body.password)) {
        throw new BadRequestError('Password must be <= 256 chars and contain no control characters');
      }
      password = body.password;
    }

    const requestedRel =
      typeof body?.relativePath === 'string' && body.relativePath.trim()
        ? body.relativePath.trim()
        : job.inputRelativePath;

    const { targetPath, normalizedRelative } = await resolveContainedJobPath(jobId, requestedRel, {
      requireExisting: true,
    });

    if (
      !normalizedRelative.startsWith('input/') &&
      !normalizedRelative.startsWith('extracted/')
    ) {
      throw new ForbiddenError('Archive extraction is restricted to input/ and extracted/ directories');
    }

    const stat = await fs.stat(targetPath);
    if (!stat.isFile()) {
      throw new NotFoundError('Archive file', normalizedRelative);
    }

    const ext = path.extname(targetPath).toLowerCase();
    const isRar =
      ext === '.rar' ||
      (normalizedRelative === job.inputRelativePath &&
        job.identity.detectedMime.toLowerCase().includes('rar'));

    let tool: 'unrar' | '7z' = isRar ? 'unrar' : '7z';
    let extraction;

    if (isRar && (await isToolInstalled('unrar'))) {
      tool = 'unrar';
      extraction = await extractArtifacts(jobId, normalizedRelative, tool,
        (input, output) => ['x', '-y', password ? `-p${password}` : '-p-', '--', input, output + '/']);
    } else if (await isToolInstalled('7z')) {
      tool = '7z';
      extraction = await extractArtifacts(jobId, normalizedRelative, tool,
        (input, output) => ['x', '-y', `-p${password}`, `-o${output}`, '--', input]);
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

    const extractedFiles = directory ? await collectExtractedArtifacts(job.jobId, job.workspacePath, directory) : [];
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
