import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { Router } from 'express';
import { config } from '../config.js';
import { BadRequestError, NotFoundError } from '../errors.js';
import { safeExecFile } from '../exec/safeExec.js';
import { isToolInstalled } from '../exec/toolRegistry.js';
import {
  assertValidJobId,
  resolveVerifiedInputOrExtracted,
  sanitizeFilename,
} from '../security/pathContainment.js';
import { createTriageJobFromBuffer } from '../triage/jobCreator.js';
import { getJob } from '../triage/jobStore.js';

export const documentRouter = Router();

const SUSPICIOUS_PDF_KEYS = [
  '/JavaScript',
  '/JS',
  '/OpenAction',
  '/AA',
  '/Launch',
  '/EmbeddedFile',
  '/URI',
  '/Annot',
  '/ObjStm',
  '/Encrypt',
];

function extractPrintablePreview(buf: Buffer, maxLen = 1200): string {
  let out = '';
  for (let i = 0; i < buf.length && out.length < maxLen; i += 1) {
    const b = buf[i] ?? 0;
    if ((b >= 0x20 && b <= 0x7e) || b === 0x0a || b === 0x0d || b === 0x09) {
      out += String.fromCharCode(b);
    } else if (out.length > 0 && out[out.length - 1] !== '.') {
      out += '.';
    }
  }
  return out.trim();
}

async function inspectPdfStreamsNode(filePath: string): Promise<{
  suspiciousKeys: { key: string; count: number }[];
  objectCount: number;
  flateStreams: {
    index: number;
    objectHeader: string;
    compressedBytes: number;
    decompressedBytes: number;
    preview: string;
  }[];
  trailingAfterEofBytes: number;
  trailingPreview: string;
}> {
  const stat = await fs.stat(filePath);
  const maxRead = Math.min(stat.size, 8 * 1024 * 1024);
  const handle = await fs.open(filePath, 'r');
  let buf: Buffer;
  try {
    buf = Buffer.allocUnsafe(maxRead);
    let total = 0;
    while (total < maxRead) {
      const { bytesRead } = await handle.read(buf, total, maxRead - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    buf = buf.subarray(0, total);
  } finally {
    await handle.close();
  }

  const latin = buf.toString('latin1');
  const suspiciousKeys: { key: string; count: number }[] = [];
  for (const key of SUSPICIOUS_PDF_KEYS) {
    const escaped = key.replace('/', '\\/');
    const matches = latin.match(new RegExp(`${escaped}(?![A-Za-z0-9])`, 'g'));
    if (matches && matches.length > 0) {
      suspiciousKeys.push({ key, count: matches.length });
    }
  }

  const objMatches = latin.match(/\b\d+\s+\d+\s+obj\b/g);
  const objectCount = objMatches ? objMatches.length : 0;

  const flateStreams: {
    index: number;
    objectHeader: string;
    compressedBytes: number;
    decompressedBytes: number;
    preview: string;
  }[] = [];

  let totalDecompressed = 0;
  const streamToken = Buffer.from('stream', 'ascii');
  const endStreamToken = Buffer.from('endstream', 'ascii');
  let searchPos = 0;
  let idx = 0;

  while (flateStreams.length < 40 && totalDecompressed < 2 * 1024 * 1024) {
    const sPos = buf.indexOf(streamToken, searchPos);
    if (sPos < 0) break;

    const prevChar = sPos > 0 ? buf[sPos - 1] : 0x20;
    const afterPos = sPos + streamToken.length;
    const nextByte = buf[afterPos];
    if (
      !(prevChar === 0x3e || prevChar === 0x20 || prevChar === 0x0a || prevChar === 0x0d) ||
      (nextByte !== 0x0a && nextByte !== 0x0d)
    ) {
      searchPos = afterPos;
      continue;
    }

    let dataStart = afterPos;
    if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) dataStart += 2;
    else dataStart += 1;

    const ePos = buf.indexOf(endStreamToken, dataStart);
    if (ePos < 0) break;

    let dataEnd = ePos;
    if (dataEnd > dataStart && buf[dataEnd - 1] === 0x0a) dataEnd -= 1;
    if (dataEnd > dataStart && buf[dataEnd - 1] === 0x0d) dataEnd -= 1;

    const dictWindow = buf.subarray(Math.max(0, sPos - 512), sPos).toString('latin1');
    const isFlate = /\/FlateDecode\b/.test(dictWindow);
    const objHdrMatch = dictWindow.match(/(\d+\s+\d+\s+obj)[\s\S]*$/);
    const objectHeader = objHdrMatch?.[1] ?? `stream@${sPos}`;

    if (isFlate && dataEnd > dataStart && dataEnd - dataStart <= 1024 * 1024) {
      try {
        const inflated = zlib.inflateSync(buf.subarray(dataStart, dataEnd), {
          maxOutputLength: 256 * 1024,
        });
        totalDecompressed += inflated.length;
        flateStreams.push({
          index: idx,
          objectHeader,
          compressedBytes: dataEnd - dataStart,
          decompressedBytes: inflated.length,
          preview: extractPrintablePreview(inflated, 1600),
        });
      } catch {
        // Skip invalid or encrypted stream
      }
    }

    idx += 1;
    searchPos = ePos + endStreamToken.length;
  }

  let trailingAfterEofBytes = 0;
  let trailingPreview = '';
  const lastEof = latin.lastIndexOf('%%EOF');
  if (lastEof >= 0) {
    let tailStart = lastEof + 5;
    while (tailStart < buf.length && (buf[tailStart] === 0x0d || buf[tailStart] === 0x0a)) {
      tailStart += 1;
    }
    if (tailStart < buf.length) {
      trailingAfterEofBytes = buf.length - tailStart;
      trailingPreview = extractPrintablePreview(buf.subarray(tailStart, tailStart + 512), 512);
    }
  }

  return {
    suspiciousKeys,
    objectCount,
    flateStreams,
    trailingAfterEofBytes,
    trailingPreview,
  };
}

function parsePdfAttachments(output: string): { index: number; name: string }[] {
  const attachments: { index: number; name: string }[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const m = rawLine.match(/^\s*(\d+):\s+(.+?)\s*$/);
    if (!m) continue;
    const index = Number.parseInt(m[1] ?? '0', 10);
    const name = (m[2] ?? '').trim();
    if (index >= 1 && name) {
      attachments.push({ index, name });
    }
  }
  return attachments;
}

documentRouter.post('/:jobId/office', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const job = getJob(jobId);
    if (!job) throw new NotFoundError('Triage job', jobId);

    const body = req.body as { relativePath?: unknown } | undefined;
    const relativePath =
      typeof body?.relativePath === 'string' && body.relativePath.trim()
        ? body.relativePath.trim()
        : job.inputRelativePath;

    const { targetPath, normalizedRelative } = await resolveVerifiedInputOrExtracted(
      jobId,
      relativePath,
    );

    if (!(await isToolInstalled('python3'))) {
      res.json({
        data: {
          installed: false,
          relativePath: normalizedRelative,
          error: 'python3 is not installed on this host.',
        },
      });
      return;
    }

    const execRes = await safeExecFile('python3', [config.officeScriptPath], {
      stdin: JSON.stringify({ action: 'inspect', filePath: targetPath }),
      timeoutMs: config.docTimeoutMs,
      maxBufferBytes: 4 * 1024 * 1024,
    });

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(execRes.stdout) as Record<string, unknown>;
    } catch {
      throw new BadRequestError(execRes.stderr.trim() || 'Office inspector returned invalid output');
    }

    if (!parsed.ok) {
      throw new BadRequestError(String(parsed.error || 'Office inspection failed'));
    }

    res.json({
      data: {
        installed: true,
        relativePath: normalizedRelative,
        ...parsed,
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('Office document'));
      return;
    }
    next(err);
  }
});

