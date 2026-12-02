import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { Router, type Request } from 'express';
import multer from 'multer';
import { config } from '../config.js';
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
} from '../errors.js';
import {
  assertValidJobId,
  ensureTriageRoot,
  resolveContainedJobPath,
  sanitizeFilename,
} from '../security/pathContainment.js';
import { carveJobArtifacts } from '../triage/carver.js';
import { getJob, listJobSummaries, saveJob } from '../triage/jobStore.js';
import { runInitialTriage } from '../triage/runner.js';

interface UploadRequest extends Request {
  anvilJobId?: string;
  anvilJobDir?: string;
  anvilSanitizedName?: string;
}

const INLINE_SAFE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
};

const storage = multer.diskStorage({
  destination(req, _file, cb) {
    const uploadReq = req as UploadRequest;
    const jobId = crypto.randomBytes(8).toString('hex');
    ensureTriageRoot()
      .then(async (root) => {
        const jobDir = path.join(root, jobId);
        const inputDir = path.join(jobDir, 'input');
        await fs.mkdir(jobDir, { mode: 0o700 });
        await fs.mkdir(inputDir, { mode: 0o700 });
        uploadReq.anvilJobId = jobId;
        uploadReq.anvilJobDir = jobDir;
        cb(null, inputDir);
      })
      .catch((err) => cb(err instanceof Error ? err : new Error(String(err)), ''));
  },
  filename(req, file, cb) {
    const uploadReq = req as UploadRequest;
    const safeName = sanitizeFilename(file.originalname);
    uploadReq.anvilSanitizedName = safeName;
    cb(null, safeName);
  },
});

const uploadMiddleware = multer({
  storage,
  limits: {
    fileSize: config.maxUploadBytes,
    files: 1,
    fields: 0,
    parts: 2,
  },
});

export const triageRouter = Router();

triageRouter.get('/jobs', (_req, res) => {
  res.json({ data: listJobSummaries() });
});

triageRouter.post(
  '/upload',
  uploadMiddleware.single('file'),
  async (req, res, next) => {
    const uploadReq = req as UploadRequest;
    try {
      if (!req.file || !uploadReq.anvilJobId || !uploadReq.anvilJobDir) {
        throw new BadRequestError('Multipart field "file" is required');
      }

      const sanitizedName = uploadReq.anvilSanitizedName ?? path.basename(req.file.path);
      const job = await runInitialTriage({
        jobId: uploadReq.anvilJobId,
        workspacePath: uploadReq.anvilJobDir,
        inputFilePath: req.file.path,
        inputRelativePath: `input/${sanitizedName}`,
        originalName: req.file.originalname,
        sanitizedName,
      });

      await saveJob(job);

      res
        .status(201)
        .setHeader('Location', `/api/triage/${encodeURIComponent(job.jobId)}`)
        .json({ data: job });
    } catch (err) {
      next(err);
    }
  },
);

triageRouter.post(
  '/upload-base64',
  async (req, res, next) => {
    try {
      const body = req.body as { filename?: unknown; base64?: unknown } | undefined;
      if (!body || typeof body.base64 !== 'string') {
        throw new BadRequestError('Field "base64" is required');
      }

      const rawBase64 = body.base64.trim();
      const withoutDataUrl = rawBase64.replace(/^data:[^;,]+;base64,/i, '');
      const cleanBase64 = withoutDataUrl.replace(/\s+/g, '');

      if (!cleanBase64 || !/^[A-Za-z0-9+/_-]*={0,2}$/.test(cleanBase64)) {
        throw new BadRequestError('Invalid Base64 payload');
      }

      const normalized = cleanBase64.replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
      const decoded = Buffer.from(padded, 'base64');

      if (decoded.length === 0) {
        throw new BadRequestError('Decoded Base64 payload is empty');
      }
      if (decoded.length > config.maxUploadBytes) {
        throw new PayloadTooLargeError('Decoded payload exceeds maximum upload size limit');
      }

      const sanitizedName = sanitizeFilename(
        typeof body.filename === 'string' && body.filename.trim()
          ? body.filename.trim()
          : 'decoded-payload.bin',
      );
      const jobId = crypto.randomBytes(8).toString('hex');
      const triageRoot = await ensureTriageRoot();
      const jobDir = path.join(triageRoot, jobId);
      const inputDir = path.join(jobDir, 'input');
      await fs.mkdir(jobDir, { mode: 0o700 });
      await fs.mkdir(inputDir, { mode: 0o700 });

      const inputFilePath = path.join(inputDir, sanitizedName);
      await fs.writeFile(inputFilePath, decoded, { mode: 0o600 });

      const job = await runInitialTriage({
        jobId,
        workspacePath: jobDir,
        inputFilePath,
        inputRelativePath: `input/${sanitizedName}`,
        originalName: sanitizedName,
        sanitizedName,
      });

      await saveJob(job);

      res
        .status(201)
        .setHeader('Location', `/api/triage/${encodeURIComponent(job.jobId)}`)
        .json({ data: job });
    } catch (err) {
      next(err);
    }
  },
);

