import fs from 'node:fs/promises';
import { Router } from 'express';
import { BadRequestError, ForbiddenError, NotFoundError } from '../errors.js';
import { extractArtifacts, extractionRoot } from '../exec/extract.js';
import { isToolInstalled } from '../exec/toolRegistry.js';
import {
  followPcapStream,
  inspectPcapPacket,
  queryPcap,
  searchPcapFields,
  type PcapExportProtocol,
  type PcapSearchMode,
  type PcapStreamFormat,
  type PcapStreamProto,
} from '../pcap/pcapService.js';
import { extractUsbHidFromPcap } from '../pcap/usbHidDecoder.js';
import { assertValidJobId, resolveContainedJobPath } from '../security/pathContainment.js';
import { collectExtractedArtifacts } from '../triage/carver.js';
import { getJob, saveJob } from '../triage/jobStore.js';
import type { TriageJob } from '../triage/types.js';

const SEARCH_MODES = new Set<PcapSearchMode>(['filter', 'ascii', 'hex', 'regex']);
const STREAM_PROTOS = new Set<PcapStreamProto>(['tcp', 'udp', 'http']);
const STREAM_FORMATS = new Set<PcapStreamFormat>(['ascii', 'hex']);
const EXPORT_PROTOCOLS = new Set<PcapExportProtocol>(['http', 'smb', 'tftp', 'imf', 'dicom']);

async function resolveJobPcapTarget(
  jobIdRaw: string,
  relativePathRaw: unknown,
): Promise<{ job: TriageJob; filePath: string; normalizedRelative: string }> {
  const jobId = assertValidJobId(jobIdRaw);
  const job = getJob(jobId);
  if (!job) {
    throw new NotFoundError('Triage job', jobId);
  }

  const relativePath =
    typeof relativePathRaw === 'string' && relativePathRaw.trim()
      ? relativePathRaw.trim()
      : job.inputRelativePath;

  const { targetPath, normalizedRelative } = await resolveContainedJobPath(jobId, relativePath, {
    requireExisting: true,
  });

  if (
    !normalizedRelative.startsWith('input/') &&
    !normalizedRelative.startsWith('extracted/')
  ) {
    throw new ForbiddenError('PCAP reads are restricted to input/ and extracted/ directories');
  }

  const stat = await fs.stat(targetPath);
  if (!stat.isFile()) {
    throw new NotFoundError('PCAP artifact', normalizedRelative);
  }

  return { job, filePath: targetPath, normalizedRelative };
}

export const pcapRouter = Router();

pcapRouter.get('/fields', async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const limitParsed =
      typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 40;
    const limit = Number.isFinite(limitParsed) ? limitParsed : 40;
    const result = await searchPcapFields(q, limit);
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
});

pcapRouter.post('/:jobId/query', async (req, res, next) => {
  try {
    const body = req.body as
      | {
          displayFilter?: unknown;
          searchMode?: unknown;
          searchValue?: unknown;
          limit?: unknown;
          offset?: unknown;
          relativePath?: unknown;
        }
      | undefined;

    const { filePath } = await resolveJobPcapTarget(req.params.jobId ?? '', body?.relativePath);

    const searchModeRaw = typeof body?.searchMode === 'string' ? body.searchMode : 'filter';
    if (!SEARCH_MODES.has(searchModeRaw as PcapSearchMode)) {
      throw new BadRequestError('Invalid searchMode; expected filter, ascii, hex, or regex');
    }

    const displayFilter = typeof body?.displayFilter === 'string' ? body.displayFilter : '';
    const searchValue = typeof body?.searchValue === 'string' ? body.searchValue : '';
    const limit = typeof body?.limit === 'number' && Number.isFinite(body.limit) ? body.limit : 500;
    const offset =
      typeof body?.offset === 'number' && Number.isFinite(body.offset) ? body.offset : 0;

    const result = await queryPcap(filePath, {
      displayFilter,
      searchMode: searchModeRaw as PcapSearchMode,
      searchValue,
      limit,
      offset,
    });

    res.json({ data: result });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('PCAP artifact'));
      return;
    }
    next(err);
  }
});

pcapRouter.get('/:jobId/packet/:frameNumber', async (req, res, next) => {
  try {
    const frameRaw = req.params.frameNumber ?? '';
    if (!/^[1-9]\d{0,8}$/.test(frameRaw)) {
      throw new BadRequestError('Invalid frameNumber; expected positive integer');
    }
    const frameNumber = Number.parseInt(frameRaw, 10);
    const { filePath } = await resolveJobPcapTarget(req.params.jobId ?? '', req.query.relativePath);
    const detail = await inspectPcapPacket(filePath, frameNumber);
    res.json({ data: detail });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('PCAP artifact'));
      return;
    }
    next(err);
  }
});

