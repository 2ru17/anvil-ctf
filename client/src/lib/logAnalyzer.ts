import { base64ToBytes } from './encoding';

export type LogFormatKind = 'web_combined' | 'web_common' | 'auth_syslog' | 'generic';

export type LogAnomalyKind =
  | 'sqli'
  | 'lfi'
  | 'ssti'
  | 'cmdi'
  | 'xss'
  | 'base64_payload'
  | 'status_spike'
  | 'auth_bruteforce'
  | 'flag_hit';

export interface ParsedLogEntry {
  lineNumber: number;
  format: LogFormatKind;
  timestamp: string;
  ip: string | null;
  method: string | null;
  path: string | null;
  status: number | null;
  sizeBytes: number | null;
  referer: string | null;
  userAgent: string | null;
  authOutcome: 'failed' | 'accepted' | 'sudo' | null;
  authUser: string | null;
  anomalies: LogAnomalyKind[];
  decodedBase64Hits: { token: string; decoded: string }[];
  rawLine: string;
}

export interface LogSpikeAlert {
  kind: 'status_spike' | 'auth_bruteforce';
  ip: string;
  count: number;
  detail: string;
}

export interface LogAnalysisResult {
  totalLines: number;
  parsedLines: number;
  truncated: boolean;
  formatCounts: Record<LogFormatKind, number>;
  statusCounts: Record<string, number>;
  topIps: { ip: string; count: number; error4xxCount: number; authFailCount: number }[];
  topUserAgents: { userAgent: string; count: number }[];
  anomalyCounts: Record<LogAnomalyKind, number>;
  spikeAlerts: LogSpikeAlert[];
  entries: ParsedLogEntry[];
}

