import type { HandoffNotes } from '../lib/handoffNotes';
import type {
  ArchiveExtractResponse,
  ArchiveProbeResponse,
  BinaryInspectResponse,
  BootstrapResponse,
  CarveResponse,
  CmdBuilderHelpResponse,
  DiskExtractResponse,
  DiskInspectResponse,
  HashCrackResponse,
  HealthResponse,
  HttpRepeaterRequest,
  HttpRepeaterResponse,
  JobBytesResponse,
  JobFileListResponse,
  JobWordlistResponse,
  OfficeEntryExtractResponse,
  OfficeEntryViewResponse,
  OfficeInspectResponse,
  PatchSliceRequest,
  PcapExportProtocol,
  PcapExportResponse,
  PcapFieldsResponse,
  PcapPacketDetailResponse,
  PcapQueryRequest,
  PcapQueryResponse,
  PcapStreamFormat,
  PcapStreamProto,
  PcapStreamResponse,
  PdfDetachResponse,
  PdfInspectResponse,
  RsaAttackRequest,
  RsaAttackResponse,
  SendToFileRef,
  SqliteQueryResponse,
  SqliteSchemaResponse,
  SqliteSearchResponse,
  SteghideProbeResponse,
  TerminalExecResponse,
  TriageJob,
  TriageJobSummary,
  UpxUnpackResponse,
  UsbHidResponse,
} from '../types/api';

let cachedToken: string | null = null;
let inflightBootstrap: Promise<BootstrapResponse> | null = null;

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string = 'API_ERROR',
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

async function parseEnvelope<T>(res: Response): Promise<T> {
  const payload = (await res.json().catch(() => null)) as
    | { data?: T; error?: { code?: string; message?: string } }
    | null;

  if (!res.ok) {
    const code = payload?.error?.code ?? 'HTTP_ERROR';
    const message = payload?.error?.message ?? `Request failed (${res.status})`;
    throw new ApiClientError(message, res.status, code);
  }

  if (!payload || payload.data === undefined) {
    throw new ApiClientError('Malformed server response envelope', res.status, 'BAD_ENVELOPE');
  }

  return payload.data;
}

export async function bootstrapSession(forceRefresh = false): Promise<BootstrapResponse> {
  if (!forceRefresh && inflightBootstrap) {
    return inflightBootstrap;
  }

  inflightBootstrap = fetch('/api/bootstrap', { cache: 'no-store' })
    .then((res) => parseEnvelope<BootstrapResponse>(res))
    .then((data) => {
      cachedToken = data.sessionToken;
      return data;
    })
    .finally(() => {
      inflightBootstrap = null;
    });

  return inflightBootstrap;
}

export async function getSessionToken(): Promise<string> {
  if (cachedToken) return cachedToken;
  const data = await bootstrapSession();
  return data.sessionToken;
}

export async function fetchLocalApi(url: string, init: RequestInit = {}): Promise<Response> {
  const target = new URL(url, location.origin);
  if (target.origin !== location.origin || !target.pathname.startsWith('/api/')) {
    throw new Error('Invalid local API path');
  }
  const token = await getSessionToken();
  const headers = new Headers(init.headers);
  headers.set('X-Session-Token', token);

  let res = await fetch(target, { ...init, headers, redirect: 'error' });
  if (res.status === 401) {
    const refreshed = await bootstrapSession(true);
    headers.set('X-Session-Token', refreshed.sessionToken);
    res = await fetch(target, { ...init, headers, redirect: 'error' });
  }
  return res;
}

async function fetchWithSessionToken<T>(url: string, init: RequestInit): Promise<T> {
  return parseEnvelope<T>(await fetchLocalApi(url, init));
}

export async function fetchHealth(refresh = false): Promise<HealthResponse> {
  const suffix = refresh ? '?refresh=1' : '';
  const res = await fetchLocalApi(`/api/health${suffix}`, { cache: 'no-store' });
  return parseEnvelope<HealthResponse>(res);
}

export async function fetchJobs(): Promise<TriageJobSummary[]> {
  const res = await fetchLocalApi('/api/triage/jobs', { cache: 'no-store' });
  return parseEnvelope<TriageJobSummary[]>(res);
}

export async function fetchJobDetail(jobId: string): Promise<TriageJob> {
  const res = await fetchLocalApi(`/api/triage/${encodeURIComponent(jobId)}`, { cache: 'no-store' });
  return parseEnvelope<TriageJob>(res);
}

export async function uploadTriageFile(file: File): Promise<TriageJob> {
  const form = new FormData();
  form.append('file', file);
  return fetchWithSessionToken<TriageJob>('/api/triage/upload', {
    method: 'POST',
    body: form,
  });
}

