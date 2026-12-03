import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { Router } from 'express';
import { config } from '../config.js';
import { BadRequestError, NotFoundError, PayloadTooLargeError } from '../errors.js';
import { safeExecFile, safeExecFileBuffer } from '../exec/safeExec.js';
import { isToolInstalled } from '../exec/toolRegistry.js';
import {
  assertValidJobId,
  resolveVerifiedInputOrExtracted,
  sanitizeFilename,
} from '../security/pathContainment.js';
import { createTriageJobFromBuffer } from '../triage/jobCreator.js';
import { getJob } from '../triage/jobStore.js';

export const diskRouter = Router();

const INODE_RE = /^[0-9]+(?:-[0-9]+(?:-[0-9]+)?)?$/;

export interface DiskPartitionEntry {
  slot: string;
  startSector: number;
  endSector: number;
  lengthSectors: number;
  description: string;
}

export interface DiskFsEntry {
  type: string;
  deleted: boolean;
  inode: string;
  path: string;
  offsetSector: number;
}

export interface DiskArchiveEntry {
  path: string;
  sizeBytes: number;
  packedBytes: number;
  attributes: string;
  encrypted: boolean;
}

function detectCompressedBlob(head: Buffer, fileName: string, mime: string, desc: string): 'gzip' | 'bzip2' | 'xz' | null {
  if (head.length >= 3 && head[0] === 0x1f && head[1] === 0x8b && head[2] === 0x08) return 'gzip';
  if (head.length >= 3 && head[0] === 0x42 && head[1] === 0x5a && head[2] === 0x68) return 'bzip2';
  if (
    head.length >= 6 &&
    head[0] === 0xfd &&
    head[1] === 0x37 &&
    head[2] === 0x7a &&
    head[3] === 0x58 &&
    head[4] === 0x5a &&
    head[5] === 0x00
  ) {
    return 'xz';
  }
  const low = `${fileName.toLowerCase()} ${mime.toLowerCase()} ${desc.toLowerCase()}`;
  if (low.includes('gzip')) return 'gzip';
  if (low.includes('bzip2')) return 'bzip2';
  if (low.includes('xz compressed')) return 'xz';
  return null;
}

function parseMmlsPartitions(output: string): DiskPartitionEntry[] {
  const partitions: DiskPartitionEntry[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const m = rawLine.match(/^\s*(\d+:\d+|\d+|---)\s+(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/);
    if (!m) continue;
    const startSector = Number.parseInt(m[3] ?? '0', 10);
    const endSector = Number.parseInt(m[4] ?? '0', 10);
    const lengthSectors = Number.parseInt(m[5] ?? '0', 10);
    const desc = (m[6] ?? '').trim();
    if (!Number.isFinite(startSector) || lengthSectors <= 0) continue;
    partitions.push({
      slot: m[1] ?? '',
      startSector,
      endSector,
      lengthSectors,
      description: desc,
    });
  }
  return partitions;
}

function parseFlsOutput(output: string, offsetSector: number): DiskFsEntry[] {
  const entries: DiskFsEntry[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    // Example: "r/r * 15:\tdeleted.txt" or "d/d 12:\tdir/sub"
    const m = line.match(/^([a-z?-]+\/[a-z?-]+)\s+(\*\s+)?([0-9-]+)(?:\([^)]*\))?:\s+(.+)$/i);
    if (!m) continue;
    entries.push({
      type: m[1] ?? 'r/r',
      deleted: Boolean(m[2]),
      inode: m[3] ?? '',
      path: (m[4] ?? '').trim(),
      offsetSector,
    });
    if (entries.length >= 1500) break;
  }
  return entries;
}

function parse7zSltEntries(output: string): DiskArchiveEntry[] {
  const entries: DiskArchiveEntry[] = [];
  const blocks = output.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    if (!block.includes('Path = ')) continue;
    let entryPath = '';
    let sizeBytes = 0;
    let packedBytes = 0;
    let attributes = '';
    let encrypted = false;
    let isFolder = false;

    for (const line of block.split(/\r?\n/)) {
      const eq = line.indexOf(' = ');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 3).trim();
      if (key === 'Path') entryPath = val;
      else if (key === 'Size') sizeBytes = Number.parseInt(val, 10) || 0;
      else if (key === 'Packed Size') packedBytes = Number.parseInt(val, 10) || 0;
      else if (key === 'Attributes') attributes = val;
      else if (key === 'Folder' && val === '+') isFolder = true;
      else if (key === 'Encrypted' && val === '+') encrypted = true;
    }

    if (entryPath && !isFolder) {
      entries.push({ path: entryPath, sizeBytes, packedBytes, attributes, encrypted });
      if (entries.length >= 1000) break;
    }
  }
  return entries;
}