triageRouter.post('/:jobId/retriage', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const parentJob = getJob(jobId);
    if (!parentJob) {
      throw new NotFoundError('Triage job', jobId);
    }

    const body = req.body as { relativePath?: unknown } | undefined;
    const relativePath = typeof body?.relativePath === 'string' ? body.relativePath.trim() : '';
    if (!relativePath) {
      throw new BadRequestError('Field "relativePath" is required');
    }

    const { targetPath, normalizedRelative } = await resolveContainedJobPath(jobId, relativePath, {
      requireExisting: true,
    });

    if (
      !normalizedRelative.startsWith('extracted/') &&
      !normalizedRelative.startsWith('input/')
    ) {
      throw new ForbiddenError('Re-triage is restricted to input/ and extracted/ directories');
    }

    const stat = await fs.stat(targetPath);
    if (!stat.isFile()) {
      throw new NotFoundError('Artifact file', normalizedRelative);
    }
    if (stat.size > config.maxUploadBytes) {
      throw new PayloadTooLargeError('Artifact exceeds maximum allowed size limit');
    }

    const sanitizedName = sanitizeFilename(path.basename(targetPath));
    const newJobId = crypto.randomBytes(8).toString('hex');
    const triageRoot = await ensureTriageRoot();
    const newJobDir = path.join(triageRoot, newJobId);
    const inputDir = path.join(newJobDir, 'input');
    await fs.mkdir(newJobDir, { mode: 0o700 });
    await fs.mkdir(inputDir, { mode: 0o700 });

    const destPath = path.join(inputDir, sanitizedName);
    await fs.copyFile(targetPath, destPath);

    const newJob = await runInitialTriage({
      jobId: newJobId,
      workspacePath: newJobDir,
      inputFilePath: destPath,
      inputRelativePath: `input/${sanitizedName}`,
      originalName: path.basename(targetPath),
      sanitizedName,
    });

    await saveJob(newJob);

    res
      .status(201)
      .setHeader('Location', `/api/triage/${encodeURIComponent(newJob.jobId)}`)
      .json({ data: newJob });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('Artifact file'));
      return;
    }
    next(err);
  }
});

triageRouter.get('/:jobId', (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const job = getJob(jobId);
    if (!job) {
      throw new NotFoundError('Triage job', jobId);
    }
    res.json({ data: job });
  } catch (err) {
    next(err);
  }
});

triageRouter.post('/:jobId/carve', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const job = getJob(jobId);
    if (!job) {
      throw new NotFoundError('Triage job', jobId);
    }

    const result = await carveJobArtifacts(job);
    res.json({
      data: {
        jobId: job.jobId,
        ...result,
      },
    });
  } catch (err) {
    next(err);
  }
});

triageRouter.get('/:jobId/files/*', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const paramsMap = req.params as Record<string, string>;
    const wildcardPath = paramsMap['0'] ?? '';

    const { targetPath, normalizedRelative } = await resolveContainedJobPath(jobId, wildcardPath, {
      requireExisting: true,
    });

    if (
      !normalizedRelative.startsWith('input/') &&
      !normalizedRelative.startsWith('extracted/')
    ) {
      throw new ForbiddenError('File reads are restricted to input/ and extracted/ directories');
    }

    const file = await fs.open(targetPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      // Check the inode actually opened before returning any bytes.
      const openedPath = await fs.realpath(`/proc/self/fd/${file.fd}`);
      const stat = await file.stat();
      if (openedPath !== targetPath || stat.nlink !== 1) {
        throw new ForbiddenError('Artifact path changed before download');
      }
      if (!stat.isFile()) throw new NotFoundError('Artifact file', normalizedRelative);

      const filename = path.basename(targetPath);
      const wantsInline = req.query.inline === '1' || req.query.inline === 'true';
      const inlineMime = INLINE_SAFE_MIME_BY_EXT[path.extname(filename).toLowerCase()];
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.attachment(filename);
      if (wantsInline && inlineMime) {
        const disposition = String(res.getHeader('Content-Disposition'));
        res.setHeader('Content-Disposition', disposition.replace(/^attachment/, 'inline'));
        res.type(inlineMime);
      } else {
        res.type('application/octet-stream');
      }

      await pipeline(file.createReadStream(), res);
    } finally {
      await file.close();
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('Artifact file'));
      return;
    }
    next(err);
  }
});
