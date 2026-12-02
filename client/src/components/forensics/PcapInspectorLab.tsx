import { downloadArtifact } from '../../lib/artifacts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Binary,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  FileArchive,
  Loader2,
  Network,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';
import { UsbHidDecoderPanel } from './UsbHidDecoderPanel';
import {
  buildJobFileRef,
  exportPcapObjects,
  fetchPcapPacket,
  fetchPcapStream,
  queryPcap,
  retriageArtifact,
  searchPcapFields,
} from '../../lib/apiClient';
import { formatBytes } from '../../lib/clipboard';
import { formatHexAsciiDump } from '../../lib/encoding';
import type {
  HealthResponse,
  PcapExportProtocol,
  PcapFieldEntry,
  PcapPacketDetailResponse,
  PcapPacketRow,
  PcapSearchMode,
  PcapStreamFormat,
  PcapStreamProto,
  SendToFileRef,
  SendToPayload,
  SendToSubTab,
  TriageArtifact,
  TriageJob,
  TriageJobSummary,
  WorkbenchTabId,
} from '../../types/api';

interface PcapInspectorLabProps {
  activeJob: TriageJob | null;
  jobs: TriageJobSummary[];
  health: HealthResponse | null;
  incomingFileRef?: SendToFileRef;
  incomingFilter: SendToPayload | null;
  onJobLoaded: (job: TriageJob) => void;
  onOpenTriageJob: (job: TriageJob) => void;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

const QUICK_FILTER_CHIPS = [
  { label: 'HTTP', filter: 'http' },
  { label: 'DNS', filter: 'dns' },
  {
    label: 'Credentials',
    filter: 'http.authorization || ftp.request.command == "PASS" || telnet',
  },
  { label: 'USB/HID', filter: 'usb.capdata || usbhid.data' },
  { label: 'ICMP', filter: 'icmp || icmpv6' },
  { label: 'TLS SNI', filter: 'tls.handshake.extensions_server_name' },
];

const PROTOCOL_BADGE_CLASS: Record<string, string> = {
  HTTP: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  DNS: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300',
  TLS: 'border-violet-500/40 bg-violet-500/10 text-violet-300',
  TLSv1: 'border-violet-500/40 bg-violet-500/10 text-violet-300',
  'TLSv1.2': 'border-violet-500/40 bg-violet-500/10 text-violet-300',
  'TLSv1.3': 'border-violet-500/40 bg-violet-500/10 text-violet-300',
  TCP: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  UDP: 'border-teal-500/40 bg-teal-500/10 text-teal-300',
  ICMP: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  ICMPv6: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
};

function getTokenAtCursor(value: string, cursorPos: number): { token: string; start: number } {
  const before = value.slice(0, cursorPos);
  const match = before.match(/([a-zA-Z0-9_.]+)$/);
  if (!match || match[1] === undefined) {
    return { token: '', start: cursorPos };
  }
  return {
    token: match[1],
    start: cursorPos - match[1].length,
  };
}

export function PcapInspectorLab({
  activeJob,
  jobs,
  health,
  incomingFileRef,
  incomingFilter,
  onJobLoaded,
  onOpenTriageJob,
  onSendTo,
}: PcapInspectorLabProps) {
  const [selectedJobId, setSelectedJobId] = useState('');
  const [relativePathOverride, setRelativePathOverride] = useState<string | undefined>(undefined);
  const [targetName, setTargetName] = useState('');

  const [displayFilter, setDisplayFilter] = useState('');
  const [searchMode, setSearchMode] = useState<PcapSearchMode>('filter');
  const [searchValue, setSearchValue] = useState('');
  const [offset, setOffset] = useState(0);
  const limit = 500;

  // Autocomplete
  const [suggestions, setSuggestions] = useState<PcapFieldEntry[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(0);
  const [cursorPos, setCursorPos] = useState(0);
  const filterInputRef = useRef<HTMLInputElement | null>(null);

  // Query results
  const [querying, setQuerying] = useState(false);
  const [rows, setRows] = useState<PcapPacketRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [effectiveFilter, setEffectiveFilter] = useState('');
  const [filterError, setFilterError] = useState<string | null>(null);
  const [tsharkMissing, setTsharkMissing] = useState(false);

  // Bottom inspector drawer
  const [bottomOpen, setBottomOpen] = useState(true);
  const [bottomTab, setBottomTab] = useState<'tree' | 'hex' | 'stream' | 'usb-hid'>('tree');
  const [selectedFrame, setSelectedFrame] = useState<number | null>(null);
  const [packetLoading, setPacketLoading] = useState(false);
  const [packetDetail, setPacketDetail] = useState<PcapPacketDetailResponse | null>(null);

  // Follow Stream
  const [streamProto, setStreamProto] = useState<PcapStreamProto>('tcp');
  const [streamIndex, setStreamIndex] = useState<number>(0);
  const [streamFormat, setStreamFormat] = useState<PcapStreamFormat>('ascii');
  const [streamLoading, setStreamLoading] = useState(false);
  const [streamContent, setStreamContent] = useState('');
  const [streamError, setStreamError] = useState<string | null>(null);

  // Export objects
  const [exportProtocol, setExportProtocol] = useState<PcapExportProtocol>('http');
  const [exporting, setExporting] = useState(false);
  const [exportedObjects, setExportedObjects] = useState<TriageArtifact[]>([]);
  const [exportLog, setExportLog] = useState<string | null>(null);
  const [retriagingPath, setRetriagingPath] = useState<string | null>(null);

  const pcapJobs = useMemo(
    () => jobs.filter((j) => j.domainTags.includes('pcap')),
    [jobs],
  );

  const tsharkToolStatus = health?.tools.find((t) => t.name === 'tshark');
  const tsharkReportedMissing = tsharkToolStatus ? !tsharkToolStatus.installed : false;

  useEffect(() => {
    if (incomingFileRef) {
      setSelectedJobId(incomingFileRef.jobId);
      setRelativePathOverride(incomingFileRef.relativePath);
      setTargetName(incomingFileRef.name);
      return;
    }
    if (activeJob && activeJob.identity.domainTags.includes('pcap')) {
      setSelectedJobId(activeJob.jobId);
      setRelativePathOverride(undefined);
      setTargetName(activeJob.identity.sanitizedName);
      return;
    }
    if (!selectedJobId && pcapJobs[0]) {
      setSelectedJobId(pcapJobs[0].jobId);
      setRelativePathOverride(undefined);
      setTargetName(pcapJobs[0].filename);
    } else if (!selectedJobId && activeJob) {
      setSelectedJobId(activeJob.jobId);
      setRelativePathOverride(undefined);
      setTargetName(activeJob.identity.sanitizedName);
    }
  }, [incomingFileRef, activeJob, pcapJobs, selectedJobId]);

  useEffect(() => {
    if (!incomingFilter?.payload) return;
    setDisplayFilter(incomingFilter.payload);
    setSearchMode('filter');
  }, [incomingFilter]);

  const effectiveJobId = selectedJobId || '';

  const runPacketQuery = useCallback(
    async (
      nextOffset: number,
      overrideFilter?: string,
      overrideMode?: PcapSearchMode,
      overrideSearch?: string,
    ) => {
      if (!effectiveJobId) return;
      setQuerying(true);
      setFilterError(null);
      try {
        const res = await queryPcap(effectiveJobId, {
          displayFilter: overrideFilter ?? displayFilter,
          searchMode: overrideMode ?? searchMode,
          searchValue: overrideSearch ?? searchValue,
          limit,
          offset: nextOffset,
          relativePath: relativePathOverride,
        });
        setTsharkMissing(!res.installed);
        setRows(res.rows);
        setTotalCount(res.totalCount);
        setEffectiveFilter(res.effectiveFilter);
        setOffset(res.offset);
        if (res.filterError) {
          setFilterError(res.filterError);
        }
      } catch (err) {
        setFilterError(err instanceof Error ? err.message : 'PCAP query failed');
      } finally {
        setQuerying(false);
      }
    },
    [effectiveJobId, displayFilter, searchMode, searchValue, relativePathOverride],
  );

  // Run initial query whenever target job/file changes
  useEffect(() => {
    if (!effectiveJobId) return;
    setSelectedFrame(null);
    setPacketDetail(null);
    setStreamContent('');
    setExportedObjects([]);
    setExportLog(null);
    void runPacketQuery(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveJobId, relativePathOverride]);

  // Debounced field autocomplete
  useEffect(() => {
    if (!showSuggestions) return;
    const { token } = getTokenAtCursor(displayFilter, cursorPos);
    const timer = window.setTimeout(() => {
      void searchPcapFields(token, 30)
        .then((res) => {
          setSuggestions(res.fields);
          setActiveSuggestionIdx(0);
        })
        .catch(() => {
          setSuggestions([]);
        });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [displayFilter, cursorPos, showSuggestions]);

  function applySuggestion(entry: PcapFieldEntry) {
    const inputEl = filterInputRef.current;
    const pos = inputEl?.selectionStart ?? cursorPos;
    const { start } = getTokenAtCursor(displayFilter, pos);
    const before = displayFilter.slice(0, start);
    const after = displayFilter.slice(pos);
    const next = `${before}${entry.field}${after}`;
    const nextCursor = before.length + entry.field.length;
    setDisplayFilter(next);
    setCursorPos(nextCursor);
    setShowSuggestions(false);
    window.requestAnimationFrame(() => {
      if (filterInputRef.current) {
        filterInputRef.current.focus();
        filterInputRef.current.setSelectionRange(nextCursor, nextCursor);
      }
    });
  }

  async function handleSelectPacket(row: PcapPacketRow) {
    if (!effectiveJobId) return;
    setSelectedFrame(row.frameNumber);
    setBottomOpen(true);
    setPacketLoading(true);

    if (row.tcpStream !== null) {
      setStreamProto(row.protocol === 'HTTP' ? 'http' : 'tcp');
      setStreamIndex(row.tcpStream);
    } else if (row.udpStream !== null) {
      setStreamProto('udp');
      setStreamIndex(row.udpStream);
    }

    try {
      const detail = await fetchPcapPacket(
        effectiveJobId,
        row.frameNumber,
        relativePathOverride,
      );
      setPacketDetail(detail);
    } catch (err) {
      setPacketDetail({
        installed: true,
        frameNumber: row.frameNumber,
        layers: {},
        frameHex: '',
        errorOutput: err instanceof Error ? err.message : 'Failed to load packet details',
      });
    } finally {
      setPacketLoading(false);
    }
  }

  async function handleLoadStream(
    protoOverride?: PcapStreamProto,
    indexOverride?: number,
    formatOverride?: PcapStreamFormat,
  ) {
    if (!effectiveJobId) return;
    setStreamLoading(true);
    setStreamError(null);
    try {
      const res = await fetchPcapStream(effectiveJobId, {
        proto: protoOverride ?? streamProto,
        index: indexOverride ?? streamIndex,
        format: formatOverride ?? streamFormat,
        relativePath: relativePathOverride,
      });
      setStreamContent(res.content);
      if (res.errorOutput) {
        setStreamError(res.errorOutput);
      }
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : 'Failed to follow stream');
    } finally {
      setStreamLoading(false);
    }
  }

  async function handleExportObjects() {
    if (!effectiveJobId) return;
    setExporting(true);
    setExportLog(null);
    try {
      const res = await exportPcapObjects(effectiveJobId, exportProtocol, relativePathOverride);
      setExportedObjects(res.exported);
      setExportLog(res.log);
      if (activeJob && activeJob.jobId === effectiveJobId) {
        onJobLoaded({
          ...activeJob,
          artifacts: res.allArtifacts,
        });
      }
    } catch (err) {
      setExportLog(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  }

  async function handleRetriage(relPath: string) {
    if (!effectiveJobId) return;
    setRetriagingPath(relPath);
    try {
      const newJob = await retriageArtifact(effectiveJobId, relPath);
      onOpenTriageJob(newJob);
    } finally {
      setRetriagingPath(null);
    }
  }

  const formattedPacketHex = useMemo(
    () => (packetDetail?.frameHex ? formatHexAsciiDump(packetDetail.frameHex) : ''),
    [packetDetail],
  );

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-border bg-surface p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
          <div className="flex items-center gap-2">
            <Network className="h-4 w-4 text-accent" />
            <div>
              <h2 className="text-sm font-semibold text-ink">
                Interactive PCAP / Wireshark Inspector
              </h2>
              <p className="text-xs text-muted">
                Filter packets with <code className="font-mono text-ink">tshark</code> display filters, search frame bytes, inspect decoded trees, follow streams, and export objects.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {jobs.length > 0 && (
              <select
                value={effectiveJobId}
                onChange={(e) => {
                  const chosen = jobs.find((j) => j.jobId === e.target.value);
                  setSelectedJobId(e.target.value);
                  setRelativePathOverride(undefined);
                  setTargetName(chosen?.filename ?? '');
                }}
                className="max-w-[230px] rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
              >
                {jobs.map((j) => (
                  <option key={j.jobId} value={j.jobId}>
                    {j.filename} ({j.jobId.slice(0, 8)})
                  </option>
                ))}
              </select>
            )}

            <div className="flex items-center gap-1 rounded border border-border bg-canvas p-0.5">
              <select
                value={exportProtocol}
                onChange={(e) => setExportProtocol(e.target.value as PcapExportProtocol)}
                className="bg-transparent px-2 py-1 font-mono text-xs uppercase text-ink focus:outline-none"
              >
                {(['http', 'smb', 'tftp', 'imf', 'dicom'] as PcapExportProtocol[]).map((p) => (
                  <option key={p} value={p} className="bg-surface">
                    {p}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!effectiveJobId || exporting || tsharkReportedMissing}
                onClick={() => void handleExportObjects()}
                className="tactical-transition inline-flex items-center gap-1 rounded bg-subtle px-2.5 py-1 text-xs font-medium text-ink hover:text-accent disabled:opacity-50"
              >
                {exporting ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <FileArchive className="h-3 w-3 text-accent" />
                )}
                Export Objects
              </button>
            </div>
          </div>
        </div>

        {(tsharkReportedMissing || tsharkMissing) && (
          <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            Binary <code className="font-mono">tshark</code> is not installed on this host. Install Wireshark/tshark (<code className="font-mono">./scripts/setup-vm.sh</code>) to inspect PCAP captures.
          </div>
        )}

        {!effectiveJobId ? (
          <div className="py-8 text-center text-xs text-muted">
            Upload a <code className="font-mono text-ink">.pcap</code> or{' '}
            <code className="font-mono text-ink">.pcapng</code> capture in the{' '}
            <strong className="text-ink">Triage</strong> tab to inspect packets.
          </div>
        ) : (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setShowSuggestions(false);
                void runPacketQuery(0);
              }}
              className="space-y-2"
            >
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[280px] flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                  <input
                    ref={filterInputRef}
                    type="text"
                    value={displayFilter}
                    onFocus={(e) => {
                      setCursorPos(e.currentTarget.selectionStart ?? displayFilter.length);
                      setShowSuggestions(true);
                    }}
                    onBlur={() => {
                      window.setTimeout(() => setShowSuggestions(false), 150);
                    }}
                    onChange={(e) => {
                      setDisplayFilter(e.target.value);
                      setCursorPos(e.target.selectionStart ?? e.target.value.length);
                      setShowSuggestions(true);
                    }}
                    onClick={(e) => {
                      setCursorPos(e.currentTarget.selectionStart ?? 0);
                    }}
                    onKeyDown={(e) => {
                      if (!showSuggestions || suggestions.length === 0) return;
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setActiveSuggestionIdx((i) => (i + 1) % suggestions.length);
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setActiveSuggestionIdx(
                          (i) => (i - 1 + suggestions.length) % suggestions.length,
                        );
                      } else if (e.key === 'Tab') {
                        const chosen = suggestions[activeSuggestionIdx];
                        if (chosen) {
                          e.preventDefault();
                          applySuggestion(chosen);
                        }
                      } else if (e.key === 'Escape') {
                        setShowSuggestions(false);
                      }
                    }}
                    placeholder="Wireshark display filter (e.g. http.request || dns.qry.name)..."
                    className="w-full rounded border border-border bg-canvas py-1.5 pl-8 pr-7 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
                  />
                  {displayFilter && (
                    <button
                      type="button"
                      onClick={() => {
                        setDisplayFilter('');
                        void runPacketQuery(0, '');
                      }}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}

                  {showSuggestions && suggestions.length > 0 && (
                    <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-60 overflow-y-auto rounded border border-border bg-surface shadow-2xl">
                      {suggestions.map((entry, idx) => (
                        <button
                          key={entry.field}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            applySuggestion(entry);
                          }}
                          className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs ${
                            idx === activeSuggestionIdx
                              ? 'bg-subtle text-accent'
                              : 'text-ink hover:bg-subtle/60'
                          }`}
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-semibold">{entry.field}</span>
                            <span className="ml-2 truncate text-[11px] text-muted">
                              {entry.name}
                            </span>
                          </div>
                          <span className="shrink-0 font-mono text-[10px] text-muted">
                            {entry.type}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center rounded border border-border bg-canvas p-0.5 text-[11px]">
                  {(['filter', 'ascii', 'hex', 'regex'] as PcapSearchMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setSearchMode(m)}
                      className={`rounded px-2 py-1 font-mono uppercase ${
                        searchMode === m
                          ? 'bg-accent/20 text-accent'
                          : 'text-muted hover:text-ink'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>

                {searchMode !== 'filter' && (
                  <input
                    type="text"
                    value={searchValue}
                    onChange={(e) => setSearchValue(e.target.value)}
                    placeholder={
                      searchMode === 'hex'
                        ? 'Hex bytes (e.g. 504b0304)'
                        : searchMode === 'regex'
                          ? 'PCRE pattern in frame...'
                          : 'ASCII substring in frame...'
                    }
                    className="min-w-[200px] rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
                  />
                )}

                <button
                  type="submit"
                  disabled={querying}
                  className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                >
                  {querying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Apply'}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted">Quick Filters:</span>
                {QUICK_FILTER_CHIPS.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() => {
                      setDisplayFilter(chip.filter);
                      setSearchMode('filter');
                      void runPacketQuery(0, chip.filter, 'filter', '');
                    }}
                    className="tactical-transition rounded border border-border bg-canvas px-2 py-0.5 font-mono text-[11px] text-muted hover:border-accent/50 hover:text-accent"
                  >
                    {chip.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setDisplayFilter('');
                    setSearchMode('filter');
                    setSearchValue('');
                    void runPacketQuery(0, '', 'filter', '');
                  }}
                  className="rounded border border-border bg-canvas px-2 py-0.5 font-mono text-[11px] text-muted hover:text-ink"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBottomTab('usb-hid');
                    setBottomOpen(true);
                  }}
                  className="tactical-transition rounded border border-accent/50 bg-accent/15 px-2 py-0.5 font-mono text-[11px] font-medium text-accent hover:bg-accent/25"
                >
                  Decode USB HID
                </button>
                {targetName && (
                  <span className="ml-auto font-mono text-[11px] text-muted">
                    Capture: <strong className="text-ink">{targetName}</strong>
                  </span>
                )}
              </div>
            </form>

            {filterError && (
              <div className="flex items-start gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <pre className="whitespace-pre-wrap font-mono text-[11px]">{filterError}</pre>
              </div>
            )}

            {(exportLog || exportedObjects.length > 0) && (
              <div className="rounded border border-border bg-canvas p-3 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-ink">
                    Exported {exportProtocol.toUpperCase()} Objects ({exportedObjects.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setExportLog(null);
                      setExportedObjects([]);
                    }}
                    className="text-[11px] text-muted hover:text-ink"
                  >
                    Dismiss
                  </button>
                </div>
                {exportLog && (
                  <div className="font-mono text-[11px] text-muted">{exportLog}</div>
                )}
                {exportedObjects.length > 0 && (
                  <div className="max-h-40 space-y-1 overflow-y-auto">
                    {exportedObjects.map((obj) => {
                      const busy = retriagingPath === obj.relativePath;
                      return (
                        <div
                          key={obj.relativePath}
                          className="flex items-center justify-between gap-2 rounded border border-border/70 bg-surface px-2.5 py-1 font-mono text-xs"
                        >
                          <span className="truncate text-ink">
                            {obj.name}{' '}
                            <span className="text-[10px] text-muted">
                              ({formatBytes(obj.sizeBytes)})
                            </span>
                          </span>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRetriage(obj.relativePath)}
                              className="inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2 py-0.5 text-[11px] text-accent hover:bg-accent/25 disabled:opacity-50"
                            >
                              {busy ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <RefreshCw className="h-3 w-3" />
                              )}
                              Re-Triage File
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onSendTo('cyberchef', '', obj.name, {
                                  fileRef: buildJobFileRef(
                                    effectiveJobId,
                                    obj.relativePath,
                                    obj.name,
                                  ),
                                })
                              }
                              className="rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-muted hover:text-ink"
                            >
                              CyberChef
                            </button>
                            <button type="button" onClick={() => void downloadArtifact(obj).catch(err => setFilterError(err instanceof Error ? err.message : 'Download failed'))}
                              className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-ink"
                            >
                              <Download className="h-3 w-3" />
                              Save
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="overflow-hidden rounded border border-border bg-canvas">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5 text-[11px] text-muted">
                <span className="font-mono tabular-nums">
                  Showing {rows.length === 0 ? 0 : offset + 1}-{offset + rows.length} of{' '}
                  {totalCount} matching packets
                  {effectiveFilter ? ` | Filter: ${effectiveFilter}` : ''}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={offset === 0 || querying}
                    onClick={() => void runPacketQuery(Math.max(0, offset - limit))}
                    className="inline-flex items-center gap-0.5 rounded border border-border bg-canvas px-2 py-0.5 text-ink disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3 w-3" />
                    Prev
                  </button>
                  <button
                    type="button"
                    disabled={offset + rows.length >= totalCount || querying}
                    onClick={() => void runPacketQuery(offset + limit)}
                    className="inline-flex items-center gap-0.5 rounded border border-border bg-canvas px-2 py-0.5 text-ink disabled:opacity-40"
                  >
                    Next
                    <ChevronRight className="h-3 w-3" />
                  </button>
                </div>
              </div>

              <div className="max-h-[300px] overflow-auto">
                <table className="w-full text-left font-mono text-xs">
                  <thead className="sticky top-0 bg-surface">
                    <tr className="border-b border-border text-[11px] text-muted">
                      <th className="px-2.5 py-1.5">No.</th>
                      <th className="px-2.5 py-1.5">Time</th>
                      <th className="px-2.5 py-1.5">Source</th>
                      <th className="px-2.5 py-1.5">Destination</th>
                      <th className="px-2.5 py-1.5">Protocol</th>
                      <th className="px-2.5 py-1.5">Len</th>
                      <th className="px-2.5 py-1.5">Info</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {rows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-3 py-6 text-center text-muted">
                          {querying ? 'Running tshark query...' : 'No packets matched the active filter.'}
                        </td>
                      </tr>
                    ) : (
                      rows.map((row) => {
                        const selected = selectedFrame === row.frameNumber;
                        const protoClass =
                          PROTOCOL_BADGE_CLASS[row.protocol] ??
                          'border-border bg-surface text-ink';
                        return (
                          <tr
                            key={row.frameNumber}
                            onClick={() => void handleSelectPacket(row)}
                            className={`cursor-pointer transition-colors ${
                              selected ? 'bg-accent/15' : 'hover:bg-subtle/60'
                            }`}
                          >
                            <td className="px-2.5 py-1 tabular-nums text-accent">
                              {row.frameNumber}
                            </td>
                            <td className="px-2.5 py-1 tabular-nums text-muted">
                              {row.timeRelative}
                            </td>
                            <td className="max-w-[160px] truncate px-2.5 py-1 text-ink">
                              {row.src}
                            </td>
                            <td className="max-w-[160px] truncate px-2.5 py-1 text-ink">
                              {row.dst}
                            </td>
                            <td className="px-2.5 py-1">
                              <span
                                className={`rounded border px-1.5 py-0.5 text-[10px] ${protoClass}`}
                              >
                                {row.protocol}
                              </span>
                            </td>
                            <td className="px-2.5 py-1 tabular-nums text-muted">{row.length}</td>
                            <td className="max-w-[360px] truncate px-2.5 py-1 text-ink">
                              {row.info}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="overflow-hidden rounded border border-border bg-canvas">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5">
                <div className="flex items-center gap-1.5">
                  {[
                    { id: 'tree' as const, label: 'Protocol Tree' },
                    { id: 'hex' as const, label: 'Hex / ASCII' },
                    { id: 'stream' as const, label: 'Follow Stream' },
                    { id: 'usb-hid' as const, label: 'USB HID Decoder' },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setBottomTab(tab.id);
                        setBottomOpen(true);
                      }}
                      className={`rounded border px-2.5 py-1 font-mono text-xs ${
                        bottomTab === tab.id
                          ? 'border-accent/60 bg-subtle text-accent'
                          : 'border-transparent text-muted hover:text-ink'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                  {selectedFrame !== null && (
                    <span className="ml-2 font-mono text-[11px] text-muted">
                      Frame #{selectedFrame}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setBottomOpen((o) => !o)}
                  className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-muted hover:text-ink"
                >
                  {bottomOpen ? (
                    <>
                      <ChevronDown className="h-3.5 w-3.5" />
                      Collapse
                    </>
                  ) : (
                    <>
                      <ChevronUp className="h-3.5 w-3.5" />
                      Expand
                    </>
                  )}
                </button>
              </div>

              {bottomOpen && (
                <div className="p-3">
                  {bottomTab === 'tree' && (
                    <div>
                      {packetLoading ? (
                        <div className="flex items-center gap-2 py-4 text-xs text-muted">
                          <Loader2 className="h-4 w-4 animate-spin text-accent" />
                          Decoding packet layers...
                        </div>
                      ) : !packetDetail ? (
                        <p className="py-4 text-xs text-muted">
                          Click any packet row above to inspect its decoded protocol tree.
                        </p>
                      ) : packetDetail.errorOutput ? (
                        <div className="text-xs text-red-300">{packetDetail.errorOutput}</div>
                      ) : (
                        <div className="max-h-72 space-y-1 overflow-auto font-mono text-xs">
                          {Object.entries(packetDetail.layers).map(([key, val]) => (
                            <ProtocolTreeNode key={key} label={key} value={val} defaultOpen />
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {bottomTab === 'hex' && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted">Raw Frame Bytes</span>
                        {packetDetail?.frameHex && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                onSendTo('cyberchef', packetDetail.frameHex, `Frame #${packetDetail.frameNumber} hex`)
                              }
                              className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:text-ink"
                            >
                              <Binary className="h-3 w-3" />
                              CyberChef
                            </button>
                            <CopyButton value={packetDetail.frameHex} label="Copy Hex" />
                          </div>
                        )}
                      </div>
                      {!packetDetail ? (
                        <p className="py-4 text-xs text-muted">
                          Select a packet row above to inspect frame hex & ASCII.
                        </p>
                      ) : (
                        <pre className="max-h-72 overflow-auto rounded border border-border bg-surface p-2.5 font-mono text-xs leading-relaxed text-ink">
                          {formattedPacketHex || '(no raw frame hex available)'}
                        </pre>
                      )}
                    </div>
                  )}

                  {bottomTab === 'stream' && (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            value={streamProto}
                            onChange={(e) => setStreamProto(e.target.value as PcapStreamProto)}
                            className="rounded border border-border bg-surface px-2 py-1 font-mono text-xs uppercase text-ink"
                          >
                            <option value="tcp">TCP</option>
                            <option value="udp">UDP</option>
                            <option value="http">HTTP</option>
                          </select>
                          <label className="flex items-center gap-1.5 text-muted">
                            Stream #
                            <input
                              type="number"
                              min={0}
                              value={streamIndex}
                              onChange={(e) =>
                                setStreamIndex(Math.max(0, Number.parseInt(e.target.value || '0', 10) || 0))
                              }
                              className="w-20 rounded border border-border bg-surface px-2 py-1 font-mono text-xs tabular-nums text-ink"
                            />
                          </label>
                          <div className="flex rounded border border-border bg-surface p-0.5">
                            {(['ascii', 'hex'] as PcapStreamFormat[]).map((fmt) => (
                              <button
                                key={fmt}
                                type="button"
                                onClick={() => setStreamFormat(fmt)}
                                className={`rounded px-2 py-0.5 font-mono text-[11px] uppercase ${
                                  streamFormat === fmt
                                    ? 'bg-accent/20 text-accent'
                                    : 'text-muted hover:text-ink'
                                }`}
                              >
                                {fmt}
                              </button>
                            ))}
                          </div>
                          <button
                            type="button"
                            disabled={streamLoading}
                            onClick={() => void handleLoadStream()}
                            className="inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2.5 py-1 font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                          >
                            {streamLoading ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              'Follow Stream'
                            )}
                          </button>
                        </div>

                        {streamContent && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                onSendTo(
                                  'cyberchef',
                                  streamContent,
                                  `${streamProto.toUpperCase()} stream #${streamIndex}`,
                                )
                              }
                              className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:text-ink"
                            >
                              <Binary className="h-3 w-3" />
                              Send to CyberChef
                            </button>
                            <CopyButton value={streamContent} label="Copy" />
                          </div>
                        )}
                      </div>

                      {streamError && (
                        <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
                          {streamError}
                        </div>
                      )}

                      <pre className="max-h-72 overflow-auto rounded border border-border bg-surface p-3 font-mono text-xs leading-relaxed text-ink">
                        {streamContent ||
                          'Choose TCP/UDP/HTTP and stream index (auto-filled when selecting a packet), then click Follow Stream.'}
                      </pre>
                    </div>
                  )}

                  {bottomTab === 'usb-hid' && (
                    <UsbHidDecoderPanel
                      jobId={effectiveJobId}
                      relativePath={relativePathOverride}
                      onSendTo={(tab, payload, label) => onSendTo(tab, payload, label)}
                    />
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function ProtocolTreeNode({
  label,
  value,
  defaultOpen = false,
}: {
  label: string;
  value: unknown;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);

  if (value === null || value === undefined || typeof value !== 'object') {
    const strVal = String(value ?? '');
    return (
      <div className="flex items-center justify-between gap-2 rounded px-2 py-0.5 hover:bg-subtle/40">
        <div className="min-w-0">
          <span className="text-muted">{label}: </span>
          <span className="break-all text-ink">{strVal}</span>
        </div>
        <CopyButton value={strVal} label="Copy" />
      </div>
    );
  }

  const entries = Array.isArray(value)
    ? value.map((item, idx) => [String(idx), item] as [string, unknown])
    : Object.entries(value as Record<string, unknown>);

  return (
    <div className="rounded border border-border/50 bg-surface/40">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-1.5 px-2 py-1 text-left text-accent hover:bg-subtle/50"
      >
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0" />
        )}
        <span className="font-semibold">{label}</span>
        <span className="text-[10px] text-muted">({entries.length})</span>
      </button>
      {open && (
        <div className="space-y-0.5 border-t border-border/40 pl-4 py-1">
          {entries.map(([k, v]) => (
            <ProtocolTreeNode key={`${label}.${k}`} label={k} value={v} />
          ))}
        </div>
      )}
    </div>
  );
}
