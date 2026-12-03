import fs from 'node:fs/promises';
import path from 'node:path';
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

export const binaryRouter = Router();

function detectBinaryKind(head: Buffer, filename: string): 'elf' | 'pe' | 'pyc' | 'other' {
  if (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) {
    return 'elf';
  }
  if (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) {
    return 'pe';
  }
  if (
    (head.length >= 4 && head[2] === 0x0d && head[3] === 0x0a && ((head[0] ?? 0) | ((head[1] ?? 0) << 8)) >= 3100) ||
    filename.toLowerCase().endsWith('.pyc')
  ) {
    return 'pyc';
  }
  return 'other';
}

binaryRouter.post('/:jobId/inspect', async (req, res, next) => {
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

    const handle = await fs.open(targetPath, 'r');
    let sample = Buffer.alloc(0);
    try {
      const buf = Buffer.allocUnsafe(65_536);
      const { bytesRead } = await handle.read(buf, 0, 65_536, 0);
      sample = buf.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }

    const kind = detectBinaryKind(sample, path.basename(targetPath));
    const upxDetected =
      sample.includes(Buffer.from('UPX!')) ||
      sample.includes(Buffer.from('UPX0')) ||
      sample.includes(Buffer.from('UPX1'));

    if (kind === 'pyc') {
      const hasPython3 = await isToolInstalled('python3');
      if (!hasPython3) {
        res.json({
          data: {
            relativePath: normalizedRelative,
            kind,
            upxDetected: false,
            tools: { readelf: false, nm: false, objdump: false, upx: false, python3: false },
            headers: '',
            sections: '',
            symbols: '',
            imports: '',
            upxInfo: '',
            pyc: { ok: false, error: 'python3 is not installed on this host.' },
          },
        });
        return;
      }

      const pycRes = await safeExecFile('python3', [config.pycScriptPath], {
        stdin: JSON.stringify({ filePath: targetPath }),
        timeoutMs: config.binaryTimeoutMs,
        maxBufferBytes: 2 * 1024 * 1024,
      });

      let pycData: Record<string, unknown>;
      try {
        pycData = JSON.parse(pycRes.stdout) as Record<string, unknown>;
      } catch {
        pycData = { ok: false, error: pycRes.stderr.trim() || 'pyc disassembler failed' };
      }

      res.json({
        data: {
          relativePath: normalizedRelative,
          kind,
          upxDetected: false,
          tools: { readelf: false, nm: false, objdump: false, upx: false, python3: true },
          headers: '',
          sections: '',
          symbols: '',
          imports: '',
          upxInfo: '',
          pyc: pycData,
        },
      });
      return;
    }

    const [
      readelfHdrRes,
      readelfSecRes,
      readelfSymRes,
      nmRes,
      objdumpSecRes,
      objdumpPrivRes,
      upxListRes,
    ] = await Promise.all([
      kind === 'elf'
        ? safeExecFile('readelf', ['-h', '--', targetPath], { timeoutMs: config.binaryTimeoutMs })
        : Promise.resolve(null),
      kind === 'elf'
        ? safeExecFile('readelf', ['-S', '-W', '--', targetPath], {
            timeoutMs: config.binaryTimeoutMs,
          })
        : Promise.resolve(null),
      kind === 'elf'
        ? safeExecFile('readelf', ['--dyn-syms', '-W', '--', targetPath], {
            timeoutMs: config.binaryTimeoutMs,
          })
        : Promise.resolve(null),
      safeExecFile('nm', ['-D', '--demangle', '--', targetPath], {
        timeoutMs: config.binaryTimeoutMs,
      }),
      safeExecFile('objdump', ['-f', '-h', '--', targetPath], {
        timeoutMs: config.binaryTimeoutMs,
      }),
      safeExecFile('objdump', ['-p', '--', targetPath], {
        timeoutMs: config.binaryTimeoutMs,
      }),
      upxDetected
        ? safeExecFile('upx', ['-l', '--', targetPath], { timeoutMs: config.binaryTimeoutMs })
        : Promise.resolve(null),
    ]);

    let finalNmRes = nmRes;
    if (nmRes.status === 'nonzero') {
      const staticNm = await safeExecFile('nm', ['--defined-only', '--', targetPath], {
        timeoutMs: config.binaryTimeoutMs,
      });
      if (staticNm.status === 'ok') finalNmRes = staticNm;
    }

    const upxInstalled = await isToolInstalled('upx');

    res.json({
      data: {
        relativePath: normalizedRelative,
        kind,
        upxDetected,
        tools: {
          readelf: await isToolInstalled('readelf'),
          nm: await isToolInstalled('nm'),
          objdump: await isToolInstalled('objdump'),
          upx: upxInstalled,
          python3: await isToolInstalled('python3'),
        },
        headers:
          (readelfHdrRes && readelfHdrRes.status !== 'not_installed' ? readelfHdrRes.stdout : '') ||
          (objdumpSecRes.status !== 'not_installed' ? objdumpSecRes.stdout : ''),
        sections:
          (readelfSecRes && readelfSecRes.status !== 'not_installed' ? readelfSecRes.stdout : '') ||
          (objdumpSecRes.status !== 'not_installed' ? objdumpSecRes.stdout : ''),
        symbols:
          (readelfSymRes && readelfSymRes.status !== 'not_installed' && readelfSymRes.stdout.trim()
            ? readelfSymRes.stdout
            : '') ||
          (finalNmRes.status !== 'not_installed' ? finalNmRes.stdout || finalNmRes.stderr : ''),
        imports:
          objdumpPrivRes.status !== 'not_installed'
            ? objdumpPrivRes.stdout || objdumpPrivRes.stderr
            : '',
        upxInfo:
          upxListRes && upxListRes.status !== 'not_installed'
            ? upxListRes.stdout || upxListRes.stderr
            : '',
        pyc: null,
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('Binary file'));
      return;
    }
    next(err);
  }
});