pcapRouter.get('/:jobId/stream', async (req, res, next) => {
  try {
    const protoRaw = typeof req.query.proto === 'string' ? req.query.proto.toLowerCase() : 'tcp';
    if (!STREAM_PROTOS.has(protoRaw as PcapStreamProto)) {
      throw new BadRequestError('Invalid proto; expected tcp, udp, or http');
    }

    const indexRaw = typeof req.query.index === 'string' ? req.query.index.trim() : '';
    if (!/^\d{1,7}$/.test(indexRaw)) {
      throw new BadRequestError('Invalid stream index; expected non-negative integer');
    }

    const formatRaw =
      typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'ascii';
    if (!STREAM_FORMATS.has(formatRaw as PcapStreamFormat)) {
      throw new BadRequestError('Invalid format; expected ascii or hex');
    }

    const { filePath } = await resolveJobPcapTarget(req.params.jobId ?? '', req.query.relativePath);
    const stream = await followPcapStream(
      filePath,
      protoRaw as PcapStreamProto,
      Number.parseInt(indexRaw, 10),
      formatRaw as PcapStreamFormat,
    );

    res.json({ data: stream });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('PCAP artifact'));
      return;
    }
    next(err);
  }
});

pcapRouter.post('/:jobId/export', async (req, res, next) => {
  try {
    const body = req.body as { protocol?: unknown; relativePath?: unknown } | undefined;
    const protocolRaw = typeof body?.protocol === 'string' ? body.protocol.toLowerCase().trim() : '';
    if (!EXPORT_PROTOCOLS.has(protocolRaw as PcapExportProtocol)) {
      throw new BadRequestError('Invalid protocol; expected http, smb, tftp, imf, or dicom');
    }
    const protocol = protocolRaw as PcapExportProtocol;

    const { job, normalizedRelative } = await resolveJobPcapTarget(
      req.params.jobId ?? '',
      body?.relativePath,
    );

    if (!(await isToolInstalled('tshark'))) {
      res.json({
        data: {
          installed: false,
          protocol,
          exported: [],
          allArtifacts: job.artifacts,
          log: 'tshark is not installed on this host.',
        },
      });
      return;
    }

    const extractedRoot = await extractionRoot(job.jobId);
    const { result: execRes, directory } = await extractArtifacts(
      job.jobId, normalizedRelative, 'tshark',
      (input, output) => ['-n', '-r', input, '-q', '--export-objects', `${protocol},${output}`],
    );
    const exported = directory ? await collectExtractedArtifacts(job.jobId, job.workspacePath, directory) : [];

    const allArtifacts = await collectExtractedArtifacts(
      job.jobId,
      job.workspacePath,
      extractedRoot,
    );
    const log = [execRes.stdout, execRes.stderr].filter(Boolean).join('\n').trim() ||
      `Exported ${exported.length} ${protocol.toUpperCase()} object(s).`;

    job.artifacts = allArtifacts;
    job.carveHistory.push({
      ranAt: new Date().toISOString(),
      methodsUsed: [`tshark-export-${protocol}`],
      logs: [log],
    });
    await saveJob(job);

    res.json({
      data: {
        installed: true,
        protocol,
        exported,
        allArtifacts,
        log,
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('PCAP artifact'));
      return;
    }
    next(err);
  }
});

pcapRouter.post('/:jobId/usb-hid', async (req, res, next) => {
  try {
    const body = req.body as
      | { relativePath?: unknown; sourceFilter?: unknown; mouseByteOffset?: unknown }
      | undefined;

    const { filePath } = await resolveJobPcapTarget(req.params.jobId ?? '', body?.relativePath);

    let sourceFilter = '';
    if (body?.sourceFilter !== undefined) {
      if (typeof body.sourceFilter !== 'string' || body.sourceFilter.length > 128 || /[\0\r\n]/.test(body.sourceFilter)) {
        throw new BadRequestError('Invalid sourceFilter');
      }
      sourceFilter = body.sourceFilter.trim();
    }

    let mouseByteOffset: 0 | 1 = 0;
    if (body?.mouseByteOffset !== undefined) {
      if (body.mouseByteOffset !== 0 && body.mouseByteOffset !== 1) {
        throw new BadRequestError('Field "mouseByteOffset" must be 0 or 1');
      }
      mouseByteOffset = body.mouseByteOffset;
    }

    const result = await extractUsbHidFromPcap(filePath, {
      sourceFilter: sourceFilter || undefined,
      mouseByteOffset,
    });

    res.json({ data: result });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      next(new NotFoundError('PCAP artifact'));
      return;
    }
    next(err);
  }
});