documentRouter.post('/:jobId/office-entry', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const job = getJob(jobId);
    if (!job) throw new NotFoundError('Triage job', jobId);

    const body = req.body as
      | { relativePath?: unknown; entryPath?: unknown; mode?: unknown }
      | undefined;

    const entryPath = typeof body?.entryPath === 'string' ? body.entryPath.trim() : '';
    if (!entryPath || entryPath.length > 512 || /[\0\r\n]/.test(entryPath)) {
      throw new BadRequestError('Field "entryPath" is required');
    }
    const mode = body?.mode === 'extract' ? 'extract' : 'view';

    const relativePath =
      typeof body?.relativePath === 'string' && body.relativePath.trim()
        ? body.relativePath.trim()
        : job.inputRelativePath;

    const { targetPath } = await resolveVerifiedInputOrExtracted(jobId, relativePath);

    if (!(await isToolInstalled('python3'))) {
      res.json({
        data: {
          installed: false,
          error: 'python3 is not installed on this host.',
        },
      });
      return;
    }

    const execRes = await safeExecFile('python3', [config.officeScriptPath], {
      stdin: JSON.stringify({
        action: mode === 'extract' ? 'extract-entry' : 'read-entry',
        filePath: targetPath,
        entryPath,
      }),
      timeoutMs: config.docTimeoutMs,
      maxBufferBytes: 24 * 1024 * 1024,
      maxStoredChars: 24 * 1024 * 1024,
    });

    let parsed: {
      ok?: boolean;
      error?: string;
      content?: string;
      truncated?: boolean;
      sizeBytes?: number;
      filename?: string;
      base64?: string;
    };
    try {
      parsed = JSON.parse(execRes.stdout) as typeof parsed;
    } catch {
      throw new BadRequestError(execRes.stderr.trim() || 'Office entry action failed');
    }

    if (!parsed.ok) {
      throw new BadRequestError(parsed.error || 'Office entry action failed');
    }

    if (mode === 'extract') {
      const buf = Buffer.from(parsed.base64 ?? '', 'base64');
      const newJob = await createTriageJobFromBuffer(buf, parsed.filename ?? 'embedded.bin');
      res
        .status(201)
        .setHeader('Location', `/api/triage/${encodeURIComponent(newJob.jobId)}`)
        .json({ data: { installed: true, job: newJob } });
      return;
    }

    res.json({
      data: {
        installed: true,
        entryPath,
        sizeBytes: parsed.sizeBytes ?? 0,
        content: parsed.content ?? '',
        truncated: Boolean(parsed.truncated),
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('Office document'));
      return;
    }
    next(err);
  }
});