diskRouter.post('/:jobId/inspect', async (req, res, next) => {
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

    const fd = await fs.open(targetPath, 'r');
    let head = Buffer.alloc(0);
    try {
      const buf = Buffer.allocUnsafe(512);
      const { bytesRead } = await fd.read(buf, 0, 512, 0);
      head = buf.subarray(0, bytesRead);
    } finally {
      await fd.close();
    }

    const [fileDescRes, fileMimeRes, has7z, hasFls, hasIcat, hasBzip2, hasXz, hasGzip] =
      await Promise.all([
        safeExecFile('file', ['--brief', '--', targetPath]),
        safeExecFile('file', ['--brief', '--mime-type', '--', targetPath]),
        isToolInstalled('7z'),
        isToolInstalled('fls'),
        isToolInstalled('icat'),
        isToolInstalled('bzip2'),
        isToolInstalled('xz'),
        isToolInstalled('gzip'),
      ]);

    const fileDescription = fileDescRes.stdout.trim() || 'Unknown binary blob';
    const mimeType = fileMimeRes.stdout.trim() || 'application/octet-stream';
    const compressedType = detectCompressedBlob(
      head,
      path.basename(targetPath),
      mimeType,
      fileDescription,
    );

    const logs: string[] = [];
    let archiveEntries: DiskArchiveEntry[] = [];
    let partitions: DiskPartitionEntry[] = [];
    let fsEntries: DiskFsEntry[] = [];

    if (has7z) {
      const sevenRes = await safeExecFile('7z', ['l', '-slt', '-y', '-p', '--', targetPath], {
        timeoutMs: config.diskTimeoutMs,
        maxBufferBytes: 4 * 1024 * 1024,
      });
      if (sevenRes.status === 'ok') {
        archiveEntries = parse7zSltEntries(sevenRes.stdout);
      }
      if (sevenRes.stdout.trim() || sevenRes.stderr.trim()) {
        logs.push(`[7z l] status=${sevenRes.status} entries=${archiveEntries.length}`);
      }
    }

    if (hasFls) {
      const mmlsRes = await safeExecFile('mmls', ['--', targetPath], {
        timeoutMs: config.diskTimeoutMs,
        maxBufferBytes: 1024 * 1024,
      });
      if (mmlsRes.status === 'ok') {
        partitions = parseMmlsPartitions(mmlsRes.stdout);
        logs.push(`[mmls] detected ${partitions.length} partition row(s)`);
      }

      const directFls = await safeExecFile('fls', ['-r', '-p', '--', targetPath], {
        timeoutMs: config.diskTimeoutMs,
        maxBufferBytes: 4 * 1024 * 1024,
      });
      if (directFls.status === 'ok') {
        fsEntries = parseFlsOutput(directFls.stdout, 0);
        logs.push(`[fls -r -p] listed ${fsEntries.length} entry(s) at offset 0`);
      } else if (partitions.length > 0) {
        const candidateParts = partitions
          .filter((p) => p.lengthSectors > 2 && !/unallocated|table|meta/i.test(p.description))
          .slice(0, 4);
        for (const part of candidateParts) {
          const partRes = await safeExecFile(
            'fls',
            ['-r', '-p', '-o', String(part.startSector), '--', targetPath],
            { timeoutMs: config.diskTimeoutMs, maxBufferBytes: 4 * 1024 * 1024 },
          );
          if (partRes.status === 'ok') {
            const parsed = parseFlsOutput(partRes.stdout, part.startSector);
            fsEntries.push(...parsed);
            logs.push(`[fls -o ${part.startSector}] listed ${parsed.length} entry(s)`);
          }
        }
      } else if (directFls.stderr.trim()) {
        logs.push(`[fls] ${directFls.stderr.trim()}`);
      }
    }

    res.json({
      data: {
        relativePath: normalizedRelative,
        fileDescription,
        mimeType,
        compressedType,
        tools: {
          '7z': has7z,
          fls: hasFls,
          icat: hasIcat,
          bzip2: hasBzip2,
          xz: hasXz,
          gzip: hasGzip,
        },
        partitions,
        fsEntries,
        archiveEntries,
        logs,
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('Target disk or backup file'));
      return;
    }
    next(err);
  }
});