const COMBINED_RE =
  /^(\S+)\s+\S+\s+(\S+)\s+\[([^\]]+)\]\s+"([A-Z]+)\s+([^\s"]+)\s+[^"]+"\s+(\d{3})\s+(\d+|-)\s+"([^"]*)"\s+"([^"]*)"/;

const COMMON_RE =
  /^(\S+)\s+\S+\s+(\S+)\s+\[([^\]]+)\]\s+"([A-Z]+)\s+([^\s"]+)\s+[^"]+"\s+(\d{3})\s+(\d+|-)/;

const SYSLOG_RE =
  /^((?:[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2})|(?:\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?))\s+(\S+)\s+([^\s:]+(?:\[\d+\])?):\s+(.*)$/;

const IP_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/;

const SQLI_RE =
  /(?:union(?:\s|%20|\+)+(?:all(?:\s|%20|\+)+)?select|information_schema|sleep\(\s*\d+|benchmark\(|waitfor\s+delay|or\s+1\s*=\s*1|'--|\bor\b\s+'1'='1|group_concat\(|sqlite_master)/i;
const LFI_RE =
  /(?:\.\.\/|\.\.\\|%2e%2e|%252e|\/etc\/passwd|\/etc\/shadow|\/proc\/self\/|php:\/\/filter|win\.ini|boot\.ini)/i;
const SSTI_RE =
  /(?:\{\{[^}]{1,120}\}\}|\$\{[^}]{1,120}\}|<%[^%]{1,120}%>|__class__|__mro__|__subclasses__|lipsum|cycler|joiner)/i;
const CMDI_RE =
  /(?:(?:;|\||&&|\$\(|`)\s*(?:id|whoami|uname|cat|nc|bash|sh|curl|wget|python3?|perl|base64)\b|cmd\.exe|\/bin\/(?:ba)?sh)/i;
const XSS_RE = /(?:<script\b|onerror\s*=|onload\s*=|javascript:|alert\s*\()/i;
const FLAG_RE = /\b[A-Za-z][A-Za-z0-9_-]{1,20}\{[^\r\n{}\s]{2,128}\}/;
const B64_TOKEN_RE = /(?:[A-Za-z0-9+/_-]{12,}={0,2})/g;

function trySafeUrlDecode(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return text;
  }
}

function extractPrintableBase64Payloads(text: string): { token: string; decoded: string }[] {
  const hits: { token: string; decoded: string }[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(B64_TOKEN_RE)) {
    const token = match[0];
    if (seen.has(token) || token.length > 512) continue;
    // Skip pure lowercase paths/words unless padded or mixed case/digits
    if (/^[a-z]+$/.test(token) || /^\d+$/.test(token)) continue;
    const cleanLen = token.replace(/=+$/, '').length;
    if (cleanLen % 4 === 1) continue;
    try {
      const bytes = base64ToBytes(token);
      if (bytes.length < 6) continue;
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      let printable = 0;
      for (let i = 0; i < decoded.length; i += 1) {
        const c = decoded.charCodeAt(i);
        if ((c >= 0x20 && c <= 0x7e) || c === 0x09 || c === 0x0a || c === 0x0d) {
          printable += 1;
        }
      }
      if (printable / decoded.length >= 0.85) {
        seen.add(token);
        hits.push({ token, decoded });
        if (hits.length >= 4) break;
      }
    } catch {
      // ignore non-UTF8 or invalid base64 tokens
    }
  }
  return hits;
}

function detectStaticAnomalies(
  inspectText: string,
  rawLine: string,
): { anomalies: LogAnomalyKind[]; decodedBase64Hits: { token: string; decoded: string }[] } {
  const anomalies: LogAnomalyKind[] = [];
  if (SQLI_RE.test(inspectText)) anomalies.push('sqli');
  if (LFI_RE.test(inspectText)) anomalies.push('lfi');
  if (SSTI_RE.test(inspectText)) anomalies.push('ssti');
  if (CMDI_RE.test(inspectText)) anomalies.push('cmdi');
  if (XSS_RE.test(inspectText)) anomalies.push('xss');

  const decodedBase64Hits = extractPrintableBase64Payloads(inspectText);
  if (decodedBase64Hits.length > 0) {
    anomalies.push('base64_payload');
  }

  const hasFlag =
    FLAG_RE.test(rawLine) ||
    FLAG_RE.test(inspectText) ||
    decodedBase64Hits.some((h) => FLAG_RE.test(h.decoded));
  if (hasFlag) {
    anomalies.push('flag_hit');
  }

  return { anomalies, decodedBase64Hits };
}

export function analyzeLogs(rawText: string, maxLines = 50_000): LogAnalysisResult {
  const allLines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const truncated = allLines.length > maxLines;
  const lines = truncated ? allLines.slice(0, maxLines) : allLines;

  const formatCounts: Record<LogFormatKind, number> = {
    web_combined: 0,
    web_common: 0,
    auth_syslog: 0,
    generic: 0,
  };

  const statusCounts: Record<string, number> = {};
  const ipStats = new Map<
    string,
    { count: number; error4xxCount: number; spike401_403: number; authFailCount: number; authAcceptedAfterFail: boolean }
  >();
  const uaCounts = new Map<string, number>();

  const entries: ParsedLogEntry[] = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx] ?? '';
    let entry: ParsedLogEntry;

    const comb = rawLine.match(COMBINED_RE);
    const comm = !comb ? rawLine.match(COMMON_RE) : null;
    const sys = !comb && !comm ? rawLine.match(SYSLOG_RE) : null;

    if (comb) {
      formatCounts.web_combined += 1;
      const ip = comb[1] ?? null;
      const timestamp = comb[3] ?? '';
      const method = comb[4] ?? null;
      const reqPath = comb[5] ?? '';
      const status = Number.parseInt(comb[6] ?? '0', 10);
      const sizeRaw = comb[7] ?? '-';
      const referer = comb[8] && comb[8] !== '-' ? comb[8] : null;
      const userAgent = comb[9] && comb[9] !== '-' ? comb[9] : null;
      const decodedPath = trySafeUrlDecode(reqPath);
      const { anomalies, decodedBase64Hits } = detectStaticAnomalies(
        `${reqPath} ${decodedPath} ${userAgent ?? ''} ${referer ?? ''}`,
        rawLine,
      );

      entry = {
        lineNumber: idx + 1,
        format: 'web_combined',
        timestamp,
        ip,
        method,
        path: reqPath,
        status,
        sizeBytes: sizeRaw === '-' ? null : Number.parseInt(sizeRaw, 10),
        referer,
        userAgent,
        authOutcome: null,
        authUser: null,
        anomalies,
        decodedBase64Hits,
        rawLine,
      };
    } else if (comm) {
      formatCounts.web_common += 1;
      const ip = comm[1] ?? null;
      const timestamp = comm[3] ?? '';
      const method = comm[4] ?? null;
      const reqPath = comm[5] ?? '';
      const status = Number.parseInt(comm[6] ?? '0', 10);
      const sizeRaw = comm[7] ?? '-';
      const decodedPath = trySafeUrlDecode(reqPath);
      const { anomalies, decodedBase64Hits } = detectStaticAnomalies(
        `${reqPath} ${decodedPath}`,
        rawLine,
      );

      entry = {
        lineNumber: idx + 1,
        format: 'web_common',
        timestamp,
        ip,
        method,
        path: reqPath,
        status,
        sizeBytes: sizeRaw === '-' ? null : Number.parseInt(sizeRaw, 10),
        referer: null,
        userAgent: null,
        authOutcome: null,
        authUser: null,
        anomalies,
        decodedBase64Hits,
        rawLine,
      };
    } else if (sys) {
      formatCounts.auth_syslog += 1;
      const timestamp = sys[1] ?? '';
      const proc = sys[3] ?? '';
      const msg = sys[4] ?? '';
      const ipMatch = msg.match(IP_RE);
      const ip = ipMatch?.[0] ?? null;
      const userMatch = msg.match(
        /(?:Failed password for (?:invalid user )?|Accepted \S+ for |Invalid user |user=)(\S+)/i,
      );
      const authUser = userMatch?.[1] ?? null;
      let authOutcome: ParsedLogEntry['authOutcome'] = null;
      if (/failed password|authentication failure|invalid user|connection closed by authenticating/i.test(msg)) {
        authOutcome = 'failed';
      } else if (/accepted (?:password|publickey|keyboard-interactive)/i.test(msg)) {
        authOutcome = 'accepted';
      } else if (proc.toLowerCase().startsWith('sudo')) {
        authOutcome = 'sudo';
      }

      const decodedMsg = trySafeUrlDecode(msg);
      const { anomalies, decodedBase64Hits } = detectStaticAnomalies(`${msg} ${decodedMsg}`, rawLine);

      entry = {
        lineNumber: idx + 1,
        format: 'auth_syslog',
        timestamp,
        ip,
        method: proc.split('[')[0] ?? proc,
        path: msg,
        status: null,
        sizeBytes: null,
        referer: null,
        userAgent: null,
        authOutcome,
        authUser,
        anomalies,
        decodedBase64Hits,
        rawLine,
      };
    } else {
      formatCounts.generic += 1;
      const ipMatch = rawLine.match(IP_RE);
      const decodedLine = trySafeUrlDecode(rawLine);
      const { anomalies, decodedBase64Hits } = detectStaticAnomalies(
        `${rawLine} ${decodedLine}`,
        rawLine,
      );
      entry = {
        lineNumber: idx + 1,
        format: 'generic',
        timestamp: '',
        ip: ipMatch?.[0] ?? null,
        method: null,
        path: null,
        status: null,
        sizeBytes: null,
        referer: null,
        userAgent: null,
        authOutcome: null,
        authUser: null,
        anomalies,
        decodedBase64Hits,
        rawLine,
      };
    }

    if (entry.status !== null) {
      const codeStr = String(entry.status);
      statusCounts[codeStr] = (statusCounts[codeStr] ?? 0) + 1;
    }

    if (entry.userAgent) {
      uaCounts.set(entry.userAgent, (uaCounts.get(entry.userAgent) ?? 0) + 1);
    }

    if (entry.ip) {
      const st = ipStats.get(entry.ip) ?? {
        count: 0,
        error4xxCount: 0,
        spike401_403: 0,
        authFailCount: 0,
        authAcceptedAfterFail: false,
      };
      st.count += 1;
      if (entry.status !== null && entry.status >= 400 && entry.status < 500) {
        st.error4xxCount += 1;
      }
      if (entry.status === 401 || entry.status === 403) {
        st.spike401_403 += 1;
      }
      if (entry.authOutcome === 'failed') {
        st.authFailCount += 1;
      } else if (entry.authOutcome === 'accepted' && st.authFailCount >= 3) {
        st.authAcceptedAfterFail = true;
      }
      ipStats.set(entry.ip, st);
    }

    entries.push(entry);
  }

  // Flag 401/403 spikes and auth brute-force IPs
  const spike401Ips = new Set<string>();
  const bruteAuthIps = new Set<string>();
  const spikeAlerts: LogSpikeAlert[] = [];

  for (const [ip, st] of ipStats.entries()) {
    if (st.spike401_403 >= 5) {
      spike401Ips.add(ip);
      spikeAlerts.push({
        kind: 'status_spike',
        ip,
        count: st.spike401_403,
        detail: `${st.spike401_403} HTTP 401/403 responses from ${ip}`,
      });
    }
    if (st.authFailCount >= 5) {
      bruteAuthIps.add(ip);
      spikeAlerts.push({
        kind: 'auth_bruteforce',
        ip,
        count: st.authFailCount,
        detail: `${st.authFailCount} failed auth attempts from ${ip}${
          st.authAcceptedAfterFail ? ' (followed by successful login)' : ''
        }`,
      });
    }
  }

  const anomalyCounts: Record<LogAnomalyKind, number> = {
    sqli: 0,
    lfi: 0,
    ssti: 0,
    cmdi: 0,
    xss: 0,
    base64_payload: 0,
    status_spike: 0,
    auth_bruteforce: 0,
    flag_hit: 0,
  };

  for (const entry of entries) {
    if (entry.ip && spike401Ips.has(entry.ip) && (entry.status === 401 || entry.status === 403)) {
      entry.anomalies.push('status_spike');
    }
    if (
      entry.ip &&
      bruteAuthIps.has(entry.ip) &&
      (entry.authOutcome === 'failed' || entry.authOutcome === 'accepted')
    ) {
      entry.anomalies.push('auth_bruteforce');
    }
    for (const kind of entry.anomalies) {
      anomalyCounts[kind] += 1;
    }
  }

  const topIps = Array.from(ipStats.entries())
    .map(([ip, st]) => ({
      ip,
      count: st.count,
      error4xxCount: st.error4xxCount,
      authFailCount: st.authFailCount,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20);

  const topUserAgents = Array.from(uaCounts.entries())
    .map(([userAgent, count]) => ({ userAgent, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 15);

  spikeAlerts.sort((a, b) => b.count - a.count);

  return {
    totalLines: allLines.length,
    parsedLines: entries.length,
    truncated,
    formatCounts,
    statusCounts,
    topIps,
    topUserAgents,
    anomalyCounts,
    spikeAlerts,
    entries,
  };
}