export async function carveJob(jobId: string): Promise<CarveResponse> {
  return fetchWithSessionToken<CarveResponse>(
    `/api/triage/${encodeURIComponent(jobId)}/carve`,
    {
      method: 'POST',
    },
  );
}

export async function execFallbackTerminalCommand(
  command: string,
  jobId?: string | null,
): Promise<TerminalExecResponse> {
  return fetchWithSessionToken<TerminalExecResponse>('/api/terminal/exec', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command, jobId: jobId ?? undefined }),
  });
}

export function buildJobFileRef(
  jobId: string,
  relativePath: string,
  name?: string,
): SendToFileRef {
  const cleanRel = relativePath.replace(/^\/+/, '');
  const encodedSegments = cleanRel.split('/').map(encodeURIComponent).join('/');
  const downloadUrl = `/api/triage/${encodeURIComponent(jobId)}/files/${encodedSegments}`;
  return {
    jobId,
    relativePath: cleanRel,
    name: name ?? cleanRel.split('/').pop() ?? cleanRel,
    downloadUrl,
    inlineUrl: `${downloadUrl}?inline=1`,
  };
}

export async function retriageArtifact(
  jobId: string,
  relativePath: string,
): Promise<TriageJob> {
  return fetchWithSessionToken<TriageJob>(
    `/api/triage/${encodeURIComponent(jobId)}/retriage`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relativePath }),
    },
  );
}

export async function uploadBase64Triage(
  filename: string,
  base64: string,
): Promise<TriageJob> {
  return fetchWithSessionToken<TriageJob>('/api/triage/upload-base64', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, base64 }),
  });
}

export async function fetchJobBytes(
  jobId: string,
  options: { offset?: number; length?: number; relativePath?: string } = {},
): Promise<JobBytesResponse> {
  const qs = new URLSearchParams();
  if (options.offset !== undefined) qs.set('offset', String(options.offset));
  if (options.length !== undefined) qs.set('length', String(options.length));
  if (options.relativePath) qs.set('relativePath', options.relativePath);
  const suffix = qs.toString();
  const res = await fetchLocalApi(
    `/api/triage/${encodeURIComponent(jobId)}/bytes${suffix ? `?${suffix}` : ''}`,
    { cache: 'no-store' },
  );
  return parseEnvelope<JobBytesResponse>(res);
}

export async function patchSliceJob(
  jobId: string,
  body: PatchSliceRequest,
): Promise<TriageJob> {
  return fetchWithSessionToken<TriageJob>(
    `/api/triage/${encodeURIComponent(jobId)}/patch-slice`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
}

export async function extractArchiveLayer(
  jobId: string,
  params: { password?: string; relativePath?: string },
): Promise<ArchiveExtractResponse> {
  return fetchWithSessionToken<ArchiveExtractResponse>(
    `/api/archive/${encodeURIComponent(jobId)}/extract`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
  );
}

export async function searchPcapFields(
  query: string,
  limit = 40,
): Promise<PcapFieldsResponse> {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  const res = await fetchLocalApi(`/api/pcap/fields?${params.toString()}`, { cache: 'no-store' });
  return parseEnvelope<PcapFieldsResponse>(res);
}

export async function queryPcap(
  jobId: string,
  body: PcapQueryRequest,
): Promise<PcapQueryResponse> {
  return fetchWithSessionToken<PcapQueryResponse>(
    `/api/pcap/${encodeURIComponent(jobId)}/query`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
}

export async function fetchPcapPacket(
  jobId: string,
  frameNumber: number,
  relativePath?: string,
): Promise<PcapPacketDetailResponse> {
  const params = new URLSearchParams();
  if (relativePath) {
    params.set('relativePath', relativePath);
  }
  const qs = params.toString();
  const res = await fetchLocalApi(
    `/api/pcap/${encodeURIComponent(jobId)}/packet/${frameNumber}${qs ? `?${qs}` : ''}`,
    { cache: 'no-store' },
  );
  return parseEnvelope<PcapPacketDetailResponse>(res);
}

export async function fetchPcapStream(
  jobId: string,
  params: {
    proto: PcapStreamProto;
    index: number;
    format: PcapStreamFormat;
    relativePath?: string;
  },
): Promise<PcapStreamResponse> {
  const qs = new URLSearchParams({
    proto: params.proto,
    index: String(params.index),
    format: params.format,
  });
  if (params.relativePath) {
    qs.set('relativePath', params.relativePath);
  }
  const res = await fetchLocalApi(
    `/api/pcap/${encodeURIComponent(jobId)}/stream?${qs.toString()}`,
    { cache: 'no-store' },
  );
  return parseEnvelope<PcapStreamResponse>(res);
}

export async function exportPcapObjects(
  jobId: string,
  protocol: PcapExportProtocol,
  relativePath?: string,
): Promise<PcapExportResponse> {
  return fetchWithSessionToken<PcapExportResponse>(
    `/api/pcap/${encodeURIComponent(jobId)}/export`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol, relativePath }),
    },
  );
}

