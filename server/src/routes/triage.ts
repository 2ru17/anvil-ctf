import crypto from 'node:crypto';
import fs, { type FileHandle } from 'node:fs/promises';
import { constants, type Stats } from 'node:fs';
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
import type { HandoffNotes, HandoffStatus } from '../triage/types.js';
import { buildJobWordlist, getMiniWordlist } from '../triage/wordlistService.js';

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

async function openVerifiedJobFile(
  jobId: string,
  relativePath: string,
): Promise<{
  file: FileHandle;
  stat: Stats;
  targetPath: string;
  normalizedRelative: string;
}> {
  const { targetPath, normalizedRelative } = await resolveContainedJobPath(jobId, relativePath, {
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
      throw new ForbiddenError('Artifact path changed before read');
    }
    if (!stat.isFile()) {
      throw new NotFoundError('Artifact file', normalizedRelative);
    }
    return { file, stat, targetPath, normalizedRelative };
  } catch (err) {
    await file.close().catch(() => undefined);
    throw err;
  }
}

async function readAllFromHandle(file: FileHandle, sizeBytes: number): Promise<Buffer> {
  const out = Buffer.allocUnsafe(sizeBytes);
  let totalRead = 0;
  while (totalRead < sizeBytes) {
    const { bytesRead } = await file.read(out, totalRead, sizeBytes - totalRead, totalRead);
    if (bytesRead === 0) break;
    totalRead += bytesRead;
  }
  return totalRead === sizeBytes ? out : out.subarray(0, totalRead);
}

export const triageRouter = Router();

triageRouter.get('/jobs', (_req, res) => {
  res.json({ data: listJobSummaries() });
});

triageRouter.get('/wordlist/mini', async (_req, res, next) => {
  try {
    const candidates = await getMiniWordlist();
    res.json({
      data: {
        jobId: null,
        jobSeedCount: 0,
        permutationCount: 0,
        miniCount: candidates.length,
        totalCount: candidates.length,
        preview: candidates.slice(0, 60),
        candidates,
      },
    });
  } catch (err) {
    next(err);
  }
});