diskRouter.post('/:jobId/extract', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const job = getJob(jobId);
    if (!job) throw new NotFoundError('Triage job', jobId);

    const body = req.body as
      | {
          relativePath?: unknown;
          mode?: unknown;
          inode?: unknown;
          offsetSector?: unknown;
          entryPath?: unknown;
          compression?: unknown;
          outputName?: unknown;
        }
      | undefined;

    const relativePath =
      typeof body?.relativePath === 'string' && body.relativePath.trim()
        ? body.relativePath.trim()
        : job.inputRelativePath;

    const { targetPath } = await resolveVerifiedInputOrExtracted(jobId, relativePath);

    const mode = typeof body?.mode === 'string' ? body.mode.trim() : '';
    if (!['fls-icat', '7z-entry', 'decompress'].includes(mode)) {
      throw new BadRequestError('Field "mode" must be fls-icat, 7z-entry, or decompress');
    }

    let extractedBuf: Buffer;
    let defaultName = 'extracted.bin';

    if (mode === 'fls-icat') {
      const inode = typeof body?.inode === 'string' ? body.inode.trim() : '';
      if (!INODE_RE.test(inode)) {
        throw new BadRequestError('Field "inode" must be a valid Sleuth Kit inode address');
      }
      const offsetSector =
        typeof body?.offsetSector === 'number' && Number.isSafeInteger(body.offsetSector) && body.offsetSector >= 0
          ? body.offsetSector
          : 0;

      if (!(await isToolInstalled('icat'))) {
        res.json({
          data: {
            installed: false,
            tool: 'icat',
            job: null,
            error: 'Sleuth Kit icat is not installed on this host.',
          },
        });
        return;
      }

      const args = offsetSector > 0 ? ['-o', String(offsetSector), '--', targetPath, inode] : ['--', targetPath, inode];
      const execRes = await safeExecFileBuffer('icat', args, { timeoutMs: config.diskTimeoutMs });
      if (execRes.status === 'not_installed') {
        res.json({ data: { installed: false, tool: 'icat', job: null, error: execRes.stderr } });
        return;
      }
      if (execRes.status !== 'ok') {
        throw new BadRequestError(execRes.stderr || `icat failed (exit ${execRes.exitCode ?? 'err'})`);
      }
      extractedBuf = execRes.stdout;
      defaultName = `inode_${inode}.bin`;
    } else if (mode === '7z-entry') {
      const entryPath = typeof body?.entryPath === 'string' ? body.entryPath.trim() : '';
      if (
        !entryPath ||
        entryPath.length > 512 ||
        /[\0\r\n]/.test(entryPath) ||
        entryPath.startsWith('-') ||
        entryPath.startsWith('/') ||
        entryPath.startsWith('@') ||
        entryPath.split(/[\\/]/).includes('..')
      ) {
        throw new BadRequestError('Invalid archive entryPath');
      }

      if (!(await isToolInstalled('7z'))) {
        res.json({
          data: {
            installed: false,
            tool: '7z',
            job: null,
            error: '7z is not installed on this host.',
          },
        });
        return;
      }

      const execRes = await safeExecFileBuffer(
        '7z',
        ['x', '-so', '-y', '-p', '--', targetPath, entryPath],
        { timeoutMs: config.diskTimeoutMs },
      );
      if (execRes.status !== 'ok') {
        throw new BadRequestError(execRes.stderr || `7z extraction failed (exit ${execRes.exitCode ?? 'err'})`);
      }
      extractedBuf = execRes.stdout;
      defaultName = path.basename(entryPath.replace(/\\/g, '/')) || 'entry.bin';
    } else {
      const compression = typeof body?.compression === 'string' ? body.compression.trim() : '';
      if (!['gzip', 'bzip2', 'xz'].includes(compression)) {
        throw new BadRequestError('Field "compression" must be gzip, bzip2, or xz');
      }

      const base = path.basename(targetPath);
      const stripped = base.replace(/\.(gz|bz2|xz|bkp|bkp2)$/i, '');
      defaultName = stripped && stripped !== base ? stripped : `${base}.decompressed`;

      if (await isToolInstalled(compression)) {
        const execRes = await safeExecFileBuffer(compression, ['-dc', '--', targetPath], {
          timeoutMs: config.diskTimeoutMs,
        });
        if (execRes.status !== 'ok') {
          throw new BadRequestError(
            execRes.stderr || `${compression} decompression failed (exit ${execRes.exitCode ?? 'err'})`,
          );
        }
        extractedBuf = execRes.stdout;
      } else if (compression === 'gzip') {
        const raw = await fs.readFile(targetPath);
        if (raw.length > config.maxUploadBytes) {
          throw new PayloadTooLargeError('Input exceeds upload size limit');
        }
        extractedBuf = zlib.gunzipSync(raw, {
          maxOutputLength: Math.min(config.maxUploadBytes, 32 * 1024 * 1024),
        });
      } else {
        res.json({
          data: {
            installed: false,
            tool: compression,
            job: null,
            error: `${compression} binary is not installed on this host.`,
          },
        });
        return;
      }
    }

    const outName =
      typeof body?.outputName === 'string' && body.outputName.trim()
        ? sanitizeFilename(body.outputName.trim())
        : sanitizeFilename(defaultName);

    const newJob = await createTriageJobFromBuffer(extractedBuf, outName);
    res
      .status(201)
      .setHeader('Location', `/api/triage/${encodeURIComponent(newJob.jobId)}`)
      .json({
        data: {
          installed: true,
          tool: mode,
          job: newJob,
        },
      });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('Target disk or backup file'));
      return;
    }
    next(err);
  }
});
