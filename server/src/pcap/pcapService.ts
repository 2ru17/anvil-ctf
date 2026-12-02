import { execFile, type ExecFileException } from 'node:child_process';
import readline from 'node:readline';
import { BadRequestError } from '../errors.js';
import { safeExecFile } from '../exec/safeExec.js';
import { isToolInstalled } from '../exec/toolRegistry.js';

export type PcapSearchMode = 'filter' | 'ascii' | 'hex' | 'regex';
export type PcapStreamProto = 'tcp' | 'udp' | 'http';
export type PcapStreamFormat = 'ascii' | 'hex';
export type PcapExportProtocol = 'http' | 'smb' | 'tftp' | 'imf' | 'dicom';

export interface PcapFieldEntry {
  field: string;
  name: string;
  type: string;
}

export interface PcapColFields {
  src: string;
  dst: string;
  proto: string;
  info: string;
}

interface TsharkFieldsCache {
  installed: boolean;
  fields: PcapFieldEntry[];
  colFields: PcapColFields;
}

export interface PcapPacketRow {
  frameNumber: number;
  timeRelative: string;
  src: string;
  dst: string;
  protocol: string;
  length: number;
  info: string;
  tcpStream: number | null;
  udpStream: number | null;
}

export interface PcapQueryResult {
  installed: boolean;
  effectiveFilter: string;
  rows: PcapPacketRow[];
  totalCount: number;
  limit: number;
  offset: number;
  filterError?: string;
}

export interface PcapPacketDetailResult {
  installed: boolean;
  frameNumber: number;
  layers: Record<string, unknown>;
  frameHex: string;
  errorOutput?: string;
}

const DEFAULT_COL_FIELDS: PcapColFields = {
  src: '_ws.col.def_src',
  dst: '_ws.col.def_dst',
  proto: '_ws.col.protocol',
  info: '_ws.col.info',
};

const QUICK_DEFAULT_FIELDS = new Set([
  'http',
  'http.request',
  'http.request.method',
  'http.request.uri',
  'http.host',
  'http.response.code',
  'http.authorization',
  'http.cookie',
  'dns',
  'dns.qry.name',
  'dns.a',
  'tcp',
  'tcp.port',
  'tcp.stream',
  'tcp.flags.syn',
  'udp',
  'udp.port',
  'udp.stream',
  'ip.src',
  'ip.dst',
  'ip.addr',
  'icmp',
  'tls.handshake.extensions_server_name',
  'usb.capdata',
  'usbhid.data',
  'ftp.request.command',
  'frame.number',
  'frame.len',
  'frame.contains',
]);

let fieldsCache: TsharkFieldsCache | null = null;
let fieldsLoadPromise: Promise<TsharkFieldsCache> | null = null;