triageRouter.post('/:jobId/wordlist', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const job = getJob(jobId);
    if (!job) {
      throw new NotFoundError('Triage job', jobId);
    }

    const body = req.body as
      | { includeMini?: unknown; includePermutations?: unknown; maxCandidates?: unknown }
      | undefined;

    const includeMini = body?.includeMini !== false;
    const includePermutations = body?.includePermutations !== false;
    const maxCandidates =
      typeof body?.maxCandidates === 'number' && Number.isFinite(body.maxCandidates)
        ? body.maxCandidates
        : undefined;

    const result = await buildJobWordlist(job, {
      includeMini,
      includePermutations,
      maxCandidates,
    });
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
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

triageRouter.get('/:jobId/bytes', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const job = getJob(jobId);
    if (!job) {
      throw new NotFoundError('Triage job', jobId);
    }

    const relativePath =
      typeof req.query.relativePath === 'string' && req.query.relativePath.trim()
        ? req.query.relativePath.trim()
        : job.inputRelativePath;

    let offset = 0;
    if (req.query.offset !== undefined) {
      const rawOffset = String(req.query.offset).trim();
      if (!/^\d+$/.test(rawOffset)) {
        throw new BadRequestError('Query parameter "offset" must be a non-negative integer');
      }
      const parsed = Number(rawOffset);
      if (!Number.isSafeInteger(parsed) || parsed < 0) {
        throw new BadRequestError('Query parameter "offset" is out of range');
      }
      offset = parsed;
    }

    let length = 4096;
    if (req.query.length !== undefined) {
      const rawLength = String(req.query.length).trim();
      if (!/^\d+$/.test(rawLength)) {
        throw new BadRequestError('Query parameter "length" must be a positive integer');
      }
      const parsed = Number(rawLength);
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        throw new BadRequestError('Query parameter "length" must be >= 1');
      }
      length = Math.min(65_536, parsed);
    }

    const { file, stat, normalizedRelative } = await openVerifiedJobFile(jobId, relativePath);
    try {
      const toRead = offset < stat.size ? Math.min(length, stat.size - offset) : 0;
      const buf = toRead > 0 ? Buffer.allocUnsafe(toRead) : Buffer.alloc(0);
      let bytesRead = 0;
      while (bytesRead < toRead) {
        const readRes = await file.read(buf, bytesRead, toRead - bytesRead, offset + bytesRead);
        if (readRes.bytesRead === 0) break;
        bytesRead += readRes.bytesRead;
      }

      res.json({
        data: {
          jobId,
          relativePath: normalizedRelative,
          fileSize: stat.size,
          offset,
          length: bytesRead,
          hex: buf.subarray(0, bytesRead).toString('hex'),
        },
      });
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

triageRouter.post('/:jobId/patch-slice', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const parentJob = getJob(jobId);
    if (!parentJob) {
      throw new NotFoundError('Triage job', jobId);
    }

    const body = req.body as
      | {
          relativePath?: unknown;
          filename?: unknown;
          patches?: unknown;
          startOffset?: unknown;
          endOffset?: unknown;
        }
      | undefined;

    const relativePath =
      typeof body?.relativePath === 'string' && body.relativePath.trim()
        ? body.relativePath.trim()
        : parentJob.inputRelativePath;

    const { file, stat, targetPath } = await openVerifiedJobFile(jobId, relativePath);
    let fileBuf: Buffer;
    try {
      if (stat.size > config.maxUploadBytes) {
        throw new PayloadTooLargeError('Artifact exceeds maximum allowed size limit');
      }

      const rawPatches = body?.patches;
      const parsedPatches: { offset: number; bytes: Buffer }[] = [];
      if (rawPatches !== undefined) {
        if (!Array.isArray(rawPatches)) {
          throw new BadRequestError('Field "patches" must be an array');
        }
        if (rawPatches.length > 1024) {
          throw new BadRequestError('Too many patches in one request (max 1024)');
        }
        for (let i = 0; i < rawPatches.length; i += 1) {
          const item = rawPatches[i] as { offset?: unknown; hex?: unknown } | null;
          if (!item || typeof item !== 'object') {
            throw new BadRequestError(`Patch #${i} must be an object`);
          }
          if (
            typeof item.offset !== 'number' ||
            !Number.isSafeInteger(item.offset) ||
            item.offset < 0
          ) {
            throw new BadRequestError(`Patch #${i} offset must be a non-negative integer`);
          }
          if (typeof item.hex !== 'string') {
            throw new BadRequestError(`Patch #${i} hex must be a string`);
          }
          const cleanHex = item.hex.replace(/\s+/g, '');
          if (!cleanHex || cleanHex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(cleanHex)) {
            throw new BadRequestError(`Patch #${i} hex must be non-empty even-length hex`);
          }
          const patchBytes = Buffer.from(cleanHex, 'hex');
          if (patchBytes.length > 65_536) {
            throw new BadRequestError(`Patch #${i} exceeds 64 KB limit`);
          }
          if (item.offset + patchBytes.length > stat.size) {
            throw new BadRequestError(
              `Patch #${i} extends past end of file (${item.offset + patchBytes.length} > ${stat.size})`,
            );
          }
          parsedPatches.push({ offset: item.offset, bytes: patchBytes });
        }
      }

      const startOffset = body?.startOffset !== undefined ? body.startOffset : 0;
      const endOffset = body?.endOffset !== undefined ? body.endOffset : stat.size;
      if (
        typeof startOffset !== 'number' ||
        !Number.isSafeInteger(startOffset) ||
        startOffset < 0
      ) {
        throw new BadRequestError('Field "startOffset" must be a non-negative integer');
      }
      if (
        typeof endOffset !== 'number' ||
        !Number.isSafeInteger(endOffset) ||
        endOffset > stat.size
      ) {
        throw new BadRequestError('Field "endOffset" must be <= file size');
      }
      if (startOffset >= endOffset) {
        throw new BadRequestError('Slice range must contain at least 1 byte (startOffset < endOffset)');
      }
      if (parsedPatches.length === 0 && startOffset === 0 && endOffset === stat.size) {
        throw new BadRequestError('Specify at least one byte patch or a narrower slice range');
      }

      fileBuf = await readAllFromHandle(file, stat.size);

      for (const patch of parsedPatches) {
        patch.bytes.copy(fileBuf, patch.offset);
      }

      const outputBuf = fileBuf.subarray(startOffset, endOffset);
      const baseName = path.basename(targetPath);
      const ext = path.extname(baseName);
      const stem = path.basename(baseName, ext) || 'artifact';
      const isSliced = startOffset > 0 || endOffset < stat.size;
      const defaultName = isSliced
        ? `${stem}_${parsedPatches.length > 0 ? 'patched_' : ''}slice_${startOffset.toString(16)}-${endOffset.toString(16)}${ext}`
        : `${stem}_patched${ext}`;

      const sanitizedName = sanitizeFilename(
        typeof body?.filename === 'string' && body.filename.trim()
          ? body.filename.trim()
          : defaultName,
      );

      const newJobId = crypto.randomBytes(8).toString('hex');
      const triageRoot = await ensureTriageRoot();
      const newJobDir = path.join(triageRoot, newJobId);
      const inputDir = path.join(newJobDir, 'input');
      await fs.mkdir(newJobDir, { mode: 0o700 });
      await fs.mkdir(inputDir, { mode: 0o700 });

      try {
        const destPath = path.join(inputDir, sanitizedName);
        await fs.writeFile(destPath, outputBuf, { mode: 0o600 });

        const newJob = await runInitialTriage({
          jobId: newJobId,
          workspacePath: newJobDir,
          inputFilePath: destPath,
          inputRelativePath: `input/${sanitizedName}`,
          originalName: sanitizedName,
          sanitizedName,
        });

        await saveJob(newJob);

        res
          .status(201)
          .setHeader('Location', `/api/triage/${encodeURIComponent(newJob.jobId)}`)
          .json({ data: newJob });
      } catch (innerErr) {
        await fs.rm(newJobDir, { recursive: true, force: true }).catch(() => undefined);
        throw innerErr;
      }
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

const VALID_HANDOFF_STATUSES = new Set<HandoffStatus>([
  'unsolved',
  'in_progress',
  'stuck',
  'solved',
]);

function normalizeNotesList(raw: unknown, field: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new BadRequestError(`Field "${field}" must be an array of strings`);
  }
  if (raw.length > 200) {
    throw new BadRequestError(`Field "${field}" exceeds maximum of 200 items`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item !== 'string') {
      throw new BadRequestError(`Field "${field}[${i}]" must be a string`);
    }
    const trimmed = item.trim();
    if (!trimmed || trimmed.includes('\0')) continue;
    const bounded = trimmed.slice(0, 512);
    if (!seen.has(bounded)) {
      seen.add(bounded);
      out.push(bounded);
    }
  }
  return out;
}

triageRouter.get('/:jobId/notes', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const job = getJob(jobId);
    if (!job) {
      throw new NotFoundError('Triage job', jobId);
    }

    const { targetPath } = await resolveContainedJobPath(jobId, 'notes.json');
    let file: FileHandle;
    try {
      file = await fs.open(
        targetPath,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        res.json({ data: null });
        return;
      }
      if ((err as NodeJS.ErrnoException)?.code === 'ELOOP') {
        throw new ForbiddenError('Invalid handoff notes file');
      }
      throw err;
    }

    let raw = '';
    try {
      const openedPath = await fs.realpath(`/proc/self/fd/${file.fd}`);
      const stat = await file.stat();
      if (openedPath !== targetPath || !stat.isFile() || stat.nlink !== 1) {
        throw new ForbiddenError('Invalid handoff notes file');
      }
      if (stat.size > 256 * 1024) {
        throw new ForbiddenError('Handoff notes file exceeds maximum size');
      }
      const buf = await readAllFromHandle(file, stat.size);
      raw = buf.toString('utf8');
    } finally {
      await file.close();
    }

    try {
      const parsed = JSON.parse(raw) as HandoffNotes;
      res.json({ data: parsed });
    } catch {
      res.json({ data: null });
    }
  } catch (err) {
    next(err);
  }
});

triageRouter.put('/:jobId/notes', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const job = getJob(jobId);
    if (!job) {
      throw new NotFoundError('Triage job', jobId);
    }

    const body = req.body as
      | {
          status?: unknown;
          foundFlags?: unknown;
          testedPasswords?: unknown;
          deadEnds?: unknown;
          freeformNotes?: unknown;
        }
      | undefined;

    if (!body || typeof body !== 'object') {
      throw new BadRequestError('JSON request body is required');
    }

    const statusRaw = typeof body.status === 'string' ? body.status.trim() : 'unsolved';
    if (!VALID_HANDOFF_STATUSES.has(statusRaw as HandoffStatus)) {
      throw new BadRequestError(
        'Field "status" must be unsolved, in_progress, stuck, or solved',
      );
    }

    const foundFlags = normalizeNotesList(body.foundFlags, 'foundFlags');
    const testedPasswords = normalizeNotesList(body.testedPasswords, 'testedPasswords');
    const deadEnds = normalizeNotesList(body.deadEnds, 'deadEnds');

    let freeformNotes = '';
    if (body.freeformNotes !== undefined && body.freeformNotes !== null) {
      if (typeof body.freeformNotes !== 'string') {
        throw new BadRequestError('Field "freeformNotes" must be a string');
      }
      if (body.freeformNotes.length > 65_536) {
        throw new BadRequestError('Field "freeformNotes" exceeds 64 KB limit');
      }
      freeformNotes = body.freeformNotes.replace(/\0/g, '');
    }

    const notes: HandoffNotes = {
      version: 1,
      jobId,
      filename: job.identity.sanitizedName,
      status: statusRaw as HandoffStatus,
      foundFlags,
      testedPasswords,
      deadEnds,
      freeformNotes,
      updatedAt: new Date().toISOString(),
    };

    const { jobRoot, targetPath } = await resolveContainedJobPath(jobId, 'notes.json');
    const tempPath = path.join(jobRoot, `.notes-${crypto.randomUUID()}`);
    await fs.writeFile(tempPath, JSON.stringify(notes, null, 2), {
      flag: 'wx',
      mode: 0o600,
    });
    try {
      await fs.rename(tempPath, targetPath);
    } catch (renameErr) {
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
      throw renameErr;
    }

    res.json({ data: notes });
  } catch (err) {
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

    const { file, stat, targetPath } = await openVerifiedJobFile(jobId, wildcardPath);
    try {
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