binaryRouter.post('/:jobId/upx-unpack', async (req, res, next) => {
  try {
    const jobId = assertValidJobId(req.params.jobId);
    const job = getJob(jobId);
    if (!job) throw new NotFoundError('Triage job', jobId);

    const body = req.body as { relativePath?: unknown } | undefined;
    const relativePath =
      typeof body?.relativePath === 'string' && body.relativePath.trim()
        ? body.relativePath.trim()
        : job.inputRelativePath;

    const { jobRoot, targetPath } = await resolveVerifiedInputOrExtracted(jobId, relativePath);

    if (!(await isToolInstalled('upx'))) {
      res.json({
        data: {
          installed: false,
          job: null,
          error: 'upx is not installed on this host.',
        },
      });
      return;
    }

    const staging = await fs.mkdtemp(path.join(jobRoot, '.upx-'));
    try {
      const stagedInput = path.join(staging, 'packed.bin');
      const unpackedOut = path.join(staging, 'unpacked.bin');
      await fs.copyFile(targetPath, stagedInput);

      const upxRes = await safeExecFile(
        'upx',
        ['-d', '-o', unpackedOut, '--', stagedInput],
        { timeoutMs: config.execTimeoutMs },
      );

      if (upxRes.status !== 'ok') {
        throw new BadRequestError(
          [upxRes.stdout, upxRes.stderr].filter(Boolean).join('\n').trim() ||
            `upx unpack failed (exit ${upxRes.exitCode ?? 'err'})`,
        );
      }

      const st = await fs.lstat(unpackedOut).catch(() => null);
      if (!st?.isFile() || st.isSymbolicLink()) {
        throw new BadRequestError('upx did not produce a regular unpacked output file');
      }
      if (st.size > config.maxUploadBytes) {
        throw new BadRequestError('Unpacked binary exceeds maximum upload size');
      }

      const buf = await fs.readFile(unpackedOut);
      const base = path.basename(targetPath);
      const ext = path.extname(base);
      const stem = path.basename(base, ext) || 'binary';
      const outName = sanitizeFilename(`${stem}_unpacked${ext}`);

      const newJob = await createTriageJobFromBuffer(buf, outName);
      res
        .status(201)
        .setHeader('Location', `/api/triage/${encodeURIComponent(newJob.jobId)}`)
        .json({
          data: {
            installed: true,
            job: newJob,
            log: [upxRes.stdout, upxRes.stderr].filter(Boolean).join('\n').trim(),
          },
        });
    } finally {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('Binary file'));
      return;
    }
    next(err);
  }
});