export async function loadTsharkFieldsCache(): Promise<TsharkFieldsCache> {
  if (fieldsCache && fieldsCache.installed) {
    return fieldsCache;
  }

  const installed = await isToolInstalled('tshark');
  if (!installed) {
    return {
      installed: false,
      fields: [],
      colFields: DEFAULT_COL_FIELDS,
    };
  }

  if (fieldsLoadPromise) {
    return fieldsLoadPromise;
  }

  fieldsLoadPromise = new Promise<TsharkFieldsCache>((resolve) => {
    const entries: PcapFieldEntry[] = [];
    const seenFields = new Set<string>();
    let settled = false;

    const child = execFile('tshark', ['-G', 'fields'], {
      timeout: 20_000,
      maxBuffer: 64 * 1024 * 1024,
      killSignal: 'SIGKILL',
      env: { ...process.env, LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' },
    });
    child.stdin?.end();

    const finish = (result: TsharkFieldsCache) => {
      if (settled) return;
      settled = true;
      if (result.installed && result.fields.length > 0) {
        fieldsCache = result;
      }
      fieldsLoadPromise = null;
      resolve(result);
    };

    const rl = readline.createInterface({
      input: child.stdout!,
      crlfDelay: Infinity,
    });

    rl.on('line', (line) => {
      if (!line) return;
      const kind = line[0];
      if (kind !== 'F' && kind !== 'P') return;
      const cols = line.split('\t');
      const name = (cols[1] ?? '').trim();
      const field = (cols[2] ?? '').trim();
      if (!field || seenFields.has(field)) return;
      seenFields.add(field);
      const type = kind === 'P' ? 'PROTOCOL' : (cols[3] ?? 'FT_NONE').trim();
      entries.push({ field, name, type });
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      rl.close();
      if (err.code === 'ENOENT') {
        finish({ installed: false, fields: [], colFields: DEFAULT_COL_FIELDS });
      } else {
        finish({ installed: true, fields: entries, colFields: DEFAULT_COL_FIELDS });
      }
    });

    child.on('close', (code) => {
      rl.close();
      if (code !== 0) {
        finish({ installed: true, fields: [], colFields: DEFAULT_COL_FIELDS });
        return;
      }
      const colFields: PcapColFields = {
        src: seenFields.has('_ws.col.def_src')
          ? '_ws.col.def_src'
          : seenFields.has('_ws.col.Source')
            ? '_ws.col.Source'
            : 'ip.src',
        dst: seenFields.has('_ws.col.def_dst')
          ? '_ws.col.def_dst'
          : seenFields.has('_ws.col.Destination')
            ? '_ws.col.Destination'
            : 'ip.dst',
        proto: seenFields.has('_ws.col.protocol')
          ? '_ws.col.protocol'
          : seenFields.has('_ws.col.Protocol')
            ? '_ws.col.Protocol'
            : '_ws.col.protocol',
        info: seenFields.has('_ws.col.info')
          ? '_ws.col.info'
          : seenFields.has('_ws.col.Info')
            ? '_ws.col.Info'
            : '_ws.col.info',
      };
      finish({ installed: true, fields: entries, colFields });
    });
  });

  return fieldsLoadPromise;
}

export async function searchPcapFields(
  query: string,
  limitRaw = 40,
): Promise<{ installed: boolean; total: number; fields: PcapFieldEntry[] }> {
  const cache = await loadTsharkFieldsCache();
  if (!cache.installed) {
    return { installed: false, total: 0, fields: [] };
  }

  const limit = Math.min(100, Math.max(1, Math.floor(limitRaw)));
  const q = query.trim().toLowerCase();

  if (!q) {
    const preferred: PcapFieldEntry[] = [];
    for (const entry of cache.fields) {
      if (QUICK_DEFAULT_FIELDS.has(entry.field)) {
        preferred.push(entry);
        if (preferred.length >= limit) break;
      }
    }
    return {
      installed: true,
      total: cache.fields.length,
      fields: preferred.length > 0 ? preferred : cache.fields.slice(0, limit),
    };
  }

  const prefixMatches: PcapFieldEntry[] = [];
  const substringMatches: PcapFieldEntry[] = [];

  for (const entry of cache.fields) {
    const fieldLower = entry.field.toLowerCase();
    if (fieldLower.startsWith(q)) {
      prefixMatches.push(entry);
      if (prefixMatches.length >= limit) break;
    } else if (
      substringMatches.length < limit &&
      (fieldLower.includes(q) || entry.name.toLowerCase().includes(q))
    ) {
      substringMatches.push(entry);
    }
  }

  const combined =
    prefixMatches.length >= limit
      ? prefixMatches.slice(0, limit)
      : [...prefixMatches, ...substringMatches].slice(0, limit);

  return {
    installed: true,
    total: cache.fields.length,
    fields: combined,
  };
}

function escapeWiresharkString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function buildEffectivePcapFilter(
  displayFilter?: string,
  searchMode: PcapSearchMode = 'filter',
  searchValue?: string,
): string {
  const cleanFilter = (displayFilter ?? '').trim();
  if (/[\0\r\n]/.test(cleanFilter)) {
    throw new BadRequestError('Display filter contains invalid control characters');
  }

  let searchExpr = '';
  const rawSearch = (searchValue ?? '').trim();

  if (searchMode !== 'filter' && rawSearch.length > 0) {
    if (/[\0\r\n]/.test(rawSearch)) {
      throw new BadRequestError('Search query contains invalid control characters');
    }

    if (searchMode === 'ascii') {
      searchExpr = `frame contains "${escapeWiresharkString(rawSearch)}"`;
    } else if (searchMode === 'regex') {
      searchExpr = `frame matches "${escapeWiresharkString(rawSearch)}"`;
    } else if (searchMode === 'hex') {
      const hexOnly = rawSearch.replace(/[\s:-]/g, '');
      if (!/^[0-9a-fA-F]+$/.test(hexOnly) || hexOnly.length < 2 || hexOnly.length % 2 !== 0) {
        throw new BadRequestError(
          'Hex byte search must be an even-length hexadecimal string (e.g. 504b0304 or 50:4b:03:04)',
        );
      }
      const pairs: string[] = [];
      for (let i = 0; i < hexOnly.length; i += 2) {
        pairs.push(hexOnly.slice(i, i + 2).toLowerCase());
      }
      searchExpr = `frame contains ${pairs.join(':')}`;
    }
  }

  if (cleanFilter && searchExpr) {
    return `(${cleanFilter}) && (${searchExpr})`;
  }
  return cleanFilter || searchExpr;
}

export async function queryPcap(
  filePath: string,
  options: {
    displayFilter?: string;
    searchMode?: PcapSearchMode;
    searchValue?: string;
    limit?: number;
    offset?: number;
  },
): Promise<PcapQueryResult> {
  const limit = Math.min(500, Math.max(1, Math.floor(options.limit ?? 500)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const effectiveFilter = buildEffectivePcapFilter(
    options.displayFilter,
    options.searchMode ?? 'filter',
    options.searchValue,
  );

  const cache = await loadTsharkFieldsCache();
  if (!cache.installed) {
    return {
      installed: false,
      effectiveFilter,
      rows: [],
      totalCount: 0,
      limit,
      offset,
      filterError: 'tshark is not installed on this host',
    };
  }

  const col = cache.colFields;
  const args = [
    '-n',
    '-r',
    filePath,
    ...(effectiveFilter ? ['-Y', effectiveFilter] : []),
    '-T',
    'fields',
    '-E',
    'separator=/t',
    '-E',
    'occurrence=f',
    '-e',
    'frame.number',
    '-e',
    'frame.time_relative',
    '-e',
    col.src,
    '-e',
    col.dst,
    '-e',
    col.proto,
    '-e',
    'frame.len',
    '-e',
    col.info,
    '-e',
    'tcp.stream',
    '-e',
    'udp.stream',
    '-e',
    'ip.src',
    '-e',
    'ip.dst',
    '-e',
    'ipv6.src',
    '-e',
    'ipv6.dst',
  ];

  return new Promise<PcapQueryResult>((resolve) => {
    const rows: PcapPacketRow[] = [];
    let totalCount = 0;
    let stderrText = '';
    let settled = false;

    let execError: ExecFileException | null = null;
    const child = execFile('tshark', args, {
      timeout: 15_000,
      maxBuffer: 32 * 1024 * 1024,
      killSignal: 'SIGKILL',
      env: { ...process.env, LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' },
    }, (error) => {
      execError = error;
    });
    child.stdin?.end();

    const rl = readline.createInterface({
      input: child.stdout!,
      crlfDelay: Infinity,
    });

    rl.on('line', (line) => {
      if (!line) return;
      const cols = line.split('\t');
      const frameNum = Number.parseInt(cols[0] ?? '', 10);
      if (!Number.isFinite(frameNum)) return;

      if (totalCount >= offset && rows.length < limit) {
        const srcCol = (cols[2] ?? '').trim();
        const dstCol = (cols[3] ?? '').trim();
        const ipSrc = (cols[9] ?? '').trim();
        const ipDst = (cols[10] ?? '').trim();
        const ipv6Src = (cols[11] ?? '').trim();
        const ipv6Dst = (cols[12] ?? '').trim();
        const tcpStreamRaw = (cols[7] ?? '').trim();
        const udpStreamRaw = (cols[8] ?? '').trim();
        const tcpStream = tcpStreamRaw ? Number.parseInt(tcpStreamRaw, 10) : NaN;
        const udpStream = udpStreamRaw ? Number.parseInt(udpStreamRaw, 10) : NaN;
        const frameLen = Number.parseInt(cols[5] ?? '0', 10);

        rows.push({
          frameNumber: frameNum,
          timeRelative: (cols[1] ?? '').trim(),
          src: srcCol || ipSrc || ipv6Src || '-',
          dst: dstCol || ipDst || ipv6Dst || '-',
          protocol: (cols[4] ?? '').trim() || 'RAW',
          length: Number.isFinite(frameLen) ? frameLen : 0,
          info: (cols[6] ?? '').trim(),
          tcpStream: Number.isFinite(tcpStream) ? tcpStream : null,
          udpStream: Number.isFinite(udpStream) ? udpStream : null,
        });
      }
      totalCount += 1;
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrText.length < 8192) {
        stderrText += chunk.toString('utf8');
      }
    });

    const finish = (result: PcapQueryResult) => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve(result);
    };

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') {
        finish({
          installed: false,
          effectiveFilter,
          rows: [],
          totalCount: 0,
          limit,
          offset,
          filterError: 'tshark is not installed on this host',
        });
      } else {
        finish({
          installed: true,
          effectiveFilter,
          rows: [],
          totalCount: 0,
          limit,
          offset,
          filterError: err.message,
        });
      }
    });

    child.on('close', (code) => {
      const maxBufferExceeded = execError?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
      if (maxBufferExceeded || execError?.killed) {
        finish({
          installed: true,
          effectiveFilter,
          rows,
          totalCount,
          limit,
          offset,
          filterError: maxBufferExceeded
            ? 'tshark output exceeded 32 MB. Narrow the display filter.'
            : 'tshark query timed out after 15s. Narrow the display filter.',
        });
        return;
      }

      if (code !== 0) {
        finish({
          installed: true,
          effectiveFilter,
          rows: [],
          totalCount: 0,
          limit,
          offset,
          filterError: stderrText.trim() || `tshark exited with code ${code ?? 'unknown'}`,
        });
        return;
      }

      finish({
        installed: true,
        effectiveFilter,
        rows,
        totalCount,
        limit,
        offset,
      });
    });
  });
}