export async function decodePcapUsbHid(
  jobId: string,
  params: {
    relativePath?: string;
    sourceFilter?: string;
    mouseByteOffset?: 0 | 1;
  } = {},
): Promise<UsbHidResponse> {
  return fetchWithSessionToken<UsbHidResponse>(
    `/api/pcap/${encodeURIComponent(jobId)}/usb-hid`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
  );
}

export async function sendWebRepeaterRequest(
  body: HttpRepeaterRequest,
): Promise<HttpRepeaterResponse> {
  return fetchWithSessionToken<HttpRepeaterResponse>('/api/web/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function runKnowledgeRecipe(recipe: string, jobId: string) {
  return fetchWithSessionToken<Omit<TerminalExecResponse, 'command' | 'cwd'>>(
    `/api/knowledge/run/${encodeURIComponent(recipe)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId }),
    },
  );
}

export async function runRsaAttack(body: RsaAttackRequest): Promise<RsaAttackResponse> {
  return fetchWithSessionToken<RsaAttackResponse>('/api/crypto/rsa-attack', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function fetchMiniWordlist(): Promise<JobWordlistResponse> {
  const res = await fetchLocalApi('/api/triage/wordlist/mini', { cache: 'no-store' });
  return parseEnvelope<JobWordlistResponse>(res);
}

export async function fetchJobWordlist(
  jobId: string,
  options: { includeMini?: boolean; includePermutations?: boolean; maxCandidates?: number } = {},
): Promise<JobWordlistResponse> {
  return fetchWithSessionToken<JobWordlistResponse>(
    `/api/triage/${encodeURIComponent(jobId)}/wordlist`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options),
    },
  );
}

export async function probeArchivePasswords(
  jobId: string,
  params: {
    relativePath?: string;
    useJobWordlist?: boolean;
    includeMini?: boolean;
    customPasswords?: string[];
    maxAttempts?: number;
  } = {},
): Promise<ArchiveProbeResponse> {
  return fetchWithSessionToken<ArchiveProbeResponse>(
    `/api/archive/${encodeURIComponent(jobId)}/probe`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
  );
}

export async function probeSteghide(
  jobId: string,
  params: {
    relativePath?: string;
    password?: string;
    mode?: 'single' | 'wordlist';
    useJobWordlist?: boolean;
    includeMini?: boolean;
    customPasswords?: string[];
    maxAttempts?: number;
  } = {},
): Promise<SteghideProbeResponse> {
  return fetchWithSessionToken<SteghideProbeResponse>(
    `/api/archive/${encodeURIComponent(jobId)}/steghide-probe`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
  );
}

export async function fetchSqliteSchema(
  jobId: string,
  relativePath?: string,
): Promise<SqliteSchemaResponse> {
  const qs = new URLSearchParams();
  if (relativePath) qs.set('relativePath', relativePath);
  const suffix = qs.toString();
  const res = await fetchLocalApi(
    `/api/sqlite/${encodeURIComponent(jobId)}/schema${suffix ? `?${suffix}` : ''}`,
    { cache: 'no-store' },
  );
  return parseEnvelope<SqliteSchemaResponse>(res);
}

export async function runSqliteQuery(
  jobId: string,
  params: {
    sql?: string;
    table?: string;
    limit?: number;
    offset?: number;
    relativePath?: string;
  },
): Promise<SqliteQueryResponse> {
  return fetchWithSessionToken<SqliteQueryResponse>(
    `/api/sqlite/${encodeURIComponent(jobId)}/query`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
  );
}

export async function searchSqliteDb(
  jobId: string,
  params: {
    mode: 'flags' | 'keyword' | 'regex';
    keyword?: string;
    maxMatches?: number;
    relativePath?: string;
  },
): Promise<SqliteSearchResponse> {
  return fetchWithSessionToken<SqliteSearchResponse>(
    `/api/sqlite/${encodeURIComponent(jobId)}/search`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
  );
}

export async function fetchJobNotes(jobId: string): Promise<HandoffNotes | null> {
  const res = await fetchLocalApi(`/api/triage/${encodeURIComponent(jobId)}/notes`, {
    cache: 'no-store',
  });
  return parseEnvelope<HandoffNotes | null>(res);
}

export async function saveJobNotes(
  jobId: string,
  notes: HandoffNotes,
): Promise<HandoffNotes> {
  return fetchWithSessionToken<HandoffNotes>(
    `/api/triage/${encodeURIComponent(jobId)}/notes`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: notes.status,
        foundFlags: notes.foundFlags,
        testedPasswords: notes.testedPasswords,
        deadEnds: notes.deadEnds,
        freeformNotes: notes.freeformNotes,
      }),
    },
  );
}

export async function runBackendHashCrack(params: {
  hash: string;
  format?: string;
  engine?: 'auto' | 'john' | 'hashcat';
  jobId?: string;
  includeMini?: boolean;
  customWords?: string[];
  timeoutMs?: number;
}): Promise<HashCrackResponse> {
  return fetchWithSessionToken<HashCrackResponse>('/api/crypto/hash-crack', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
}

export async function inspectDiskBlob(
  jobId: string,
  relativePath?: string,
): Promise<DiskInspectResponse> {
  return fetchWithSessionToken<DiskInspectResponse>(
    `/api/disk/${encodeURIComponent(jobId)}/inspect`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relativePath }),
    },
  );
}

export async function extractDiskItem(
  jobId: string,
  params: {
    relativePath?: string;
    mode: 'fls-icat' | '7z-entry' | 'decompress';
    inode?: string;
    offsetSector?: number;
    entryPath?: string;
    compression?: 'gzip' | 'bzip2' | 'xz';
    outputName?: string;
  },
): Promise<DiskExtractResponse> {
  return fetchWithSessionToken<DiskExtractResponse>(
    `/api/disk/${encodeURIComponent(jobId)}/extract`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
  );
}

export async function inspectOfficeDoc(
  jobId: string,
  relativePath?: string,
): Promise<OfficeInspectResponse> {
  return fetchWithSessionToken<OfficeInspectResponse>(
    `/api/document/${encodeURIComponent(jobId)}/office`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relativePath }),
    },
  );
}

export async function viewOfficeEntry(
  jobId: string,
  entryPath: string,
  relativePath?: string,
): Promise<OfficeEntryViewResponse> {
  return fetchWithSessionToken<OfficeEntryViewResponse>(
    `/api/document/${encodeURIComponent(jobId)}/office-entry`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entryPath, relativePath, mode: 'view' }),
    },
  );
}

export async function extractOfficeEntry(
  jobId: string,
  entryPath: string,
  relativePath?: string,
): Promise<OfficeEntryExtractResponse> {
  return fetchWithSessionToken<OfficeEntryExtractResponse>(
    `/api/document/${encodeURIComponent(jobId)}/office-entry`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entryPath, relativePath, mode: 'extract' }),
    },
  );
}

export async function inspectPdfDoc(
  jobId: string,
  relativePath?: string,
): Promise<PdfInspectResponse> {
  return fetchWithSessionToken<PdfInspectResponse>(
    `/api/document/${encodeURIComponent(jobId)}/pdf`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relativePath }),
    },
  );
}

export async function detachPdfAttachment(
  jobId: string,
  params: { index: number; outputName?: string; relativePath?: string },
): Promise<PdfDetachResponse> {
  return fetchWithSessionToken<PdfDetachResponse>(
    `/api/document/${encodeURIComponent(jobId)}/pdf-detach`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
  );
}

export async function inspectBinaryFile(
  jobId: string,
  relativePath?: string,
): Promise<BinaryInspectResponse> {
  return fetchWithSessionToken<BinaryInspectResponse>(
    `/api/binary/${encodeURIComponent(jobId)}/inspect`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relativePath }),
    },
  );
}

export async function unpackUpxBinary(
  jobId: string,
  relativePath?: string,
): Promise<UpxUnpackResponse> {
  return fetchWithSessionToken<UpxUnpackResponse>(
    `/api/binary/${encodeURIComponent(jobId)}/upx-unpack`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relativePath }),
    },
  );
}

export async function fetchCommandHelp(
  binary: string,
  forceRefresh = false,
): Promise<CmdBuilderHelpResponse> {
  return fetchWithSessionToken<CmdBuilderHelpResponse>('/api/cmd-builder/help', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ binary, forceRefresh }),
  });
}

export async function fetchJobFileList(jobId: string): Promise<JobFileListResponse> {
  const res = await fetchLocalApi(`/api/cmd-builder/files/${encodeURIComponent(jobId)}`, {
    cache: 'no-store',
  });
  return parseEnvelope<JobFileListResponse>(res);
}