documentRouter.post('/:jobId/pdf', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const job = getJob(jobId);
    if (!job) throw new NotFoundError('Triage job', jobId);

    const body = req.body as { relativePath?: unknown } | undefined;
    const relativePath =
      typeof body?.relativePath === 'string' && body.relativePath.trim()
        ? body.relativePath.trim()
        : job.inputRelativePath;

    const { targetPath, normalizedRelative } = await resolveVerifiedInputOrExtracted(
      jobId,
      relativePath,
    );

    const [infoRes, textRes, qpdfRes, detachListRes, nodeStreams] = await Promise.all([
      safeExecFile('pdfinfo', ['--', targetPath], { timeoutMs: config.docTimeoutMs }),
      safeExecFile('pdftotext', ['--', targetPath, '-'], {
        timeoutMs: config.docTimeoutMs,
        maxBufferBytes: 2 * 1024 * 1024,
      }),
      safeExecFile('qpdf', ['--qdf', '--object-streams=disable', '--', targetPath, '-'], {
        timeoutMs: config.docTimeoutMs,
        maxBufferBytes: 2 * 1024 * 1024,
        maxStoredChars: 131_072,
      }),
      safeExecFile('pdfdetach', ['-list', '--', targetPath], { timeoutMs: config.docTimeoutMs }),
      inspectPdfStreamsNode(targetPath),
    ]);

    const attachments =
      detachListRes.status === 'ok' ? parsePdfAttachments(detachListRes.stdout) : [];

    res.json({
      data: {
        relativePath: normalizedRelative,
        tools: {
          pdfinfo: infoRes.status !== 'not_installed',
          pdftotext: textRes.status !== 'not_installed',
          qpdf: qpdfRes.status !== 'not_installed',
          pdfdetach: detachListRes.status !== 'not_installed',
        },
        metadata: infoRes.status === 'not_installed' ? '' : infoRes.stdout || infoRes.stderr,
        text: textRes.status === 'not_installed' ? '' : textRes.stdout || textRes.stderr,
        qpdfOutput: qpdfRes.status === 'not_installed' ? '' : qpdfRes.stdout || qpdfRes.stderr,
        qpdfTruncated: qpdfRes.truncated,
        attachments,
        streams: nodeStreams,
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('PDF document'));
      return;
    }
    next(err);
  }
});

documentRouter.post('/:jobId/pdf-detach', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const job = getJob(jobId);
    if (!job) throw new NotFoundError('Triage job', jobId);

    const body = req.body as
      | { relativePath?: unknown; index?: unknown; outputName?: unknown }
      | undefined;

    const index =
      typeof body?.index === 'number' && Number.isSafeInteger(body.index) ? body.index : 0;
    if (index < 1 || index > 200) {
      throw new BadRequestError('Field "index" must be an integer between 1 and 200');
    }

    const relativePath =
      typeof body?.relativePath === 'string' && body.relativePath.trim()
        ? body.relativePath.trim()
        : job.inputRelativePath;

    const { jobRoot, targetPath } = await resolveVerifiedInputOrExtracted(jobId, relativePath);

    if (!(await isToolInstalled('pdfdetach'))) {
      res.json({
        data: {
          installed: false,
          job: null,
          error: 'pdfdetach is not installed on this host.',
        },
      });
      return;
    }

    const staging = await fs.mkdtemp(path.join(jobRoot, '.pdfdetach-'));
    try {
      const stagedOut = path.join(staging, `attachment-${crypto.randomBytes(3).toString('hex')}.bin`);
      const execRes = await safeExecFile(
        'pdfdetach',
        ['-save', String(index), '-o', stagedOut, '--', targetPath],
        { timeoutMs: config.docTimeoutMs },
      );

      if (execRes.status !== 'ok') {
        throw new BadRequestError(
          execRes.stderr || `pdfdetach failed (exit ${execRes.exitCode ?? 'err'})`,
        );
      }

      const st = await fs.lstat(stagedOut).catch(() => null);
      if (!st?.isFile() || st.isSymbolicLink()) {
        throw new BadRequestError('pdfdetach did not produce a regular output file');
      }
      if (st.size > config.maxUploadBytes) {
        throw new BadRequestError('Detached PDF attachment exceeds maximum upload size');
      }

      const buf = await fs.readFile(stagedOut);
      const outputName =
        typeof body?.outputName === 'string' && body.outputName.trim()
          ? sanitizeFilename(body.outputName.trim())
          : `pdf_attachment_${index}.bin`;

      const newJob = await createTriageJobFromBuffer(buf, outputName);
      res
        .status(201)
        .setHeader('Location', `/api/triage/${encodeURIComponent(newJob.jobId)}`)
        .json({
          data: {
            installed: true,
            job: newJob,
          },
        });
    } finally {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('PDF document'));
      return;
    }
    next(err);
  }
});