function stripRawFields(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(stripRawFields);
  }
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      if (key.endsWith('_raw')) continue;
      out[key] = stripRawFields(val);
    }
    return out;
  }
  return node;
}

function extractFrameHex(layers: Record<string, unknown>): string {
  const frameRaw = layers.frame_raw;
  if (Array.isArray(frameRaw) && typeof frameRaw[0] === 'string') {
    return frameRaw[0].toLowerCase();
  }
  for (const [key, val] of Object.entries(layers)) {
    if (key.endsWith('_raw') && Array.isArray(val) && typeof val[0] === 'string') {
      return val[0].toLowerCase();
    }
  }
  return '';
}

export async function inspectPcapPacket(
  filePath: string,
  frameNumber: number,
): Promise<PcapPacketDetailResult> {
  const res = await safeExecFile(
    'tshark',
    ['-n', '-r', filePath, '-Y', `frame.number == ${frameNumber}`, '-T', 'json', '-x'],
    {
      timeoutMs: 15_000,
      maxBufferBytes: 8 * 1024 * 1024,
      maxStoredChars: 4 * 1024 * 1024,
    },
  );

  if (res.status === 'not_installed') {
    return {
      installed: false,
      frameNumber,
      layers: {},
      frameHex: '',
      errorOutput: 'tshark is not installed on this host',
    };
  }

  if (res.status !== 'ok') {
    return {
      installed: true,
      frameNumber,
      layers: {},
      frameHex: '',
      errorOutput: res.stderr.trim() || `tshark exited with ${res.exitCode ?? res.status}`,
    };
  }

  try {
    const parsed = JSON.parse(res.stdout) as {
      _source?: { layers?: Record<string, unknown> };
    }[];
    const rawLayers = parsed[0]?._source?.layers ?? {};
    const frameHex = extractFrameHex(rawLayers);
    const layers = stripRawFields(rawLayers) as Record<string, unknown>;
    return {
      installed: true,
      frameNumber,
      layers,
      frameHex,
    };
  } catch (err) {
    return {
      installed: true,
      frameNumber,
      layers: {},
      frameHex: '',
      errorOutput: err instanceof Error ? err.message : 'Failed to parse tshark JSON packet output',
    };
  }
}

export async function followPcapStream(
  filePath: string,
  proto: PcapStreamProto,
  index: number,
  format: PcapStreamFormat,
): Promise<{
  installed: boolean;
  proto: PcapStreamProto;
  index: number;
  format: PcapStreamFormat;
  content: string;
  errorOutput?: string;
  truncated: boolean;
}> {
  const res = await safeExecFile(
    'tshark',
    ['-n', '-r', filePath, '-q', '-z', `follow,${proto},${format},${index}`],
    {
      timeoutMs: 15_000,
      maxBufferBytes: 8 * 1024 * 1024,
      maxStoredChars: 512 * 1024,
    },
  );

  if (res.status === 'not_installed') {
    return {
      installed: false,
      proto,
      index,
      format,
      content: '',
      errorOutput: 'tshark is not installed on this host',
      truncated: false,
    };
  }

  return {
    installed: true,
    proto,
    index,
    format,
    content: res.stdout,
    ...(res.stderr.trim() ? { errorOutput: res.stderr.trim() } : {}),
    truncated: res.truncated,
  };
}
