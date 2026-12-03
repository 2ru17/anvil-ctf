import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Database,
  FileText,
  FileUp,
  Flag,
  Loader2,
  Play,
  Search,
  Send,
  ShieldCheck,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';
import { OutputActionBar } from '../OutputActionBar';
import { SubTabEmptyState } from '../SubTabEmptyState';
import {
  buildJobFileRef,
  fetchLocalApi,
  fetchSqliteSchema,
  runSqliteQuery,
  searchSqliteDb,
} from '../../lib/apiClient';
import { formatBytes } from '../../lib/clipboard';
import {
  analyzeLogs,
  type LogAnomalyKind,
} from '../../lib/logAnalyzer';
import type {
  HealthResponse,
  SendToFileRef,
  SendToPayload,
  SendToSubTab,
  SqliteCellValue,
  SqliteQueryResponse,
  SqliteSchemaResponse,
  SqliteSearchResponse,
  TriageJob,
  TriageJobSummary,
  WorkbenchTabId,
} from '../../types/api';

interface DbLogsInspectorLabProps {
  activeJob: TriageJob | null;
  jobs: TriageJobSummary[];
  health: HealthResponse | null;
  incomingPayload: SendToPayload | null;
  incomingFileRef?: SendToFileRef;
  onOpenTriageJob?: (job: TriageJob) => void;
  onJumpToTriage?: () => void;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

const ANOMALY_LABELS: Record<LogAnomalyKind, string> = {
  sqli: 'SQLi',
  lfi: 'LFI / Traversal',
  ssti: 'SSTI',
  cmdi: 'Cmd Injection',
  xss: 'XSS',
  base64_payload: 'Base64 Payload',
  status_spike: '401/403 Spike',
  auth_bruteforce: 'Auth Brute-Force',
  flag_hit: 'Flag Hit',
};

function isLikelySqliteJob(j: TriageJobSummary): boolean {
  const name = j.filename.toLowerCase();
  return (
    j.domainTags.includes('sqlite') ||
    j.detectedMime.toLowerCase().includes('sqlite') ||
    j.magicSignature.toLowerCase().includes('sqlite') ||
    name.endsWith('.sqlite') ||
    name.endsWith('.sqlite3') ||
    name.endsWith('.db')
  );
}

function isLikelyLogJob(j: TriageJobSummary): boolean {
  const name = j.filename.toLowerCase();
  return (
    name.endsWith('.log') ||
    name.endsWith('.txt') ||
    j.domainTags.includes('text')
  );
}

function formatCellText(cell: SqliteCellValue): string {
  if (cell === null) return 'NULL';
  if (typeof cell === 'object' && '__blob' in cell) {
    return `<BLOB ${cell.byteLength}B: ${cell.asciiPreview}>`;
  }
  return String(cell);
}

export function DbLogsInspectorLab({
  activeJob,
  jobs,
  health,
  incomingPayload,
  incomingFileRef,
  onOpenTriageJob,
  onJumpToTriage,
  onSendTo,
}: DbLogsInspectorLabProps) {
  const uid = useId();
  const [subMode, setSubMode] = useState<'sqlite' | 'logs'>('sqlite');

  // SQLite state
  const [selectedSqliteJobId, setSelectedSqliteJobId] = useState('');
  const [sqliteRelPath, setSqliteRelPath] = useState<string | undefined>(undefined);
  const [sqliteTargetLabel, setSqliteTargetLabel] = useState('');
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [schema, setSchema] = useState<SqliteSchemaResponse | null>(null);
  const [selectedTable, setSelectedTable] = useState<string>('');
  const [sqlText, setSqlText] = useState('');
  const [rowCap, setRowCap] = useState(200);
  const [queryRunning, setQueryRunning] = useState(false);
  const [queryResult, setQueryResult] = useState<SqliteQueryResponse | null>(null);
  const [searchMode, setSearchMode] = useState<'flags' | 'keyword' | 'regex'>('keyword');
  const [searchKeyword, setSearchKeyword] = useState('');
  const [searchRunning, setSearchRunning] = useState(false);
  const [searchResult, setSearchResult] = useState<SqliteSearchResponse | null>(null);
  const [sqliteError, setSqliteError] = useState<string | null>(null);
  const [showFreelist, setShowFreelist] = useState(false);

  // Log Analyzer state
  const [rawLogText, setRawLogText] = useState('');
  const [logSourceName, setLogSourceName] = useState('');
  const [selectedLogJobId, setSelectedLogJobId] = useState('');
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [logFilterQuery, setLogFilterQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [ipFilter, setIpFilter] = useState<string>('');
  const [uaFilter, setUaFilter] = useState<string>('');
  const [anomalyFilter, setAnomalyFilter] = useState<'all' | 'any' | LogAnomalyKind>('all');
  const [logPage, setLogPage] = useState(0);
  const logFileRef = useRef<HTMLInputElement | null>(null);

  const pythonTool = health?.tools.find((t) => t.name === 'python3');
  const pythonMissing = pythonTool ? !pythonTool.installed : false;

  const sqliteJobs = useMemo(() => jobs.filter(isLikelySqliteJob), [jobs]);
  const logJobs = useMemo(() => jobs.filter(isLikelyLogJob), [jobs]);

  useEffect(() => {
    if (incomingFileRef) {
      const lowerName = incomingFileRef.name.toLowerCase();
      if (lowerName.endsWith('.log') || lowerName.endsWith('.txt')) {
        setSubMode('logs');
        setSelectedLogJobId(incomingFileRef.jobId);
        void loadLogFromUrl(incomingFileRef.downloadUrl, incomingFileRef.name);
      } else {
        setSubMode('sqlite');
        setSelectedSqliteJobId(incomingFileRef.jobId);
        setSqliteRelPath(incomingFileRef.relativePath);
        setSqliteTargetLabel(incomingFileRef.name);
      }
      return;
    }

    if (incomingPayload?.targetTab === 'forensics' && incomingPayload.subTab === 'db-logs') {
      if (incomingPayload.payload && !incomingPayload.fileRef) {
        setSubMode('logs');
        setRawLogText(incomingPayload.payload);
        setLogSourceName(incomingPayload.label ?? 'Routed payload');
      }
    }
  }, [incomingFileRef, incomingPayload]);

  useEffect(() => {
    if (!selectedSqliteJobId) {
      if (activeJob && (activeJob.identity.domainTags.includes('sqlite') || /\.(sqlite|sqlite3|db)$/i.test(activeJob.identity.sanitizedName))) {
        setSelectedSqliteJobId(activeJob.jobId);
        setSqliteRelPath(undefined);
        setSqliteTargetLabel(activeJob.identity.sanitizedName);
      } else if (sqliteJobs[0]) {
        setSelectedSqliteJobId(sqliteJobs[0].jobId);
        setSqliteRelPath(undefined);
        setSqliteTargetLabel(sqliteJobs[0].filename);
      } else if (activeJob) {
        setSelectedSqliteJobId(activeJob.jobId);
        setSqliteRelPath(undefined);
        setSqliteTargetLabel(activeJob.identity.sanitizedName);
      }
    }

    if (!selectedLogJobId) {
      if (activeJob && (activeJob.identity.domainTags.includes('text') || /\.(log|txt)$/i.test(activeJob.identity.sanitizedName))) {
        setSelectedLogJobId(activeJob.jobId);
      } else if (logJobs[0]) {
        setSelectedLogJobId(logJobs[0].jobId);
      } else if (activeJob) {
        setSelectedLogJobId(activeJob.jobId);
      }
    }
  }, [activeJob, sqliteJobs, logJobs, selectedSqliteJobId, selectedLogJobId]);

  // Auto-switch tab when activeJob changes to SQLite or log if user hasn't typed logs
  useEffect(() => {
    if (!activeJob || incomingFileRef) return;
    const name = activeJob.identity.sanitizedName.toLowerCase();
    if (
      activeJob.identity.domainTags.includes('sqlite') ||
      name.endsWith('.sqlite') ||
      name.endsWith('.sqlite3') ||
      name.endsWith('.db')
    ) {
      setSubMode('sqlite');
      setSelectedSqliteJobId(activeJob.jobId);
      setSqliteRelPath(undefined);
      setSqliteTargetLabel(activeJob.identity.sanitizedName);
    } else if ((name.endsWith('.log') || name.endsWith('.txt')) && !rawLogText) {
      setSubMode('logs');
      setSelectedLogJobId(activeJob.jobId);
    }
  }, [activeJob, incomingFileRef, rawLogText]);

  const effectiveSqliteJobId = selectedSqliteJobId || activeJob?.jobId || '';

  useEffect(() => {
    if (subMode !== 'sqlite' || !effectiveSqliteJobId) return;
    const jobMeta = jobs.find((j) => j.jobId === effectiveSqliteJobId);
    const shouldAutoProbe = Boolean(
      sqliteRelPath || (jobMeta && isLikelySqliteJob(jobMeta)),
    );
    if (!shouldAutoProbe) {
      setSchema(null);
      setQueryResult(null);
      setSearchResult(null);
      return;
    }

    let cancelled = false;
    setSchemaLoading(true);
    setSqliteError(null);
    setQueryResult(null);
    setSearchResult(null);

    void fetchSqliteSchema(effectiveSqliteJobId, sqliteRelPath)
      .then((res) => {
        if (cancelled) return;
        setSchema(res);
        if (res.tables.length > 0 && res.tables[0]) {
          const firstTable = res.tables[0].name;
          setSelectedTable(firstTable);
          setSqlText(`SELECT * FROM "${firstTable.replace(/"/g, '""')}" LIMIT 100;`);
          void runSqliteQuery(effectiveSqliteJobId, {
            table: firstTable,
            limit: rowCap,
            relativePath: sqliteRelPath,
          })
            .then((qRes) => {
              if (!cancelled) setQueryResult(qRes);
            })
            .catch(() => undefined);
        } else {
          setSelectedTable('');
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSchema(null);
          setSqliteError(err instanceof Error ? err.message : 'Failed to load SQLite schema');
        }
      })
      .finally(() => {
        if (!cancelled) setSchemaLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [subMode, effectiveSqliteJobId, sqliteRelPath, jobs, rowCap]);

  async function handleSelectTable(tableName: string) {
    if (!effectiveSqliteJobId) return;
    setSelectedTable(tableName);
    setSqlText(`SELECT * FROM "${tableName.replace(/"/g, '""')}" LIMIT ${rowCap};`);
    setSqliteError(null);
    setQueryRunning(true);
    try {
      const qRes = await runSqliteQuery(effectiveSqliteJobId, {
        table: tableName,
        limit: rowCap,
        relativePath: sqliteRelPath,
      });
      setQueryResult(qRes);
    } catch (err) {
      setSqliteError(err instanceof Error ? err.message : 'Failed to browse table');
    } finally {
      setQueryRunning(false);
    }
  }

  async function handleRunSql(ev: React.FormEvent) {
    ev.preventDefault();
    if (!effectiveSqliteJobId || !sqlText.trim()) return;
    setSqliteError(null);
    setQueryRunning(true);
    try {
      const qRes = await runSqliteQuery(effectiveSqliteJobId, {
        sql: sqlText,
        limit: rowCap,
        relativePath: sqliteRelPath,
      });
      setQueryResult(qRes);
    } catch (err) {
      setSqliteError(err instanceof Error ? err.message : 'Query failed');
    } finally {
      setQueryRunning(false);
    }
  }

  async function handleSqliteSearch(mode: 'flags' | 'keyword' | 'regex') {
    if (!effectiveSqliteJobId) return;
    if (mode !== 'flags' && !searchKeyword.trim()) {
      setSqliteError('Enter a keyword or regex pattern to search.');
      return;
    }
    setSqliteError(null);
    setSearchRunning(true);
    try {
      const res = await searchSqliteDb(effectiveSqliteJobId, {
        mode,
        keyword: mode === 'flags' ? undefined : searchKeyword.trim(),
        maxMatches: 250,
        relativePath: sqliteRelPath,
      });
      setSearchResult(res);
    } catch (err) {
      setSqliteError(err instanceof Error ? err.message : 'Database search failed');
    } finally {
      setSearchRunning(false);
    }
  }

  async function loadLogFromUrl(url: string, label: string) {
    setLogLoading(true);
    setLogError(null);
    try {
      const res = await fetchLocalApi(url);
      if (!res.ok) throw new Error(`Failed to fetch log artifact (${res.status})`);
      const text = await res.text();
      setRawLogText(text);
      setLogSourceName(label);
      setLogPage(0);
    } catch (err) {
      setLogError(err instanceof Error ? err.message : 'Failed to load log file');
    } finally {
      setLogLoading(false);
    }
  }

  async function handleLoadSelectedLogJob() {
    const jobId = selectedLogJobId || activeJob?.jobId;
    if (!jobId) return;
    const summary = jobs.find((j) => j.jobId === jobId);
    const filename = summary?.filename ?? activeJob?.identity.sanitizedName ?? 'artifact.log';
    const relPath =
      activeJob?.jobId === jobId ? activeJob.inputRelativePath : `input/${filename}`;
    const encoded = relPath.split('/').map(encodeURIComponent).join('/');
    await loadLogFromUrl(`/api/triage/${encodeURIComponent(jobId)}/files/${encoded}`, filename);
  }

  async function handleLogFileUpload(file: File | undefined) {
    if (!file) return;
    setLogError(null);
    const text = await file.text();
    setRawLogText(text);
    setLogSourceName(file.name);
    setLogPage(0);
  }

  const logAnalysis = useMemo(() => {
    if (!rawLogText.trim()) return null;
    return analyzeLogs(rawLogText);
  }, [rawLogText]);

  const filteredLogEntries = useMemo(() => {
    if (!logAnalysis) return [];
    const q = logFilterQuery.trim().toLowerCase();
    return logAnalysis.entries.filter((entry) => {
      if (statusFilter !== 'all') {
        if (entry.status === null) return false;
        if (statusFilter.endsWith('xx')) {
          const prefix = Number.parseInt(statusFilter[0] ?? '0', 10);
          if (Math.floor(entry.status / 100) !== prefix) return false;
        } else if (String(entry.status) !== statusFilter) {
          return false;
        }
      }
      if (ipFilter && entry.ip !== ipFilter) return false;
      if (uaFilter && entry.userAgent !== uaFilter) return false;
      if (anomalyFilter === 'any' && entry.anomalies.length === 0) return false;
      if (
        anomalyFilter !== 'all' &&
        anomalyFilter !== 'any' &&
        !entry.anomalies.includes(anomalyFilter)
      ) {
        return false;
      }
      if (q) {
        const hay = `${entry.rawLine} ${entry.decodedBase64Hits.map((h) => h.decoded).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [logAnalysis, statusFilter, ipFilter, uaFilter, anomalyFilter, logFilterQuery]);

  const pageSize = 100;
  const totalPages = Math.max(1, Math.ceil(filteredLogEntries.length / pageSize));
  const pagedLogEntries = filteredLogEntries.slice(logPage * pageSize, (logPage + 1) * pageSize);

  const selectedTableObj = useMemo(
    () => schema?.tables.find((t) => t.name === selectedTable) ?? null,
    [schema, selectedTable],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface p-2">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Database and log tools">
          <button
            type="button"
            role="tab"
            aria-selected={subMode === 'sqlite'}
            onClick={() => setSubMode('sqlite')}
            className={`tactical-transition inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-medium ${
              subMode === 'sqlite'
                ? 'border-accent/60 bg-subtle text-accent'
                : 'border-transparent text-muted hover:border-border hover:text-ink'
            }`}
          >
            <Database className="h-3.5 w-3.5" aria-hidden="true" />
            SQLite Inspector (Read-Only)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subMode === 'logs'}
            onClick={() => setSubMode('logs')}
            className={`tactical-transition inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-medium ${
              subMode === 'logs'
                ? 'border-accent/60 bg-subtle text-accent'
                : 'border-transparent text-muted hover:border-border hover:text-ink'
            }`}
          >
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
            Access &amp; Auth Log Analyzer
          </button>
        </div>

        <span className="inline-flex items-center gap-1 px-2 font-mono text-[10px] text-accent">
          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
          {subMode === 'sqlite' ? 'mode=ro + query_only' : 'client-side log parser'}
        </span>
      </div>

      {subMode === 'sqlite' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
              <div>
                <h2 className="text-sm font-semibold text-ink">
                  Read-Only SQLite 3 Database Forensics
                </h2>
                <p className="text-xs text-muted">
                  Inspect schema, browse tables, scan freelist pages, search all columns for flags, and run strictly read-only <code className="font-mono text-ink">SELECT</code> queries.
                </p>
              </div>

              {jobs.length > 0 && (
                <div className="flex items-center gap-2 text-xs text-muted">
                  <label htmlFor={`${uid}-sqlite-job`}>Target Job:</label>
                  <select
                    id={`${uid}-sqlite-job`}
                    value={effectiveSqliteJobId}
                    onChange={(e) => {
                      const chosen = jobs.find((j) => j.jobId === e.target.value);
                      setSelectedSqliteJobId(e.target.value);
                      setSqliteRelPath(undefined);
                      setSqliteTargetLabel(chosen?.filename ?? '');
                    }}
                    className="max-w-[260px] rounded border border-border bg-canvas px-2.5 py-1 font-mono text-xs text-ink"
                  >
                    {jobs.map((j) => (
                      <option key={j.jobId} value={j.jobId}>
                        {j.filename} ({j.jobId.slice(0, 8)})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {pythonMissing && (
              <div
                role="status"
                className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
              >
                <code className="font-mono">python3</code> is not installed on this host.
              </div>
            )}

            {!effectiveSqliteJobId ? (
              <SubTabEmptyState
                title="No SQLite Database Selected"
                description="Upload a .sqlite, .sqlite3, or .db file in Triage, or load an active job."
                activeJob={activeJob}
                onLoadActiveJob={
                  activeJob
                    ? () => {
                        setSelectedSqliteJobId(activeJob.jobId);
                        setSqliteRelPath(undefined);
                        setSqliteTargetLabel(activeJob.identity.sanitizedName);
                      }
                    : undefined
                }
                onJumpToTriage={onJumpToTriage}
              />
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-canvas px-3 py-2 text-xs">
                  <span className="font-mono text-muted">
                    Database:{' '}
                    <strong className="text-ink">
                      {sqliteTargetLabel || sqliteRelPath || effectiveSqliteJobId}
                    </strong>
                  </span>
                  <button
                    type="button"
                    disabled={schemaLoading}
                    onClick={() => {
                      if (!effectiveSqliteJobId) return;
                      setSchemaLoading(true);
                      setSqliteError(null);
                      void fetchSqliteSchema(effectiveSqliteJobId, sqliteRelPath)
                        .then((res) => setSchema(res))
                        .catch((err) =>
                          setSqliteError(err instanceof Error ? err.message : 'Failed to load schema'),
                        )
                        .finally(() => setSchemaLoading(false));
                    }}
                    className="rounded border border-border bg-surface px-2.5 py-1 text-[11px] text-ink hover:border-accent/50"
                  >
                    {schemaLoading ? 'Loading Schema...' : 'Inspect Schema'}
                  </button>
                </div>

                {sqliteError && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300"
                  >
                    <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{sqliteError}</span>
                  </div>
                )}

                {schema && schema.installed && schema.header && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                      <span className="rounded border border-border bg-canvas px-2 py-1 text-ink">
                        Size: {formatBytes(schema.header.fileSize)}
                      </span>
                      <span className="rounded border border-border bg-canvas px-2 py-1 text-ink">
                        Page: {schema.header.pageSize}B x {schema.header.totalPages}
                      </span>
                      <span className="rounded border border-border bg-canvas px-2 py-1 text-ink">
                        Encoding: {schema.header.textEncoding}
                      </span>
                      <span
                        className={`rounded border px-2 py-1 ${
                          schema.header.totalFreelistPages > 0
                            ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                            : 'border-border bg-canvas text-muted'
                        }`}
                      >
                        Freelist Pages: {schema.header.totalFreelistPages}
                      </span>
                      {schema.freelistSnippets.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowFreelist((v) => !v)}
                          className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-amber-300 hover:bg-amber-500/20"
                        >
                          {showFreelist ? 'Hide' : 'View'} Freelist Strings ({schema.freelistSnippets.length})
                        </button>
                      )}
                    </div>

                    {showFreelist && schema.freelistSnippets.length > 0 && (
                      <div className="rounded border border-amber-500/40 bg-canvas p-3 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-amber-300">
                          <span>Recovered Freelist Printable Strings</span>
                          <OutputActionBar
                            compact
                            value={schema.freelistSnippets.join('\n')}
                            label="SQLite freelist strings"
                            copyLabel="Copy All"
                            onOpenTriageJob={onOpenTriageJob}
                            triageFilename="sqlite-freelist.txt"
                            onSendTo={onSendTo}
                          />
                        </div>
                        <pre className="max-h-40 overflow-auto font-mono text-[11px] text-ink">
                          {schema.freelistSnippets.join('\n')}
                        </pre>
                      </div>
                    )}

                    {/* 1-Click Full-DB Search */}
                    <div className="rounded border border-border bg-canvas p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={searchRunning}
                          onClick={() => void handleSqliteSearch('flags')}
                          className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                        >
                          {searchRunning ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          1-Click Scan All Tables for Flags
                        </button>

                        <div className="flex min-w-[220px] flex-1 items-center gap-1.5">
                          <label htmlFor={`${uid}-db-search`} className="sr-only">
                            Database keyword search
                          </label>
                          <input
                            id={`${uid}-db-search`}
                            type="text"
                            value={searchKeyword}
                            onChange={(e) => setSearchKeyword(e.target.value)}
                            placeholder="Keyword or regex across all tables & freelist..."
                            className="min-w-0 flex-1 rounded border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-ink"
                          />
                          <label htmlFor={`${uid}-db-search-mode`} className="sr-only">
                            Search mode
                          </label>
                          <select
                            id={`${uid}-db-search-mode`}
                            value={searchMode}
                            onChange={(e) =>
                              setSearchMode(e.target.value as 'keyword' | 'regex')
                            }
                            className="rounded border border-border bg-surface px-2 py-1.5 font-mono text-xs text-ink"
                          >
                            <option value="keyword">Keyword</option>
                            <option value="regex">Regex</option>
                          </select>
                          <button
                            type="button"
                            disabled={searchRunning}
                            onClick={() => void handleSqliteSearch(searchMode)}
                            className="inline-flex items-center gap-1 rounded border border-border bg-surface px-3 py-1.5 text-xs text-ink hover:border-accent/50"
                          >
                            <Search className="h-3.5 w-3.5" aria-hidden="true" />
                            Search DB
                          </button>
                        </div>
                      </div>

                      {searchResult && (
                        <div className="space-y-1.5 border-t border-border/70 pt-2">
                          <div className="text-[11px] font-mono text-muted">
                            Scanned {searchResult.tablesScanned} table(s); found{' '}
                            <strong className="text-accent">{searchResult.matchCount}</strong> match(es)
                            {searchResult.truncated ? ' (capped)' : ''}.
                          </div>
                          {searchResult.matches.length > 0 && (
                            <div className="max-h-56 space-y-1 overflow-y-auto pr-1">
                              {searchResult.matches.map((hit, idx) => (
                                <div
                                  key={`${hit.table}-${hit.rowId}-${idx}`}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-surface px-2.5 py-1.5 font-mono text-xs"
                                >
                                  <div className="min-w-0 flex-1">
                                    <span className="text-accent">
                                      {hit.table}.{hit.column}
                                    </span>{' '}
                                    <span className="text-muted">(#{hit.rowId}):</span>{' '}
                                    <span className="break-all text-ink">{hit.value}</span>
                                  </div>
                                  <div className="flex shrink-0 items-center gap-1">
                                    <CopyButton value={hit.value} label="Copy" />
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onSendTo('crypto', hit.value, `${hit.table}.${hit.column}`, {
                                          subTab: 'onion',
                                        })
                                      }
                                      className="rounded border border-border bg-canvas px-1.5 py-0.5 text-[10px] text-muted hover:text-accent"
                                    >
                                      Onion
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Table Browser + Schema + Read-Only SELECT Runner */}
                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-4">
                      <div className="space-y-2 rounded border border-border bg-canvas p-3 lg:col-span-1">
                        <div className="text-xs font-semibold uppercase tracking-wider text-muted">
                          Tables &amp; Views ({schema.tables.length})
                        </div>
                        {schema.tables.length === 0 ? (
                          <p className="text-xs text-muted">No user tables found.</p>
                        ) : (
                          <div className="max-h-72 space-y-1 overflow-y-auto">
                            {schema.tables.map((t) => (
                              <button
                                key={t.name}
                                type="button"
                                onClick={() => void handleSelectTable(t.name)}
                                className={`flex w-full items-center justify-between rounded border px-2 py-1.5 text-left font-mono text-xs ${
                                  selectedTable === t.name
                                    ? 'border-accent/60 bg-subtle text-accent'
                                    : 'border-border/70 bg-surface text-ink hover:border-accent/40'
                                }`}
                              >
                                <span className="truncate">{t.name}</span>
                                <span className="ml-2 shrink-0 text-[10px] text-muted">
                                  {t.rowCount}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="space-y-3 lg:col-span-3">
                        {selectedTableObj && (
                          <div className="rounded border border-border bg-canvas p-3 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="font-mono font-semibold text-ink">
                                Schema: {selectedTableObj.name} ({selectedTableObj.columns.length} cols)
                              </span>
                              {selectedTableObj.sql && (
                                <CopyButton value={selectedTableObj.sql} label="Copy DDL" />
                              )}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {selectedTableObj.columns.map((col) => (
                                <span
                                  key={col.name}
                                  className="rounded border border-border bg-surface px-2 py-0.5 font-mono text-[11px]"
                                >
                                  <span className={col.pk ? 'text-accent' : 'text-ink'}>
                                    {col.name}
                                  </span>{' '}
                                  <span className="text-muted">
                                    {col.type || 'ANY'}
                                    {col.pk ? ' PK' : ''}
                                  </span>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        <form
                          onSubmit={(ev) => void handleRunSql(ev)}
                          className="rounded border border-border bg-canvas p-3 space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label htmlFor={`${uid}-sql-editor`} className="text-xs font-semibold text-ink">
                              Read-Only SELECT Runner
                            </label>
                            <div className="flex items-center gap-2">
                              <label htmlFor={`${uid}-row-cap`} className="text-xs text-muted">
                                Row Cap:
                              </label>
                              <select
                                id={`${uid}-row-cap`}
                                value={rowCap}
                                onChange={(e) => setRowCap(Number.parseInt(e.target.value, 10))}
                                className="rounded border border-border bg-surface px-2 py-0.5 font-mono text-xs text-ink"
                              >
                                <option value={100}>100</option>
                                <option value={200}>200</option>
                                <option value={500}>500</option>
                                <option value={1000}>1000</option>
                              </select>
                              <button
                                type="submit"
                                disabled={queryRunning}
                                className="tactical-transition inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-3 py-1 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                              >
                                {queryRunning ? (
                                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Play className="h-3 w-3" aria-hidden="true" />
                                )}
                                Run SELECT
                              </button>
                            </div>
                          </div>
                          <textarea
                            id={`${uid}-sql-editor`}
                            rows={3}
                            value={sqlText}
                            onChange={(e) => setSqlText(e.target.value)}
                            placeholder="SELECT * FROM users LIMIT 100;"
                            className="w-full rounded border border-border bg-surface p-2 font-mono text-xs text-ink focus:border-accent/60 focus:outline-none"
                          />
                        </form>

                        {queryResult && (
                          <div className="rounded border border-border bg-canvas p-3 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="font-mono text-muted">
                                {queryResult.rowCount} row(s) returned
                                {queryResult.truncated ? ` (capped at ${queryResult.limit})` : ''}
                                {queryResult.durationMs !== undefined
                                  ? ` in ${queryResult.durationMs}ms`
                                  : ''}
                              </span>
                              <CopyButton
                                value={JSON.stringify(
                                  { columns: queryResult.columns, rows: queryResult.rows },
                                  null,
                                  2,
                                )}
                                label="Copy JSON"
                              />
                            </div>
                            <div className="max-h-96 overflow-auto rounded border border-border">
                              <table className="w-full text-left font-mono text-xs">
                                <thead className="sticky top-0 bg-surface">
                                  <tr className="border-b border-border text-[11px] text-muted">
                                    {queryResult.columns.map((col, idx) => (
                                      <th key={`${col}-${idx}`} className="px-2.5 py-1.5">
                                        {col}
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-border/50">
                                  {queryResult.rows.map((row, rIdx) => (
                                    <tr key={rIdx} className="hover:bg-subtle/40">
                                      {row.map((cell, cIdx) => {
                                        const text = formatCellText(cell);
                                        return (
                                          <td
                                            key={cIdx}
                                            className={`max-w-xs truncate px-2.5 py-1.5 ${
                                              cell === null
                                                ? 'italic text-muted'
                                                : typeof cell === 'object' && '__blob' in cell
                                                  ? 'text-amber-300'
                                                  : 'text-ink'
                                            }`}
                                            title={text}
                                          >
                                            {text}
                                          </td>
                                        );
                                      })}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {subMode === 'logs' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
              <div>
                <h2 className="text-sm font-semibold text-ink">
                  Access &amp; Auth Log Forensics Analyzer
                </h2>
                <p className="text-xs text-muted">
                  Parses Nginx/Apache Combined/Common logs and Linux auth/syslog files with instant IP, status, User-Agent, and attack-pattern filters.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={logFileRef}
                  type="file"
                  className="hidden"
                  onChange={(e) => {
                    void handleLogFileUpload(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => logFileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded border border-border bg-canvas px-2.5 py-1 text-xs text-ink hover:border-accent/50"
                >
                  <FileUp className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  Load Log File
                </button>
                {jobs.length > 0 && (
                  <div className="flex items-center gap-1.5">
                    <label htmlFor={`${uid}-log-job`} className="sr-only">
                      Job log file
                    </label>
                    <select
                      id={`${uid}-log-job`}
                      value={selectedLogJobId}
                      onChange={(e) => setSelectedLogJobId(e.target.value)}
                      className="max-w-[200px] rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
                    >
                      {jobs.map((j) => (
                        <option key={j.jobId} value={j.jobId}>
                          {j.filename} ({j.jobId.slice(0, 8)})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={logLoading}
                      onClick={() => void handleLoadSelectedLogJob()}
                      className="rounded border border-accent/50 bg-accent/15 px-2.5 py-1 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                    >
                      {logLoading ? 'Loading...' : 'Load Job'}
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-[11px] text-muted">
                <label htmlFor={`${uid}-log-paste`}>
                  Raw Log Buffer {logSourceName ? `(${logSourceName})` : ''}
                </label>
                {rawLogText && (
                  <button
                    type="button"
                    onClick={() => {
                      setRawLogText('');
                      setLogSourceName('');
                    }}
                    className="text-amber-300 hover:underline"
                  >
                    Clear Logs
                  </button>
                )}
              </div>
              <textarea
                id={`${uid}-log-paste`}
                rows={4}
                value={rawLogText}
                onChange={(e) => {
                  setRawLogText(e.target.value);
                  setLogPage(0);
                }}
                placeholder="Paste Nginx/Apache access.log or Linux auth.log lines here, or load a file above..."
                className="w-full rounded border border-border bg-canvas p-2.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
              />
            </div>

            {!rawLogText.trim() && (
              <SubTabEmptyState
                title="No Log Buffer Loaded"
                description="Drop or select a .log file, load the active triage job, or paste raw log lines above."
                activeJob={activeJob}
                onLoadActiveJob={
                  activeJob
                    ? () => {
                        const ref = buildJobFileRef(
                          activeJob.jobId,
                          activeJob.inputRelativePath,
                          activeJob.identity.sanitizedName,
                        );
                        setSelectedLogJobId(activeJob.jobId);
                        void loadLogFromUrl(ref.downloadUrl, activeJob.identity.sanitizedName);
                      }
                    : undefined
                }
                onSelectLocalFile={() => logFileRef.current?.click()}
                onDropFile={(file) => void handleLogFileUpload(file)}
                onJumpToTriage={onJumpToTriage}
                loadLocalLabel="Load Log File"
              />
            )}

            {logError && (
              <div
                role="alert"
                className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300"
              >
                {logError}
              </div>
            )}
          </div>

          {logAnalysis && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded border border-border bg-surface p-3">
                  <div className="text-[11px] text-muted">Lines Parsed</div>
                  <div className="mt-1 font-mono text-base font-semibold text-ink">
                    {logAnalysis.parsedLines}
                    {logAnalysis.truncated ? ' (capped)' : ''}
                  </div>
                </div>
                <div className="rounded border border-border bg-surface p-3">
                  <div className="text-[11px] text-muted">Unique Source IPs</div>
                  <div className="mt-1 font-mono text-base font-semibold text-ink">
                    {logAnalysis.topIps.length}
                  </div>
                </div>
                <div className="rounded border border-border bg-surface p-3">
                  <div className="text-[11px] text-muted">Flagged Lines</div>
                  <div className="mt-1 font-mono text-base font-semibold text-amber-300">
                    {logAnalysis.entries.filter((e) => e.anomalies.length > 0).length}
                  </div>
                </div>
                <div className="rounded border border-border bg-surface p-3">
                  <div className="text-[11px] text-muted">Spike Alerts</div>
                  <div className="mt-1 font-mono text-base font-semibold text-red-300">
                    {logAnalysis.spikeAlerts.length}
                  </div>
                </div>
              </div>

              {logAnalysis.spikeAlerts.length > 0 && (
                <div className="space-y-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                    <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                    Detected Spike / Brute-Force Alerts
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {logAnalysis.spikeAlerts.map((alert, idx) => (
                      <button
                        key={`${alert.kind}-${alert.ip}-${idx}`}
                        type="button"
                        onClick={() => {
                          setIpFilter(alert.ip);
                          setLogPage(0);
                        }}
                        className="rounded border border-amber-500/40 bg-canvas px-2.5 py-1 font-mono text-[11px] text-amber-200 hover:border-accent"
                      >
                        {alert.detail}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Top IPs & Top User Agents */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-lg border border-border bg-surface p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-muted">
                    <span>Top Source IPs (click to filter)</span>
                    {ipFilter && (
                      <button
                        type="button"
                        onClick={() => {
                          setIpFilter('');
                          setLogPage(0);
                        }}
                        className="text-accent hover:underline"
                      >
                        Clear IP ({ipFilter})
                      </button>
                    )}
                  </div>
                  <div className="max-h-40 space-y-1 overflow-y-auto">
                    {logAnalysis.topIps.map((item) => (
                      <button
                        key={item.ip}
                        type="button"
                        onClick={() => {
                          setIpFilter(ipFilter === item.ip ? '' : item.ip);
                          setLogPage(0);
                        }}
                        className={`flex w-full items-center justify-between rounded border px-2.5 py-1 font-mono text-xs ${
                          ipFilter === item.ip
                            ? 'border-accent/60 bg-subtle text-accent'
                            : 'border-border/60 bg-canvas text-ink hover:border-accent/40'
                        }`}
                      >
                        <span>{item.ip}</span>
                        <span className="text-[11px] text-muted">
                          {item.count} reqs
                          {item.error4xxCount > 0 ? ` | ${item.error4xxCount} 4xx` : ''}
                          {item.authFailCount > 0 ? ` | ${item.authFailCount} auth-fail` : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-surface p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-muted">
                    <span>Top User Agents (click to filter)</span>
                    {uaFilter && (
                      <button
                        type="button"
                        onClick={() => {
                          setUaFilter('');
                          setLogPage(0);
                        }}
                        className="text-accent hover:underline"
                      >
                        Clear UA
                      </button>
                    )}
                  </div>
                  <div className="max-h-40 space-y-1 overflow-y-auto">
                    {logAnalysis.topUserAgents.length === 0 ? (
                      <p className="text-xs text-muted">No User-Agent strings parsed.</p>
                    ) : (
                      logAnalysis.topUserAgents.map((ua) => (
                        <button
                          key={ua.userAgent}
                          type="button"
                          onClick={() => {
                            setUaFilter(uaFilter === ua.userAgent ? '' : ua.userAgent);
                            setLogPage(0);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded border px-2.5 py-1 text-left font-mono text-xs ${
                            uaFilter === ua.userAgent
                              ? 'border-accent/60 bg-subtle text-accent'
                              : 'border-border/60 bg-canvas text-ink hover:border-accent/40'
                          }`}
                        >
                          <span className="truncate">{ua.userAgent}</span>
                          <span className="shrink-0 text-[11px] text-muted">{ua.count}</span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </div>

              {/* Filter Bar */}
              <div className="rounded-lg border border-border bg-surface p-3 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[200px] flex-1">
                    <label htmlFor={`${uid}-log-search`} className="sr-only">
                      Filter log lines
                    </label>
                    <Search
                      className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
                      aria-hidden="true"
                    />
                    <input
                      id={`${uid}-log-search`}
                      type="text"
                      value={logFilterQuery}
                      onChange={(e) => {
                        setLogFilterQuery(e.target.value);
                        setLogPage(0);
                      }}
                      placeholder="Filter path, message, IP, decoded Base64..."
                      className="w-full rounded border border-border bg-canvas py-1.5 pl-8 pr-3 font-mono text-xs text-ink"
                    />
                  </div>

                  <div className="flex flex-wrap gap-1">
                    {['all', '2xx', '3xx', '4xx', '5xx', '401', '403'].map((code) => (
                      <button
                        key={code}
                        type="button"
                        onClick={() => {
                          setStatusFilter(code);
                          setLogPage(0);
                        }}
                        className={`rounded border px-2 py-1 font-mono text-[11px] ${
                          statusFilter === code
                            ? 'border-accent/60 bg-accent/15 text-accent'
                            : 'border-border bg-canvas text-muted hover:text-ink'
                        }`}
                      >
                        {code === 'all' ? 'All HTTP' : code}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setAnomalyFilter('all');
                      setLogPage(0);
                    }}
                    className={`rounded border px-2 py-0.5 font-mono text-[11px] ${
                      anomalyFilter === 'all'
                        ? 'border-accent/60 bg-accent/15 text-accent'
                        : 'border-border bg-canvas text-muted'
                    }`}
                  >
                    All Lines ({logAnalysis.parsedLines})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAnomalyFilter('any');
                      setLogPage(0);
                    }}
                    className={`rounded border px-2 py-0.5 font-mono text-[11px] ${
                      anomalyFilter === 'any'
                        ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
                        : 'border-border bg-canvas text-muted'
                    }`}
                  >
                    Any Anomaly ({logAnalysis.entries.filter((e) => e.anomalies.length > 0).length})
                  </button>
                  {(Object.keys(ANOMALY_LABELS) as LogAnomalyKind[]).map((kind) => {
                    const count = logAnalysis.anomalyCounts[kind];
                    if (count === 0) return null;
                    return (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => {
                          setAnomalyFilter(anomalyFilter === kind ? 'all' : kind);
                          setLogPage(0);
                        }}
                        className={`rounded border px-2 py-0.5 font-mono text-[11px] ${
                          anomalyFilter === kind
                            ? 'border-red-500/60 bg-red-500/15 text-red-200'
                            : 'border-border bg-canvas text-ink hover:border-amber-500/50'
                        }`}
                      >
                        {ANOMALY_LABELS[kind]} ({count})
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Entries Table */}
              <div className="rounded-lg border border-border bg-surface p-3 space-y-2">
                <div className="flex items-center justify-between text-xs text-muted">
                  <span className="font-mono">
                    Showing {pagedLogEntries.length} of {filteredLogEntries.length} matching lines
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={logPage === 0}
                      onClick={() => setLogPage((p) => Math.max(0, p - 1))}
                      className="rounded border border-border bg-canvas px-2 py-0.5 text-ink disabled:opacity-40"
                    >
                      Prev
                    </button>
                    <span className="font-mono">
                      {logPage + 1}/{totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={logPage + 1 >= totalPages}
                      onClick={() => setLogPage((p) => Math.min(totalPages - 1, p + 1))}
                      className="rounded border border-border bg-canvas px-2 py-0.5 text-ink disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>

                <div className="max-h-[420px] space-y-1.5 overflow-y-auto pr-1">
                  {pagedLogEntries.map((entry) => (
                    <div
                      key={entry.lineNumber}
                      className={`rounded border p-2 font-mono text-xs ${
                        entry.anomalies.length > 0
                          ? 'border-amber-500/40 bg-amber-500/5'
                          : 'border-border/70 bg-canvas'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-muted">L{entry.lineNumber}</span>
                          {entry.ip && (
                            <span className="rounded bg-subtle px-1.5 py-0.5 text-accent">
                              {entry.ip}
                            </span>
                          )}
                          {entry.status !== null && (
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] ${
                                entry.status >= 400
                                  ? 'bg-red-500/15 text-red-300'
                                  : 'bg-accent/15 text-accent'
                              }`}
                            >
                              {entry.status}
                            </span>
                          )}
                          {entry.method && (
                            <span className="text-[11px] text-muted">{entry.method}</span>
                          )}
                          {entry.anomalies.map((anom, i) => (
                            <span
                              key={`${anom}-${i}`}
                              className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] text-red-200"
                            >
                              {ANOMALY_LABELS[anom]}
                            </span>
                          ))}
                        </div>
                        <CopyButton value={entry.rawLine} label="Copy" />
                      </div>
                      <div className="mt-1 break-all text-[11px] text-ink">
                        {entry.path ?? entry.rawLine}
                      </div>
                      {entry.decodedBase64Hits.length > 0 && (
                        <div className="mt-1.5 space-y-1 border-t border-border/50 pt-1">
                          {entry.decodedBase64Hits.map((b64, idx) => (
                            <div
                              key={idx}
                              className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                            >
                              <span className="break-all text-accent">
                                Base64 decoded: {b64.decoded}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  onSendTo('crypto', b64.token, `Log L${entry.lineNumber} Base64`, {
                                    subTab: 'onion',
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 text-[10px] text-muted hover:text-accent"
                              >
                                <Send className="h-2.5 w-2.5" aria-hidden="true" />
                                Onion
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
