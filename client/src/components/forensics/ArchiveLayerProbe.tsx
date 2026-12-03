import { useEffect, useId, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileImage,
  FolderArchive,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';
import { SubTabEmptyState } from '../SubTabEmptyState';
import { downloadArtifact } from '../../lib/artifacts';
import {
  buildJobFileRef,
  extractArchiveLayer,
  fetchJobWordlist,
  probeArchivePasswords,
  probeSteghide,
  retriageArtifact,
} from '../../lib/apiClient';
import { formatBytes } from '../../lib/clipboard';
import type {
  ArchiveExtractResponse,
  ArchiveProbeResponse,
  HealthResponse,
  JobWordlistResponse,
  SendToFileRef,
  SendToSubTab,
  SteghideProbeResponse,
  TriageArtifact,
  TriageJob,
  TriageJobSummary,
  WorkbenchTabId,
} from '../../types/api';

interface ArchiveLayerProbeProps {
  activeJob: TriageJob | null;
  jobs: TriageJobSummary[];
  health: HealthResponse | null;
  incomingFileRef?: SendToFileRef;
  incomingLabel?: string;
  onJobLoaded: (job: TriageJob) => void;
  onOpenTriageJob: (job: TriageJob) => void;
  onJumpToTriage?: () => void;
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
  health,
  incomingFileRef,
  incomingLabel,
  onJobLoaded,
  onOpenTriageJob,
  onJumpToTriage,
  onSendTo,
}: ArchiveLayerProbeProps) {
  const uid = useId();
  const steghideSectionRef = useRef<HTMLDivElement | null>(null);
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

  // Wordlist probe state (shared options)
  const [useJobWordlist, setUseJobWordlist] = useState(true);
  const [includeMini, setIncludeMini] = useState(true);
  const [maxAttempts, setMaxAttempts] = useState(250);
  const [customPasswordsRaw, setCustomPasswordsRaw] = useState('');
  const [wordlistPreview, setWordlistPreview] = useState<JobWordlistResponse | null>(null);
  const [probingArchive, setProbingArchive] = useState(false);
  const [archiveProbeResult, setArchiveProbeResult] = useState<ArchiveProbeResponse | null>(null);

  // Steghide probe state
  const [stegoPassword, setStegoPassword] = useState('');
  const [stegoUseJobWordlist, setStegoUseJobWordlist] = useState(true);
  const [probingSteghide, setProbingSteghide] = useState(false);
  const [steghideResult, setSteghideResult] = useState<SteghideProbeResponse | null>(null);

  const archiveJobs = jobs.filter((j) => j.domainTags.includes('archive'));
  const steghideTool = health?.tools.find((t) => t.name === 'steghide');
  const steghideMissing = steghideTool ? !steghideTool.installed : false;

  useEffect(() => {
    if (incomingFileRef) {
      setSelectedJobId(incomingFileRef.jobId);
      setRelativePathOverride(incomingFileRef.relativePath);
      setTargetName(incomingFileRef.name);
      setResult(null);
      setArchiveProbeResult(null);
      setSteghideResult(null);
      setErrorMsg(null);
      return;
    }
    if (activeJob && activeJob.identity.domainTags.includes('archive')) {
      setSelectedJobId(activeJob.jobId);
      setRelativePathOverride(undefined);
      setTargetName(activeJob.identity.sanitizedName);
      setResult(null);
      setArchiveProbeResult(null);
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

  useEffect(() => {
    if (incomingLabel?.toLowerCase().includes('steghide')) {
      window.setTimeout(() => {
        steghideSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 60);
    }
  }, [incomingLabel, incomingFileRef]);

  const effectiveJobId = selectedJobId || activeJob?.jobId || '';
  const archiveListCheck =
    activeJob && activeJob.jobId === effectiveJobId && !relativePathOverride
      ? activeJob.checks.find((c) => c.id === 'archive-list') ?? null
      : null;

  function parseCustomPasswords(): string[] {
    return customPasswordsRaw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 200);
  }

  function syncJobArtifacts(allArtifacts: TriageArtifact[], method: string, log: string) {
    if (activeJob && activeJob.jobId === effectiveJobId) {
      onJobLoaded({
        ...activeJob,
        artifacts: allArtifacts,
        carveHistory: [
          ...activeJob.carveHistory,
          {
            ranAt: new Date().toISOString(),
            methodsUsed: [method],
            logs: [log],
          },
        ],
      });
    }
  }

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
      syncJobArtifacts(res.allArtifacts, res.tool, res.log);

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

  async function handlePreviewWordlist() {
    if (!effectiveJobId) return;
    setErrorMsg(null);
    try {
      const wl = await fetchJobWordlist(effectiveJobId, {
        includeMini,
        includePermutations: true,
        maxCandidates: maxAttempts,
      });
      setWordlistPreview(wl);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to build job-seeded wordlist');
    }
  }

  async function handleProbeArchive() {
    if (!effectiveJobId) return;
    setErrorMsg(null);
    setProbingArchive(true);
    try {
      const res = await probeArchivePasswords(effectiveJobId, {
        relativePath: relativePathOverride,
        useJobWordlist,
        includeMini,
        customPasswords: parseCustomPasswords(),
        maxAttempts,
      });
      setArchiveProbeResult(res);
      if (res.found) {
        if (res.matchedPassword !== null) setPassword(res.matchedPassword);
        syncJobArtifacts(res.allArtifacts, `${res.tool}-probe`, res.log);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Archive wordlist probe failed');
    } finally {
      setProbingArchive(false);
    }
  }

  async function handleSteghideProbe(mode: 'single' | 'wordlist') {
    if (!effectiveJobId) return;
    setErrorMsg(null);
    setProbingSteghide(true);
    try {
      const res = await probeSteghide(effectiveJobId, {
        relativePath: relativePathOverride,
        mode,
        password: stegoPassword,
        useJobWordlist: stegoUseJobWordlist,
        includeMini,
        customPasswords: parseCustomPasswords(),
        maxAttempts,
      });
      setSteghideResult(res);
      if (res.found) {
        if (res.matchedPassword !== null) setStegoPassword(res.matchedPassword);
        syncJobArtifacts(res.allArtifacts, 'steghide', res.log);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Steghide probe failed');
    } finally {
      setProbingSteghide(false);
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

  function renderArtifactRows(files: TriageArtifact[]) {
    if (files.length === 0) return null;
    return (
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
            {files.map((file) => {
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
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <RefreshCw className="h-3 w-3" aria-hidden="true" />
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
                      <button
                        type="button"
                        onClick={() =>
                          void downloadArtifact(file).catch((err) =>
                            setErrorMsg(err instanceof Error ? err.message : 'Download failed'),
                          )
                        }
                        className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-ink hover:border-accent/50"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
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
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <FolderArchive className="h-4 w-4 text-accent" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-ink">
                Archive Layer &amp; Steghide Probe
              </h2>
              <p className="text-xs text-muted">
                Unpack <code className="font-mono text-ink">.zip</code>, <code className="font-mono text-ink">.rar</code>,{' '}
                <code className="font-mono text-ink">.7z</code> layers or extract <code className="font-mono text-ink">steghide</code> payloads using manual passphrases or a job-seeded wordlist.
              </p>
            </div>
          </div>

          {jobs.length > 0 && (
            <div className="flex items-center gap-2 text-xs text-muted">
              <label htmlFor={`${uid}-job-select`}>Target Job:</label>
              <select
                id={`${uid}-job-select`}
                value={effectiveJobId}
                onChange={(e) => {
                  const chosen = jobs.find((j) => j.jobId === e.target.value);
                  setSelectedJobId(e.target.value);
                  setRelativePathOverride(undefined);
                  setTargetName(chosen?.filename ?? '');
                  setResult(null);
                  setArchiveProbeResult(null);
                  setSteghideResult(null);
                  setWordlistPreview(null);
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

        {!effectiveJobId ? (
          <SubTabEmptyState
            title="No Archive or Steghide Carrier Selected"
            description="Upload a ZIP, RAR, 7z, or JPEG/BMP/WAV carrier in Triage, or load an active job."
            activeJob={activeJob}
            onLoadActiveJob={
              activeJob
                ? () => {
                    setSelectedJobId(activeJob.jobId);
                    setRelativePathOverride(undefined);
                    setTargetName(activeJob.identity.sanitizedName);
                  }
                : undefined
            }
            onJumpToTriage={onJumpToTriage}
          />
        ) : (
          <>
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

            <form onSubmit={(e) => void handleExtract(e)} className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[240px] flex-1">
                  <label htmlFor={`${uid}-archive-pw`} className="sr-only">
                    Archive password
                  </label>
                  <KeyRound
                    className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
                    aria-hidden="true"
                  />
                  <input
                    id={`${uid}-archive-pw`}
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Archive password (leave empty for unencrypted)"
                    className="w-full rounded border border-border bg-canvas py-1.5 pl-8 pr-8 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((s) => !s)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
                  >
                    {showPassword ? (
                      <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={extracting}
                  className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                >
                  {extracting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <FolderArchive className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {extracting ? 'Extracting...' : 'Extract Inner Layer'}
                </button>
              </div>

              <label htmlFor={`${uid}-auto-triage`} className="inline-flex items-center gap-2 text-xs text-muted">
                <input
                  id={`${uid}-auto-triage`}
                  type="checkbox"
                  checked={autoTriageFirst}
                  onChange={(e) => setAutoTriageFirst(e.target.checked)}
                  className="accent-accent"
                />
                Auto-triage first extracted file upon success
              </label>
            </form>

            {errorMsg && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300"
              >
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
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
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                    <span>Extraction failed: incorrect password or encrypted header mismatch.</span>
                  </div>
                )}

                {result.installed && result.success && (
                  <div className="flex items-center gap-2 rounded border border-accent/40 bg-accent/10 px-3 py-2 text-xs text-accent">
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      Extracted {result.extractedFiles.length} file(s) using {result.tool}.
                    </span>
                  </div>
                )}

                <pre className="max-h-44 overflow-auto rounded border border-border bg-canvas p-2.5 font-mono text-[11px] text-muted">
                  {result.log}
                </pre>

                {renderArtifactRows(result.extractedFiles)}
              </div>
            )}

            {/* Archive Job-Seeded Wordlist Probe */}
            <div className="space-y-3 rounded border border-border bg-canvas/70 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2">
                <div>
                  <h3 className="text-xs font-semibold text-ink">
                    Archive Wordlist Probe (7z / unrar)
                  </h3>
                  <p className="text-[11px] text-muted">
                    Harvests tokens from EXIF metadata, strings, and filename stems, merged optionally with the bundled CTF wordlist.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handlePreviewWordlist()}
                    className="rounded border border-border bg-surface px-2.5 py-1 text-[11px] text-ink hover:border-accent/50"
                  >
                    Preview Seeded Tokens
                  </button>
                  <button
                    type="button"
                    disabled={probingArchive}
                    onClick={() => void handleProbeArchive()}
                    className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                  >
                    {probingArchive ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Search className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {probingArchive ? 'Probing...' : 'Probe Archive Passwords'}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-xs">
                <label htmlFor={`${uid}-use-job-wl`} className="inline-flex items-center gap-2 text-ink">
                  <input
                    id={`${uid}-use-job-wl`}
                    type="checkbox"
                    checked={useJobWordlist}
                    onChange={(e) => setUseJobWordlist(e.target.checked)}
                    className="accent-accent"
                  />
                  Use Job-Seeded Wordlist
                </label>

                <label htmlFor={`${uid}-include-mini`} className="inline-flex items-center gap-2 text-muted">
                  <input
                    id={`${uid}-include-mini`}
                    type="checkbox"
                    checked={includeMini}
                    onChange={(e) => setIncludeMini(e.target.checked)}
                    className="accent-accent"
                  />
                  Include Bundled CTF Mini Wordlist
                </label>

                <div className="flex items-center gap-1.5 text-muted">
                  <label htmlFor={`${uid}-max-attempts`}>Max Attempts:</label>
                  <input
                    id={`${uid}-max-attempts`}
                    type="number"
                    min={10}
                    max={600}
                    value={maxAttempts}
                    onChange={(e) =>
                      setMaxAttempts(
                        Math.min(600, Math.max(10, Number.parseInt(e.target.value, 10) || 250)),
                      )
                    }
                    className="w-20 rounded border border-border bg-canvas px-2 py-0.5 font-mono text-xs text-ink"
                  />
                </div>
              </div>

              <div>
                <label htmlFor={`${uid}-custom-pws`} className="mb-1 block text-[11px] text-muted">
                  Additional Custom Passwords (optional, one per line)
                </label>
                <textarea
                  id={`${uid}-custom-pws`}
                  rows={2}
                  value={customPasswordsRaw}
                  onChange={(e) => setCustomPasswordsRaw(e.target.value)}
                  placeholder="Extra guessed passphrases..."
                  className="w-full rounded border border-border bg-canvas p-2 font-mono text-xs text-ink placeholder:text-muted"
                />
              </div>

              {wordlistPreview && (
                <div className="rounded border border-border bg-surface p-2.5 text-[11px]">
                  <div className="mb-1 flex flex-wrap items-center gap-2 font-mono text-muted">
                    <span className="text-ink">
                      Total: {wordlistPreview.totalCount}
                    </span>
                    <span>job seeds: {wordlistPreview.jobSeedCount}</span>
                    <span>permutations: {wordlistPreview.permutationCount}</span>
                    <span>mini list: {wordlistPreview.miniCount}</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {wordlistPreview.preview.slice(0, 30).map((tok, i) => (
                      <span
                        key={`${tok}-${i}`}
                        className="rounded border border-border bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-accent"
                      >
                        {tok}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {archiveProbeResult && (
                <div className="space-y-2 border-t border-border/70 pt-2">
                  {archiveProbeResult.found ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-accent/50 bg-accent/15 px-3 py-2 text-xs text-accent">
                      <span>
                        Matched password ({archiveProbeResult.attempts}/{archiveProbeResult.totalCandidates} attempts, {archiveProbeResult.durationMs}ms):{' '}
                        <strong className="font-mono">
                          {archiveProbeResult.matchedPassword === ''
                            ? '(empty password)'
                            : archiveProbeResult.matchedPassword}
                        </strong>
                      </span>
                      {archiveProbeResult.matchedPassword && (
                        <CopyButton value={archiveProbeResult.matchedPassword} label="Copy Password" />
                      )}
                    </div>
                  ) : (
                    <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                      Tested {archiveProbeResult.attempts}/{archiveProbeResult.totalCandidates} candidates in {archiveProbeResult.durationMs}ms; no match found.
                    </div>
                  )}
                  <pre className="max-h-36 overflow-auto rounded border border-border bg-surface p-2 font-mono text-[11px] text-muted">
                    {archiveProbeResult.log}
                  </pre>
                  {renderArtifactRows(archiveProbeResult.extractedFiles)}
                </div>
              )}
            </div>

            {/* Steghide Probe Panel */}
            <div ref={steghideSectionRef} className="space-y-3 rounded border border-border bg-canvas/70 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2">
                <div className="flex items-center gap-2">
                  <FileImage className="h-4 w-4 text-accent" aria-hidden="true" />
                  <div>
                    <h3 className="text-xs font-semibold text-ink">
                      steghide Passphrase Probe (JPEG / BMP / WAV / AU)
                    </h3>
                    <p className="text-[11px] text-muted">
                      Runs safe <code className="font-mono text-ink">execFile(&quot;steghide&quot;, [&quot;extract&quot;, ...])</code> using a single passphrase or the job-seeded wordlist.
                    </p>
                  </div>
                </div>
                {steghideMissing && (
                  <span className="rounded bg-subtle px-2 py-0.5 font-mono text-[10px] text-amber-300">
                    not installed
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor={`${uid}-stego-pw`} className="sr-only">
                  Steghide passphrase
                </label>
                <input
                  id={`${uid}-stego-pw`}
                  type="text"
                  value={stegoPassword}
                  onChange={(e) => setStegoPassword(e.target.value)}
                  placeholder="Steghide passphrase (empty for none)..."
                  className="min-w-[220px] flex-1 rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-muted"
                />
                <button
                  type="button"
                  disabled={probingSteghide || steghideMissing}
                  onClick={() => void handleSteghideProbe('single')}
                  className="rounded border border-border bg-surface px-3 py-1.5 text-xs text-ink hover:border-accent/50 disabled:opacity-50"
                >
                  Extract Single
                </button>
                <button
                  type="button"
                  disabled={probingSteghide || steghideMissing}
                  onClick={() => void handleSteghideProbe('wordlist')}
                  className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                >
                  {probingSteghide ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Search className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {probingSteghide ? 'Probing steghide...' : 'Probe steghide Wordlist'}
                </button>
              </div>

              <label htmlFor={`${uid}-stego-wl`} className="inline-flex items-center gap-2 text-xs text-ink">
                <input
                  id={`${uid}-stego-wl`}
                  type="checkbox"
                  checked={stegoUseJobWordlist}
                  onChange={(e) => setStegoUseJobWordlist(e.target.checked)}
                  className="accent-accent"
                />
                Use Job-Seeded Wordlist (merges EXIF/strings tokens + mini wordlist setting above)
              </label>

              {steghideResult && (
                <div className="space-y-2 border-t border-border/70 pt-2">
                  {!steghideResult.installed ? (
                    <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                      {steghideResult.log}
                    </div>
                  ) : steghideResult.found ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-accent/50 bg-accent/15 px-3 py-2 text-xs text-accent">
                      <span>
                        Extracted embedded payload at attempt #{steghideResult.attempts} with passphrase:{' '}
                        <strong className="font-mono">
                          {steghideResult.matchedPassword === ''
                            ? '(empty passphrase)'
                            : steghideResult.matchedPassword}
                        </strong>
                      </span>
                      {steghideResult.matchedPassword && (
                        <CopyButton value={steghideResult.matchedPassword} label="Copy Passphrase" />
                      )}
                    </div>
                  ) : (
                    <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                      Tested {steghideResult.attempts}/{steghideResult.totalCandidates} passphrases ({steghideResult.durationMs}ms); no hidden payload found.
                    </div>
                  )}
                  <pre className="max-h-32 overflow-auto rounded border border-border bg-surface p-2 font-mono text-[11px] text-muted">
                    {steghideResult.log}
                  </pre>
                  {renderArtifactRows(steghideResult.extractedFiles)}
                </div>
              )}
            </div>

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
