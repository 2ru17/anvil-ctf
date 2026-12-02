import { downloadArtifact } from '../../lib/artifacts';
import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FolderArchive,
  KeyRound,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';
import {
  buildJobFileRef,
  extractArchiveLayer,
  retriageArtifact,
} from '../../lib/apiClient';
import { formatBytes } from '../../lib/clipboard';
import type {
  ArchiveExtractResponse,
  SendToFileRef,
  SendToSubTab,
  TriageJob,
  TriageJobSummary,
  WorkbenchTabId,
} from '../../types/api';

interface ArchiveLayerProbeProps {
  activeJob: TriageJob | null;
  jobs: TriageJobSummary[];
  incomingFileRef?: SendToFileRef;
  onJobLoaded: (job: TriageJob) => void;
  onOpenTriageJob: (job: TriageJob) => void;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

export function ArchiveLayerProbe({
  activeJob,
  jobs,
  incomingFileRef,
  onJobLoaded,
  onOpenTriageJob,
  onSendTo,
}: ArchiveLayerProbeProps) {
  const [selectedJobId, setSelectedJobId] = useState<string>('');
  const [relativePathOverride, setRelativePathOverride] = useState<string | undefined>(undefined);
  const [targetName, setTargetName] = useState<string>('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [autoTriageFirst, setAutoTriageFirst] = useState(true);
  const [extracting, setExtracting] = useState(false);
  const [retriagingPath, setRetriagingPath] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<ArchiveExtractResponse | null>(null);

  const archiveJobs = jobs.filter((j) => j.domainTags.includes('archive'));

  useEffect(() => {
    if (incomingFileRef) {
      setSelectedJobId(incomingFileRef.jobId);
      setRelativePathOverride(incomingFileRef.relativePath);
      setTargetName(incomingFileRef.name);
      setResult(null);
      setErrorMsg(null);
      return;
    }
    if (activeJob && activeJob.identity.domainTags.includes('archive')) {
      setSelectedJobId(activeJob.jobId);
      setRelativePathOverride(undefined);
      setTargetName(activeJob.identity.sanitizedName);
      setResult(null);
      return;
    }
    if (!selectedJobId && archiveJobs[0]) {
      setSelectedJobId(archiveJobs[0].jobId);
      setRelativePathOverride(undefined);
      setTargetName(archiveJobs[0].filename);
    } else if (activeJob && !selectedJobId) {
      setSelectedJobId(activeJob.jobId);
      setRelativePathOverride(undefined);
      setTargetName(activeJob.identity.sanitizedName);
    }
  }, [incomingFileRef, activeJob, archiveJobs, selectedJobId]);

  const effectiveJobId = selectedJobId || activeJob?.jobId || '';
  const archiveListCheck =
    activeJob && activeJob.jobId === effectiveJobId && !relativePathOverride
      ? activeJob.checks.find((c) => c.id === 'archive-list') ?? null
      : null;

  async function handleExtract(e: React.FormEvent) {
    e.preventDefault();
    if (!effectiveJobId) return;
    setErrorMsg(null);
    setExtracting(true);
    try {
      const res = await extractArchiveLayer(effectiveJobId, {
        password,
        relativePath: relativePathOverride,
      });
      setResult(res);

      if (activeJob && activeJob.jobId === effectiveJobId) {
        onJobLoaded({
          ...activeJob,
          artifacts: res.allArtifacts,
          carveHistory: [
            ...activeJob.carveHistory,
            {
              ranAt: new Date().toISOString(),
              methodsUsed: [res.tool],
              logs: [res.log],
            },
          ],
        });
      }

      if (autoTriageFirst && res.success && res.extractedFiles.length > 0) {
        const first = res.extractedFiles[0];
        if (first) {
          const newJob = await retriageArtifact(effectiveJobId, first.relativePath);
          onOpenTriageJob(newJob);
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Archive extraction failed');
    } finally {
      setExtracting(false);
    }
  }

  async function handleRetriage(relPath: string) {
    if (!effectiveJobId) return;
    setErrorMsg(null);
    setRetriagingPath(relPath);
    try {
      const newJob = await retriageArtifact(effectiveJobId, relPath);
      onOpenTriageJob(newJob);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Re-triage failed');
    } finally {
      setRetriagingPath(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <FolderArchive className="h-4 w-4 text-accent" />
            <div>
              <h2 className="text-sm font-semibold text-ink">Archive Layer Probe</h2>
              <p className="text-xs text-muted">
                Unpack <code className="font-mono text-ink">.zip</code>, <code className="font-mono text-ink">.rar</code>, or{' '}
                <code className="font-mono text-ink">.7z</code> layers using an optional single password via safe <code className="font-mono text-ink">execFile</code> wrappers.
              </p>
            </div>
          </div>

          {jobs.length > 0 && (
            <label className="flex items-center gap-2 text-xs text-muted">
              Target Job:
              <select
                value={effectiveJobId}
                onChange={(e) => {
                  const chosen = jobs.find((j) => j.jobId === e.target.value);
                  setSelectedJobId(e.target.value);
                  setRelativePathOverride(undefined);
                  setTargetName(chosen?.filename ?? '');
                  setResult(null);
                }}
                className="max-w-[260px] rounded border border-border bg-canvas px-2.5 py-1 font-mono text-xs text-ink"
              >
                {jobs.map((j) => (
                  <option key={j.jobId} value={j.jobId}>
                    {j.filename} ({j.jobId.slice(0, 8)})
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {!effectiveJobId ? (
          <div className="py-8 text-center text-xs text-muted">
            Upload a <code className="font-mono text-ink">.zip</code>, <code className="font-mono text-ink">.rar</code>, or{' '}
            <code className="font-mono text-ink">.7z</code> artifact in the <strong className="text-ink">Triage</strong> tab first.
          </div>
        ) : (
          <>
            <form onSubmit={(e) => void handleExtract(e)} className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-canvas px-3 py-2 text-xs">
                <span className="font-mono text-muted">
                  Target:{' '}
                  <strong className="text-ink">
                    {targetName || relativePathOverride || effectiveJobId}
                  </strong>
                </span>
                {relativePathOverride && (
                  <span className="font-mono text-[11px] text-accent">
                    {relativePathOverride}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[240px] flex-1">
                  <KeyRound className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Archive password (leave empty for unencrypted)"
                    className="w-full rounded border border-border bg-canvas py-1.5 pl-8 pr-8 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    title={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
                  >
                    {showPassword ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={extracting}
                  className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                >
                  {extracting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FolderArchive className="h-3.5 w-3.5" />
                  )}
                  {extracting ? 'Extracting...' : 'Extract Inner Layer'}
                </button>
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={autoTriageFirst}
                  onChange={(e) => setAutoTriageFirst(e.target.checked)}
                  className="accent-accent"
                />
                Auto-triage first extracted file upon success
              </label>
            </form>

            {errorMsg && (
              <div className="flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            {result && (
              <div className="space-y-3 border-t border-border pt-3">
                {!result.installed && (
                  <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    Neither <code className="font-mono">7z</code> nor <code className="font-mono">unrar</code> is installed on this host.
                  </div>
                )}

                {result.installed && result.wrongPassword && (
                  <div className="flex items-center gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                    <span>Extraction failed: incorrect password or encrypted header mismatch.</span>
                  </div>
                )}

                {result.installed && result.success && (
                  <div className="flex items-center gap-2 rounded border border-accent/40 bg-accent/10 px-3 py-2 text-xs text-accent">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>
                      Extracted {result.extractedFiles.length} file(s) using {result.tool}.
                    </span>
                  </div>
                )}

                <pre className="max-h-44 overflow-auto rounded border border-border bg-canvas p-2.5 font-mono text-[11px] text-muted">
                  {result.log}
                </pre>

                {result.extractedFiles.length > 0 && (
                  <div className="overflow-x-auto rounded border border-border bg-canvas">
                    <table className="w-full text-left font-mono text-xs">
                      <thead>
                        <tr className="border-b border-border bg-surface text-[11px] text-muted">
                          <th className="px-3 py-1.5">Extracted File</th>
                          <th className="px-3 py-1.5">Size</th>
                          <th className="px-3 py-1.5 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {result.extractedFiles.map((file) => {
                          const busy = retriagingPath === file.relativePath;
                          return (
                            <tr key={file.relativePath} className="hover:bg-subtle/40">
                              <td className="px-3 py-1.5 text-ink">{file.relativePath}</td>
                              <td className="px-3 py-1.5 tabular-nums text-muted">
                                {formatBytes(file.sizeBytes)}
                              </td>
                              <td className="px-3 py-1.5">
                                <div className="flex flex-wrap items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleRetriage(file.relativePath)}
                                    className="inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2 py-0.5 text-[11px] text-accent hover:bg-accent/25 disabled:opacity-50"
                                  >
                                    {busy ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <RefreshCw className="h-3 w-3" />
                                    )}
                                    Re-Triage
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onSendTo('cyberchef', '', file.name, {
                                        fileRef: buildJobFileRef(
                                          effectiveJobId,
                                          file.relativePath,
                                          file.name,
                                        ),
                                      })
                                    }
                                    className="rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:text-ink"
                                  >
                                    CyberChef
                                  </button>
                                  <button type="button" onClick={() => void downloadArtifact(file).catch(err => setErrorMsg(err instanceof Error ? err.message : 'Download failed'))}
                                    className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-ink hover:border-accent/50"
                                  >
                                    <Download className="h-3 w-3" />
                                    Save
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {archiveListCheck && (
              <div className="space-y-1.5 border-t border-border pt-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono font-semibold text-ink">
                    Archive Entry Listing ({archiveListCheck.tool})
                  </span>
                  <CopyButton
                    value={archiveListCheck.output || archiveListCheck.errorOutput || ''}
                    label="Copy"
                  />
                </div>
                <pre className="max-h-60 overflow-auto rounded border border-border bg-canvas p-3 font-mono text-[11px] leading-relaxed text-ink">
                  {archiveListCheck.output || archiveListCheck.errorOutput || '(no listing output)'}
                </pre>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
