import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  FileCode2,
  FileText,
  Loader2,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';
import { SubTabEmptyState } from '../SubTabEmptyState';
import {
  detachPdfAttachment,
  extractOfficeEntry,
  inspectOfficeDoc,
  inspectPdfDoc,
  viewOfficeEntry,
} from '../../lib/apiClient';
import { formatBytes } from '../../lib/clipboard';
import type {
  OfficeInspectResponse,
  PdfInspectResponse,
  SendToFileRef,
  TriageJob,
  TriageJobSummary,
} from '../../types/api';

interface DocumentInspectorLabProps {
  activeJob: TriageJob | null;
  jobs: TriageJobSummary[];
  incomingFileRef?: SendToFileRef;
  onOpenTriageJob: (job: TriageJob) => void;
  onJumpToTriage?: () => void;
}

export function DocumentInspectorLab({
  activeJob,
  jobs,
  incomingFileRef,
  onOpenTriageJob,
  onJumpToTriage,
}: DocumentInspectorLabProps) {
  const [selectedJobId, setSelectedJobId] = useState('');
  const [relativePathOverride, setRelativePathOverride] = useState<string | undefined>(undefined);
  const [targetName, setTargetName] = useState('');
  const [docMode, setDocMode] = useState<'office' | 'pdf'>('pdf');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [officeData, setOfficeData] = useState<OfficeInspectResponse | null>(null);
  const [selectedXmlEntry, setSelectedXmlEntry] = useState<{
    entryPath: string;
    content: string;
  } | null>(null);
  const [pdfData, setPdfData] = useState<PdfInspectResponse | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const effectiveJobId = selectedJobId || activeJob?.jobId || '';

  const detectMode = (name: string): 'office' | 'pdf' =>
    /\.(docx|xlsx|pptx|odt)$/i.test(name) ? 'office' : 'pdf';

  const runInspect = useCallback(
    async (jobId: string, mode: 'office' | 'pdf', relPath?: string) => {
      if (!jobId) return;
      setLoading(true);
      setErrorMsg(null);
      setSelectedXmlEntry(null);
      try {
        if (mode === 'office') {
          setPdfData(null);
          const res = await inspectOfficeDoc(jobId, relPath);
          setOfficeData(res);
        } else {
          setOfficeData(null);
          const res = await inspectPdfDoc(jobId, relPath);
          setPdfData(res);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Document inspection failed');
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (incomingFileRef) {
      const m = detectMode(incomingFileRef.name);
      setSelectedJobId(incomingFileRef.jobId);
      setRelativePathOverride(incomingFileRef.relativePath);
      setTargetName(incomingFileRef.name);
      setDocMode(m);
      void runInspect(incomingFileRef.jobId, m, incomingFileRef.relativePath);
      return;
    }
    if (activeJob && activeJob.identity.domainTags.includes('document')) {
      const m = detectMode(activeJob.identity.sanitizedName);
      setSelectedJobId(activeJob.jobId);
      setRelativePathOverride(undefined);
      setTargetName(activeJob.identity.sanitizedName);
      setDocMode(m);
      void runInspect(activeJob.jobId, m, activeJob.inputRelativePath);
    } else if (activeJob && !selectedJobId) {
      setSelectedJobId(activeJob.jobId);
      setRelativePathOverride(undefined);
      setTargetName(activeJob.identity.sanitizedName);
      setDocMode(detectMode(activeJob.identity.sanitizedName));
    }
  }, [incomingFileRef, activeJob, selectedJobId, runInspect]);

  async function handleViewXml(entryPath: string) {
    if (!effectiveJobId) return;
    setBusyKey(`view:${entryPath}`);
    setErrorMsg(null);
    try {
      const res = await viewOfficeEntry(effectiveJobId, entryPath, relativePathOverride);
      setSelectedXmlEntry({ entryPath: res.entryPath, content: res.content });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to read XML entry');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleExtractOfficeEntry(entryPath: string) {
    if (!effectiveJobId) return;
    setBusyKey(`extract:${entryPath}`);
    setErrorMsg(null);
    try {
      const res = await extractOfficeEntry(effectiveJobId, entryPath, relativePathOverride);
      if (res.job) onOpenTriageJob(res.job);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to extract embedded entry');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDetachPdf(index: number, name: string) {
    if (!effectiveJobId) return;
    setBusyKey(`pdf:${index}`);
    setErrorMsg(null);
    try {
      const res = await detachPdfAttachment(effectiveJobId, {
        index,
        outputName: name,
        relativePath: relativePathOverride,
      });
      if (!res.installed) {
        setErrorMsg(res.error || 'pdfdetach is not installed.');
        return;
      }
      if (res.job) onOpenTriageJob(res.job);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to detach PDF attachment');
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-accent" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-ink">
                Office (.docx / .xlsx / .pptx / .odt) &amp; PDF Deep Inspector
              </h2>
              <p className="text-xs text-muted">
                Parses Office XML comments, tracked changes, metadata, media, and static VBA macro strings without execution, plus PDF metadata, text, <code className="font-mono text-ink">/FlateDecode</code> streams, and attachments.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {jobs.length > 0 && (
              <select
                aria-label="Target job for document inspection"
                value={effectiveJobId}
                onChange={(e) => {
                  const chosen = jobs.find((j) => j.jobId === e.target.value);
                  const nextName = chosen?.filename ?? '';
                  const m = detectMode(nextName);
                  setSelectedJobId(e.target.value);
                  setRelativePathOverride(undefined);
                  setTargetName(nextName);
                  setDocMode(m);
                }}
                className="max-w-[220px] rounded border border-border bg-canvas px-2.5 py-1 font-mono text-xs text-ink"
              >
                {jobs.map((j) => (
                  <option key={j.jobId} value={j.jobId}>
                    {j.filename} ({j.jobId.slice(0, 8)})
                  </option>
                ))}
              </select>
            )}
            <div className="flex rounded border border-border bg-canvas p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setDocMode('pdf')}
                className={`rounded px-2.5 py-1 font-mono ${
                  docMode === 'pdf' ? 'bg-accent/15 text-accent' : 'text-muted'
                }`}
              >
                PDF
              </button>
              <button
                type="button"
                onClick={() => setDocMode('office')}
                className={`rounded px-2.5 py-1 font-mono ${
                  docMode === 'office' ? 'bg-accent/15 text-accent' : 'text-muted'
                }`}
              >
                Office / ODT
              </button>
            </div>
            <button
              type="button"
              disabled={!effectiveJobId || loading}
              onClick={() => void runInspect(effectiveJobId, docMode, relativePathOverride)}
              className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Inspect {docMode === 'pdf' ? 'PDF' : 'Office'}
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {!effectiveJobId && (
          <SubTabEmptyState
            title="No Document Selected"
            description="Upload a .pdf, .docx, .xlsx, .pptx, or .odt file in Triage, or load an active job."
            activeJob={activeJob}
            onLoadActiveJob={
              activeJob
                ? () => {
                    const m = detectMode(activeJob.identity.sanitizedName);
                    setSelectedJobId(activeJob.jobId);
                    setRelativePathOverride(undefined);
                    setTargetName(activeJob.identity.sanitizedName);
                    setDocMode(m);
                    void runInspect(activeJob.jobId, m, activeJob.inputRelativePath);
                  }
                : undefined
            }
            onJumpToTriage={onJumpToTriage}
          />
        )}

        {officeData && (
          <div className="space-y-4">
            {!officeData.installed ? (
              <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                {officeData.error}
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2 rounded border border-border bg-canvas px-3 py-2 font-mono text-xs">
                  <span className="font-semibold text-ink">{targetName || officeData.relativePath}</span>
                  <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] uppercase text-accent">
                    {officeData.format}
                  </span>
                  <span className="text-muted">{officeData.entryCount ?? 0} entries</span>
                </div>

                {officeData.metadata && Object.keys(officeData.metadata).length > 0 && (
                  <div className="rounded border border-border bg-canvas p-3 space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                      Core &amp; Custom Metadata
                    </h3>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 font-mono text-xs">
                      {Object.entries(officeData.metadata).map(([k, v]) => (
                        <div key={k} className="flex justify-between gap-2 rounded bg-surface px-2.5 py-1">
                          <span className="text-accent">{k}</span>
                          <span className="truncate text-ink">{v}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {((officeData.comments?.length ?? 0) > 0 ||
                  (officeData.trackedChanges?.length ?? 0) > 0) && (
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <div className="rounded border border-border bg-canvas p-3 space-y-2">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                        <MessageSquare className="h-3.5 w-3.5 text-accent" />
                        Comments ({officeData.comments?.length ?? 0})
                      </div>
                      <div className="max-h-48 space-y-1.5 overflow-auto font-mono text-xs">
                        {(officeData.comments ?? []).map((c, idx) => (
                          <div key={idx} className="rounded bg-surface p-2">
                            <div className="text-[10px] text-accent">
                              {c.author || 'anon'} {c.date ? `(${c.date})` : ''} - {c.source}
                            </div>
                            <div className="mt-0.5 text-ink">{c.text}</div>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="rounded border border-border bg-canvas p-3 space-y-2">
                      <div className="text-xs font-semibold text-ink">
                        Tracked Changes &amp; Hidden Runs ({officeData.trackedChanges?.length ?? 0})
                      </div>
                      <div className="max-h-48 space-y-1.5 overflow-auto font-mono text-xs">
                        {(officeData.trackedChanges ?? []).map((tc, idx) => (
                          <div key={idx} className="rounded bg-surface p-2">
                            <div className="text-[10px] uppercase text-amber-300">
                              {tc.type} {tc.author ? `by ${tc.author}` : ''}
                            </div>
                            <div className="mt-0.5 text-ink">{tc.text}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {officeData.macros && officeData.macros.length > 0 && (
                  <div className="rounded border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
                      <ShieldAlert className="h-4 w-4 text-amber-400" />
                      Static VBA Macro Strings Extracted (Never Executed)
                    </div>
                    {officeData.macros.map((macro) => (
                      <div key={macro.entryPath} className="space-y-1.5 rounded border border-border bg-canvas p-2.5 font-mono text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-accent">{macro.entryPath} ({formatBytes(macro.sizeBytes)})</span>
                          {macro.suspiciousKeywords.length > 0 && (
                            <span className="text-[10px] text-amber-300">
                              Flags: {macro.suspiciousKeywords.join(', ')}
                            </span>
                          )}
                        </div>
                        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-[11px] text-ink">
                          {[...macro.decompressedSnippets, ...macro.strings].join('\n') || '(no printable strings)'}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <div className="rounded border border-border bg-canvas p-3 space-y-2">
                    <div className="text-xs font-semibold text-ink">
                      Archive XML &amp; Media Tree ({officeData.entries?.length ?? 0})
                    </div>
                    <div className="max-h-72 space-y-1 overflow-auto font-mono text-xs">
                      {(officeData.entries ?? []).map((entry) => (
                        <div
                          key={entry.path}
                          className="flex items-center justify-between gap-2 rounded bg-surface px-2 py-1"
                        >
                          <span className="min-w-0 flex-1 truncate text-ink">
                            <span className="mr-1.5 rounded bg-subtle px-1 text-[10px] text-accent">
                              {entry.category}
                            </span>
                            {entry.path}
                          </span>
                          <div className="flex shrink-0 items-center gap-1">
                            {(entry.category === 'xml' ||
                              entry.category === 'metadata' ||
                              entry.category === 'comments') && (
                              <button
                                type="button"
                                disabled={busyKey === `view:${entry.path}`}
                                onClick={() => void handleViewXml(entry.path)}
                                className="rounded border border-border bg-canvas px-1.5 py-0.5 text-[10px] text-ink hover:border-accent/50"
                              >
                                View XML
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busyKey === `extract:${entry.path}`}
                              onClick={() => void handleExtractOfficeEntry(entry.path)}
                              className="rounded border border-accent/50 bg-accent/15 px-1.5 py-0.5 text-[10px] text-accent hover:bg-accent/25"
                            >
                              Triage
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded border border-border bg-canvas p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs font-semibold text-ink">
                      <span className="inline-flex items-center gap-1.5">
                        <FileCode2 className="h-3.5 w-3.5 text-accent" />
                        {selectedXmlEntry ? selectedXmlEntry.entryPath : 'Document Text Preview'}
                      </span>
                      <CopyButton
                        value={selectedXmlEntry ? selectedXmlEntry.content : officeData.textPreview ?? ''}
                        label="Copy"
                      />
                    </div>
                    <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-ink">
                      {(selectedXmlEntry ? selectedXmlEntry.content : officeData.textPreview) || '(empty)'}
                    </pre>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {pdfData && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-canvas px-3 py-2 text-xs">
              <span className="font-mono font-semibold text-ink">
                {targetName || pdfData.relativePath} ({pdfData.streams.objectCount} objects)
              </span>
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                {Object.entries(pdfData.tools).map(([tool, installed]) => (
                  <span
                    key={tool}
                    className={`rounded border px-1.5 py-0.5 ${
                      installed
                        ? 'border-accent/40 bg-accent/10 text-accent'
                        : 'border-border bg-surface text-amber-300'
                    }`}
                  >
                    {tool}: {installed ? 'ok' : 'missing'}
                  </span>
                ))}
              </div>
            </div>

            {pdfData.streams.suspiciousKeys.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <span className="font-semibold">PDF Keyword Hits:</span>
                {pdfData.streams.suspiciousKeys.map((hit) => (
                  <span key={hit.key} className="rounded bg-canvas px-1.5 py-0.5 font-mono text-[11px] text-amber-300">
                    {hit.key} x{hit.count}
                  </span>
                ))}
              </div>
            )}

            {pdfData.streams.trailingAfterEofBytes > 0 && (
              <div className="rounded border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
                <div className="font-semibold text-amber-300">
                  Trailing bytes after %%EOF: {pdfData.streams.trailingAfterEofBytes} bytes
                </div>
                <pre className="mt-1 max-h-24 overflow-auto font-mono text-[11px] text-ink">
                  {pdfData.streams.trailingPreview}
                </pre>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded border border-border bg-canvas p-3 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-ink">
                  <span>PDF Metadata (pdfinfo)</span>
                  {pdfData.metadata && <CopyButton value={pdfData.metadata} label="Copy" />}
                </div>
                <pre className="max-h-56 overflow-auto font-mono text-[11px] text-ink">
                  {pdfData.tools.pdfinfo
                    ? pdfData.metadata || '(no metadata)'
                    : 'pdfinfo not installed (install poppler-utils / poppler).'}
                </pre>
              </div>

              <div className="rounded border border-border bg-canvas p-3 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-ink">
                  <span>Extracted Text (pdftotext)</span>
                  {pdfData.text && <CopyButton value={pdfData.text} label="Copy" />}
                </div>
                <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-ink">
                  {pdfData.tools.pdftotext
                    ? pdfData.text || '(no text layer)'
                    : 'pdftotext not installed (install poppler-utils / poppler).'}
                </pre>
              </div>
            </div>

            {pdfData.attachments.length > 0 && (
              <div className="rounded border border-border bg-canvas p-3 space-y-2">
                <div className="text-xs font-semibold text-ink">
                  Embedded Attachments via pdfdetach ({pdfData.attachments.length})
                </div>
                <div className="space-y-1">
                  {pdfData.attachments.map((att) => (
                    <div
                      key={`${att.index}-${att.name}`}
                      className="flex items-center justify-between gap-2 rounded bg-surface px-3 py-1.5 font-mono text-xs"
                    >
                      <span className="text-ink">
                        #{att.index}: {att.name}
                      </span>
                      <button
                        type="button"
                        disabled={busyKey === `pdf:${att.index}`}
                        onClick={() => void handleDetachPdf(att.index, att.name)}
                        className="rounded border border-accent/50 bg-accent/15 px-2 py-0.5 text-[10px] text-accent hover:bg-accent/25"
                      >
                        Extract &amp; Re-Triage
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {pdfData.streams.flateStreams.length > 0 && (
              <div className="rounded border border-border bg-canvas p-3 space-y-2">
                <div className="text-xs font-semibold text-ink">
                  Inflated /FlateDecode Streams ({pdfData.streams.flateStreams.length})
                </div>
                <div className="max-h-72 space-y-2 overflow-auto">
                  {pdfData.streams.flateStreams.map((st) => (
                    <div key={st.index} className="rounded border border-border bg-surface p-2 font-mono text-[11px]">
                      <div className="mb-1 flex items-center justify-between text-muted">
                        <span className="text-accent">{st.objectHeader}</span>
                        <span>
                          {st.compressedBytes}B -&gt; {st.decompressedBytes}B
                        </span>
                      </div>
                      <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all text-ink">
                        {st.preview}
                      </pre>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {pdfData.qpdfOutput && (
              <div className="rounded border border-border bg-canvas p-3 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-ink">
                  <span>qpdf Decompressed Object Stream {pdfData.qpdfTruncated ? '(truncated)' : ''}</span>
                  <CopyButton value={pdfData.qpdfOutput} label="Copy" />
                </div>
                <pre className="max-h-64 overflow-auto font-mono text-[11px] text-ink">
                  {pdfData.qpdfOutput}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
