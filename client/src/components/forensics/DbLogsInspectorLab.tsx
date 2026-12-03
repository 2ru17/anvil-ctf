import { useEffect, useId, useMemo, useState } from 'react';
import {
  AlertCircle,
  Database,
  Flag,
  Loader2,
  Play,
  Search,
  Send,
  ShieldCheck,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';
import {
  fetchSqliteSchema,
  runSqliteQuery,
  searchSqliteDb,
} from '../../lib/apiClient';
import { formatBytes } from '../../lib/clipboard';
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
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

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
  incomingFileRef,
  onSendTo,
}: DbLogsInspectorLabProps) {
  const uid = useId();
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

  const pythonTool = health?.tools.find((t) => t.name === 'python3');
  const pythonMissing = pythonTool ? !pythonTool.installed : false;
  const sqliteJobs = useMemo(() => jobs.filter(isLikelySqliteJob), [jobs]);

  useEffect(() => {
    if (incomingFileRef) {
      setSelectedSqliteJobId(incomingFileRef.jobId);
      setSqliteRelPath(incomingFileRef.relativePath);
      setSqliteTargetLabel(incomingFileRef.name);
    }
  }, [incomingFileRef]);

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
  }, [activeJob, sqliteJobs, selectedSqliteJobId]);

  const effectiveSqliteJobId = selectedSqliteJobId || activeJob?.jobId || '';

  useEffect(() => {
    if (!effectiveSqliteJobId) return;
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
  }, [effectiveSqliteJobId, sqliteRelPath, jobs, rowCap]);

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

  const selectedTableObj = useMemo(
    () => schema?.tables.find((t) => t.name === selectedTable) ?? null,
    [schema, selectedTable],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface p-2">
        <div className="inline-flex items-center gap-1.5 px-2 text-xs font-medium text-accent">
          <Database className="h-3.5 w-3.5" aria-hidden="true" />
          SQLite Inspector (Read-Only)
        </div>
        <span className="inline-flex items-center gap-1 px-2 font-mono text-[10px] text-accent">
          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
          mode=ro + query_only
        </span>
      </div>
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
              <p className="py-6 text-center text-xs text-muted">
                Upload a <code className="font-mono text-ink">.sqlite</code>,{' '}
                <code className="font-mono text-ink">.sqlite3</code>, or{' '}
                <code className="font-mono text-ink">.db</code> file in the Triage tab first.
              </p>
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
                        <div className="flex items-center justify-between text-xs text-amber-300">
                          <span>Recovered Freelist Printable Strings</span>
                          <CopyButton value={schema.freelistSnippets.join('\n')} label="Copy All" />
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
    </div>
  );
}
