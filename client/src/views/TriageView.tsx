import { downloadArtifact } from '../lib/artifacts';
import { useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ClipboardList,
  ClipboardPaste,
  Download,
  FileSearch,
  FileUp,
  Flag,
  FolderArchive,
  Globe,
  Hash,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Tag,
  TerminalSquare,
} from 'lucide-react';
import { CopyButton } from '../components/CopyButton';
import { OutputActionBar } from '../components/OutputActionBar';
import { ByteEntropySparkline } from '../components/triage/ByteEntropySparkline';
import { ExifGpsMapCard } from '../components/triage/ExifGpsMapCard';
import { HandoffScratchpad } from '../components/triage/HandoffScratchpad';
import { HexPatchSlicer } from '../components/triage/HexPatchSlicer';
import { buildJobFileRef, carveJob, retriageArtifact, uploadTriageFile } from '../lib/apiClient';
import { formatBytes } from '../lib/clipboard';
import { extractGpsFromExifRows } from '../lib/exifGps';
import { HANDOFF_STATUS_META, type HandoffNotes } from '../lib/handoffNotes';
import { detectPastedSnippet } from '../lib/snippetDetector';
import {
  parseExifRows,
  recommendNextActions,
  type RecommendedAction,
} from '../lib/triageAdvisor';
import type { NotesSyncState } from '../lib/useHandoffNotes';
import type {
  SendToFileRef,
  SendToSubTab,
  TriageCheckResult,
  TriageJob,
  TriageJobSummary,
  WorkbenchTabId,
} from '../types/api';

interface TriageViewProps {
  activeJob: TriageJob | null;
  jobs: TriageJobSummary[];
  onJobLoaded: (job: TriageJob) => void;
  onSelectJob: (jobId: string) => void;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
  onOpenInTerminal: (jobId: string) => void;
  onRunCommandInTerminal: (command: string) => void;
  handoffNotes: HandoffNotes | null;
  syncEnabled: boolean;
  syncState: NotesSyncState;
  onToggleSync: (enabled: boolean) => void;
  onUpdateNotes: (updater: (prev: HandoffNotes) => HandoffNotes) => void;
  onImportNotes: (imported: HandoffNotes) => void;
}

type TriageOutputTab = 'overview' | 'metadata' | 'hex' | 'carving' | 'type-checks' | 'notes';

interface FileRouteTarget {
  label: string;
  shortLabel: string;
  tab: WorkbenchTabId;
  subTab?: SendToSubTab;
}

const FILE_ROUTE_TARGETS: FileRouteTarget[] = [
  { label: 'Bit-Plane Lab', shortLabel: 'Bit-Plane', tab: 'forensics', subTab: 'bitplanes' },
  { label: 'Structure Repair', shortLabel: 'Structure', tab: 'forensics', subTab: 'structure' },
  { label: 'Audio Lab', shortLabel: 'Audio', tab: 'forensics', subTab: 'audio' },
  { label: 'PCAP Inspector', shortLabel: 'PCAP', tab: 'forensics', subTab: 'pcap' },
  { label: 'Archive Probe', shortLabel: 'Archive', tab: 'forensics', subTab: 'archive' },
  { label: 'Disk & Backup', shortLabel: 'Disk', tab: 'forensics', subTab: 'disk' },
  { label: 'Office & PDF', shortLabel: 'Doc/PDF', tab: 'forensics', subTab: 'documents' },
  { label: 'Binary & Scripts', shortLabel: 'Binary', tab: 'forensics', subTab: 'binary' },
  { label: 'DB & Logs', shortLabel: 'DB/Logs', tab: 'forensics', subTab: 'db-logs' },
  { label: 'Onion Decoder', shortLabel: 'Onion', tab: 'crypto', subTab: 'onion' },
  { label: 'QR Lab', shortLabel: 'QR', tab: 'crypto', subTab: 'qr' },
  { label: 'CSV Cruncher', shortLabel: 'CSV', tab: 'crypto', subTab: 'csv' },
  { label: 'CyberChef', shortLabel: 'CyberChef', tab: 'cyberchef' },
];

function StatusBadge({ check }: { check: TriageCheckResult }) {
  if (check.status === 'not_installed') {
    return (
      <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
        not installed
      </span>
    );
  }
  if (check.status === 'ok') {
    return (
      <span className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] text-accent">
        ok ({check.durationMs}ms)
      </span>
    );
  }
  if (check.status === 'timeout') {
    return (
      <span className="rounded bg-red-500/15 px-1.5 py-0.5 font-mono text-[10px] text-red-300">
        timeout
      </span>
    );
  }
  return (
    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
      exit {check.exitCode ?? 'err'}
    </span>
  );
}

export function TriageView({
  activeJob,
  jobs,
  onJobLoaded,
  onSelectJob,
  onSendTo,
  onOpenInTerminal,
  onRunCommandInTerminal,
  handoffNotes,
  syncEnabled,
  syncState,
  onToggleSync,
  onUpdateNotes,
  onImportNotes,
}: TriageViewProps) {
  const uid = useId();
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [savingPaste, setSavingPaste] = useState(false);
  const [carving, setCarving] = useState(false);
  const [retriagingPath, setRetriagingPath] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [outputTab, setOutputTab] = useState<TriageOutputTab>('overview');
  const [exifFilter, setExifFilter] = useState('');
  const [stringsFilter, setStringsFilter] = useState('');
  const [selectedTypeCheckId, setSelectedTypeCheckId] = useState<string | null>(null);
  const [hexJumpTarget, setHexJumpTarget] = useState<{ offset: number; seq: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const snippetDetection = useMemo(() => detectPastedSnippet(pasteText), [pasteText]);
  const nextActions = useMemo(
    () => (activeJob ? recommendNextActions(activeJob) : []),
    [activeJob],
  );

  async function handleSavePasteAsJob() {
    if (!pasteText.trim()) return;
    setErrorMsg(null);
    setSavingPaste(true);
    try {
      const file = new File([pasteText], 'pasted-snippet.txt', { type: 'text/plain' });
      const job = await uploadTriageFile(file);
      onJobLoaded(job);
      setOutputTab('overview');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save pasted snippet as triage job');
    } finally {
      setSavingPaste(false);
    }
  }

  function executeRecommendedAction(action: RecommendedAction) {
    if (!activeJob) return;
    if (action.kind === 'triage-tab' && action.triageTab) {
      setOutputTab(action.triageTab);
      return;
    }
    if (action.kind === 'route' && action.targetTab) {
      const fileRef = action.useActiveFileRef
        ? buildJobFileRef(
            activeJob.jobId,
            activeJob.inputRelativePath,
            activeJob.identity.sanitizedName,
          )
        : undefined;
      onSendTo(action.targetTab, action.payload ?? '', action.payloadLabel ?? action.label, {
        subTab: action.subTab,
        fileRef,
      });
    }
  }

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setErrorMsg(null);
    setUploading(true);
    try {
      const job = await uploadTriageFile(file);
      onJobLoaded(job);
      setOutputTab('overview');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  }

  async function handleCarve() {
    if (!activeJob) return;
    setErrorMsg(null);
    setCarving(true);
    try {
      const res = await carveJob(activeJob.jobId);
      onJobLoaded({
        ...activeJob,
        artifacts: res.artifacts,
        carveHistory: [
          ...activeJob.carveHistory,
          {
            ranAt: new Date().toISOString(),
            methodsUsed: res.methodsUsed,
            logs: res.logs,
          },
        ],
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Carving failed');
    } finally {
      setCarving(false);
    }
  }

  async function handleRetriage(relativePath: string) {
    if (!activeJob) return;
    setErrorMsg(null);
    setRetriagingPath(relativePath);
    try {
      const newJob = await retriageArtifact(activeJob.jobId, relativePath);
      onJobLoaded(newJob);
      setOutputTab('overview');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Re-triage failed');
    } finally {
      setRetriagingPath(null);
    }
  }

  function routeFile(
    relativePath: string,
    fileName: string,
    target: FileRouteTarget,
  ) {
    if (!activeJob) return;
    const fileRef = buildJobFileRef(activeJob.jobId, relativePath, fileName);
    onSendTo(target.tab, '', fileName, { subTab: target.subTab, fileRef });
  }

  const checkById = useMemo(() => {
    const map = new Map<string, TriageCheckResult>();
    for (const c of activeJob?.checks ?? []) {
      map.set(c.id, c);
    }
    return map;
  }, [activeJob]);

  const exifCheck = checkById.get('exiftool') ?? null;
  const fileCheck = checkById.get('file') ?? null;
  const xxdCheck = checkById.get('xxd') ?? null;
  const stringsCheck = checkById.get('strings') ?? null;
  const binwalkCheck = checkById.get('binwalk') ?? null;

  const typeChecks = useMemo(
    () =>
      (activeJob?.checks ?? []).filter(
        (c) => !['file', 'exiftool', 'xxd', 'strings', 'binwalk'].includes(c.id),
      ),
    [activeJob],
  );

  const activeTypeCheck =
    typeChecks.find((c) => c.id === selectedTypeCheckId) ?? typeChecks[0] ?? null;

  const allExifRows = useMemo(() => {
    if (!exifCheck || exifCheck.status === 'not_installed') return [];
    return parseExifRows(exifCheck.output);
  }, [exifCheck]);

  const parsedGps = useMemo(() => extractGpsFromExifRows(allExifRows), [allExifRows]);

  const parsedExifRows = useMemo(() => {
    const q = exifFilter.trim().toLowerCase();
    if (!q) return allExifRows;
    return allExifRows.filter(
      (r) =>
        r.group.toLowerCase().includes(q) ||
        r.tag.toLowerCase().includes(q) ||
        r.value.toLowerCase().includes(q),
    );
  }, [allExifRows, exifFilter]);

  const filteredStringsLines = useMemo(() => {
    if (!stringsCheck || !stringsCheck.output) return [];
    const lines = stringsCheck.output.split(/\r?\n/);
    const q = stringsFilter.trim().toLowerCase();
    if (!q) return lines;
    return lines.filter((line) => line.toLowerCase().includes(q));
  }, [stringsCheck, stringsFilter]);

  const indicatorHitCount = activeJob
    ? activeJob.indicators.flags.length +
      activeJob.indicators.jwts.length +
      (activeJob.indicators.hashes?.length ?? 0) +
      activeJob.indicators.urls.length +
      activeJob.indicators.base64Signatures.length +
      activeJob.indicators.base64Blobs.length +
      activeJob.indicators.emails.length +
      activeJob.indicators.ips.length
    : 0;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void handleFile(e.dataTransfer.files?.[0]);
          }}
          className={`tactical-transition xl:col-span-4 flex flex-col justify-between rounded-lg border border-dashed p-4 ${
            dragging
              ? 'border-accent bg-accent/10'
              : 'border-border bg-surface hover:border-accent/50'
          }`}
        >
          <div className="flex flex-col gap-3">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-canvas text-accent">
                {uploading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <FileUp className="h-4 w-4" />
                )}
              </div>
              <div>
                <h1 className="text-sm font-semibold text-ink">Universal File Triage</h1>
                <p className="mt-0.5 text-xs text-muted">
                  Drop any file here or anywhere in the window to run parallel triage inside{' '}
                  <code className="font-mono text-ink">/tmp/anvil-triage-&lt;uid&gt;/&lt;jobId&gt;/</code>.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                onChange={(e) => {
                  void handleFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="tactical-transition inline-flex items-center gap-1.5 rounded-md border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
              >
                <FileUp className="h-3.5 w-3.5" />
                {uploading ? 'Running triage...' : 'Select Artifact'}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div className="mt-3 flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        <div className="xl:col-span-5 flex flex-col justify-between rounded-lg border border-border bg-surface p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor={`${uid}-paste-snippet`}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink"
            >
              <ClipboardPaste className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>Paste Text / Flag / Cipher / Hash / JWT</span>
            </label>
            <div className="flex flex-wrap items-center gap-1">
              {snippetDetection ? (
                snippetDetection.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded border border-accent/40 bg-accent/10 px-1.5 py-0.5 font-mono text-[10px] text-accent"
                  >
                    {tag}
                  </span>
                ))
              ) : (
                <span className="font-mono text-[10px] text-muted">auto-detects format</span>
              )}
            </div>
          </div>

          <textarea
            id={`${uid}-paste-snippet`}
            rows={3}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="Paste JWT, MD5/SHA hash, \xNN escaped hex, decimal bytes, Base64, URL, or PowerShell -enc..."
            className="w-full rounded border border-border bg-canvas px-2.5 py-2 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="truncate text-[11px] text-muted">
              {snippetDetection ? snippetDetection.detail : 'Paste text to route or save as pasted-snippet.txt'}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={!pasteText.trim()}
                onClick={() => {
                  const isHash = snippetDetection?.kind === 'hash';
                  onSendTo(
                    'crypto',
                    pasteText.trim(),
                    isHash ? 'Pasted hash' : 'Auto-Decode pasted snippet',
                    { subTab: isHash ? 'hashes' : 'onion' },
                  );
                }}
                className="tactical-transition inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2.5 py-1 text-[11px] font-semibold text-accent hover:bg-accent/25 disabled:opacity-45"
              >
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                {snippetDetection?.kind === 'hash' ? 'Crack Hash in Crypto' : 'Auto-Decode in Crypto'}
              </button>

              {snippetDetection?.kind === 'powershell' && (
                <button
                  type="button"
                  disabled={!pasteText.trim()}
                  onClick={() =>
                    onSendTo('forensics', pasteText, 'Pasted script', { subTab: 'binary' })
                  }
                  className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas px-2.5 py-1 text-[11px] text-ink hover:border-accent/50 hover:text-accent disabled:opacity-45"
                >
                  Deobfuscate Script
                </button>
              )}

              <button
                type="button"
                disabled={!pasteText.trim()}
                onClick={() =>
                  onSendTo('web', pasteText.trim(), 'Pasted Web artifact', {
                    subTab: snippetDetection?.kind === 'url' ? 'http' : 'jwt',
                  })
                }
                className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas px-2.5 py-1 text-[11px] text-ink hover:border-accent/50 hover:text-accent disabled:opacity-45"
              >
                <Globe className="h-3 w-3" aria-hidden="true" />
                Inspect in Web Lab
              </button>

              <button
                type="button"
                disabled={!pasteText.trim() || savingPaste}
                onClick={() => void handleSavePasteAsJob()}
                className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas px-2.5 py-1 text-[11px] text-ink hover:border-accent/50 hover:text-accent disabled:opacity-45"
              >
                {savingPaste ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <FileUp className="h-3 w-3" aria-hidden="true" />
                )}
                Save as Triage Job
              </button>
            </div>
          </div>
        </div>

        <div className="xl:col-span-3 rounded-lg border border-border bg-surface p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
              Recent Jobs ({jobs.length})
            </h2>
            {activeJob && (
              <button
                type="button"
                onClick={() => onOpenInTerminal(activeJob.jobId)}
                className="tactical-transition inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/25"
              >
                <TerminalSquare className="h-3 w-3" />
                Open in Terminal
              </button>
            )}
          </div>
          {jobs.length === 0 ? (
            <p className="py-4 text-xs text-muted">No files triaged in this session yet.</p>
          ) : (
            <div className="max-h-32 space-y-1 overflow-y-auto pr-1">
              {jobs.map((job) => {
                const selected = activeJob?.jobId === job.jobId;
                return (
                  <button
                    key={job.jobId}
                    type="button"
                    onClick={() => onSelectJob(job.jobId)}
                    className={`tactical-transition flex w-full items-center justify-between rounded border px-2.5 py-1.5 text-left text-xs ${
                      selected
                        ? 'border-accent/50 bg-subtle text-ink'
                        : 'border-border/70 bg-canvas text-muted hover:border-border hover:text-ink'
                    }`}
                  >
                    <span className="truncate font-mono">{job.filename}</span>
                    <span className="ml-2 shrink-0 font-mono text-[10px] tabular-nums text-muted">
                      {formatBytes(job.sizeBytes)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {!activeJob ? (
        <div className="rounded-lg border border-border bg-surface p-8 text-center">
          <p className="text-xs text-muted">
            Upload an artifact above to inspect magic signatures, extracted indicators, EXIF metadata, hex dumps, binwalk carving, and type-specific forensics checks.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-surface px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="truncate font-mono text-sm font-semibold text-ink">
                  {activeJob.identity.sanitizedName}
                </span>
                <span className="rounded border border-border bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-muted">
                  {activeJob.jobId}
                </span>
                {activeJob.identity.domainTags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded border border-accent/40 bg-accent/10 px-1.5 py-0.5 font-mono text-[10px] uppercase text-accent"
                  >
                    {tag}
                  </span>
                ))}
                {handoffNotes && (
                  <button
                    type="button"
                    onClick={() => setOutputTab('notes')}
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                      HANDOFF_STATUS_META[handoffNotes.status].badgeClass
                    }`}
                  >
                    {HANDOFF_STATUS_META[handoffNotes.status].label}
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onOpenInTerminal(activeJob.jobId)}
                  className="tactical-transition inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2.5 py-1 text-[11px] font-semibold text-accent hover:bg-accent/25"
                >
                  <TerminalSquare className="h-3.5 w-3.5" />
                  Open in Terminal
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void downloadArtifact(
                      buildJobFileRef(
                        activeJob.jobId,
                        activeJob.inputRelativePath,
                        activeJob.identity.sanitizedName,
                      ),
                    ).catch((err) =>
                      setErrorMsg(err instanceof Error ? err.message : 'Download failed'),
                    )
                  }
                  className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas px-2.5 py-1 text-[11px] text-ink hover:border-accent/50"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download
                </button>
              </div>
            </div>

            {nextActions.length > 0 && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-md border border-accent/40 bg-accent/10 px-3 py-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent">
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  Recommended Next Steps:
                </span>
                {nextActions.map((action) => (
                  <button
                    key={action.id}
                    type="button"
                    onClick={() => executeRecommendedAction(action)}
                    className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-surface px-2.5 py-1 text-xs font-medium text-ink hover:border-accent hover:bg-subtle hover:text-accent"
                  >
                    <span>{action.label}</span>
                    <span className="font-mono text-[10px] text-muted">({action.reason})</span>
                    <ArrowRight className="h-3 w-3 text-accent" aria-hidden="true" />
                  </button>
                ))}
              </div>
            )}

            <details className="mt-2.5 border-t border-border/70 pt-2">
              <summary className="cursor-pointer select-none text-[11px] font-medium text-muted hover:text-ink">
                <span className="inline-flex items-center gap-1">
                  <Send className="h-3 w-3 text-accent" aria-hidden="true" />
                  All File Routes ({FILE_ROUTE_TARGETS.length} tools)
                </span>
              </summary>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {FILE_ROUTE_TARGETS.map((target) => (
                  <button
                    key={target.label}
                    type="button"
                    onClick={() =>
                      routeFile(
                        activeJob.inputRelativePath,
                        activeJob.identity.sanitizedName,
                        target,
                      )
                    }
                    className="tactical-transition rounded border border-border bg-canvas px-2 py-0.5 font-mono text-[11px] text-muted hover:border-accent/50 hover:text-accent"
                  >
                    {target.label}
                  </button>
                ))}
              </div>
            </details>
          </div>

          {activeJob.identity.magicMismatch && (
            <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <div>
                <div className="font-semibold text-amber-300">
                  Magic-Byte Extension Mismatch Detected
                </div>
                <p className="mt-0.5 font-mono text-[11px]">
                  Extension <span className="text-ink">{activeJob.identity.magicMismatch.extension}</span> typically expects{' '}
                  <span className="text-ink">{activeJob.identity.magicMismatch.expected}</span>, but header bytes identified{' '}
                  <span className="text-amber-300">{activeJob.identity.magicMismatch.detected}</span>.
                </p>
              </div>
            </div>
          )}

          <div className="rounded-lg border border-border bg-surface">
            <div className="flex flex-wrap items-center gap-1 border-b border-border bg-canvas/50 px-3 py-2">
              {[
                {
                  id: 'overview' as const,
                  label: `Overview & Hits (${indicatorHitCount})`,
                  icon: Sparkles,
                },
                {
                  id: 'metadata' as const,
                  label: 'Metadata (exiftool)',
                  icon: Tag,
                },
                {
                  id: 'hex' as const,
                  label: 'Hex & Signatures',
                  icon: Hash,
                },
                {
                  id: 'carving' as const,
                  label: `Carving (binwalk)${activeJob.artifacts.length ? ` [${activeJob.artifacts.length}]` : ''}`,
                  icon: FolderArchive,
                },
                {
                  id: 'type-checks' as const,
                  label: `Type Checks (${typeChecks.length})`,
                  icon: Layers,
                },
                {
                  id: 'notes' as const,
                  label: 'Handoff Scratchpad',
                  icon: ClipboardList,
                },
              ].map((tab) => {
                const Icon = tab.icon;
                const active = outputTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setOutputTab(tab.id)}
                    className={`tactical-transition inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-medium ${
                      active
                        ? 'border-accent/60 bg-subtle text-accent'
                        : 'border-transparent text-muted hover:border-border hover:bg-surface hover:text-ink'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="p-4">
              {outputTab === 'overview' && (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <div className="space-y-3 rounded border border-border bg-canvas/60 p-3.5">
                    <div className="flex items-center gap-2 border-b border-border pb-2">
                      <FileSearch className="h-4 w-4 text-accent" />
                      <h2 className="text-xs font-semibold uppercase tracking-wider text-ink">
                        Identity & Cryptographic Hashes
                      </h2>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded border border-border bg-canvas p-2">
                        <div className="text-[10px] uppercase text-muted">MIME & Size</div>
                        <div className="mt-0.5 truncate font-mono tabular-nums text-ink">
                          {activeJob.identity.detectedMime} ({formatBytes(activeJob.identity.sizeBytes)})
                        </div>
                      </div>
                      <div className="rounded border border-border bg-canvas p-2">
                        <div className="text-[10px] uppercase text-muted">Magic Signature</div>
                        <div className="mt-0.5 truncate font-mono text-accent">
                          {activeJob.identity.magicSignature}
                        </div>
                      </div>
                    </div>

                    <div className="rounded border border-border bg-canvas p-2 text-xs">
                      <div className="text-[10px] uppercase text-muted">libmagic Description</div>
                      <div className="mt-0.5 font-mono text-[11px] text-ink">
                        {activeJob.identity.fileDescription}
                      </div>
                    </div>

                    <div className="space-y-1.5 text-xs">
                      <div className="flex items-center justify-between gap-2 rounded border border-border bg-canvas px-2.5 py-1.5">
                        <span className="shrink-0 font-mono text-[11px] text-muted">SHA-256</span>
                        <code className="truncate font-mono text-[11px] text-ink">
                          {activeJob.identity.sha256}
                        </code>
                        <CopyButton value={activeJob.identity.sha256} label="SHA256" />
                      </div>
                      <div className="flex items-center justify-between gap-2 rounded border border-border bg-canvas px-2.5 py-1.5">
                        <span className="shrink-0 font-mono text-[11px] text-muted">MD5</span>
                        <code className="truncate font-mono text-[11px] text-ink">
                          {activeJob.identity.md5}
                        </code>
                        <CopyButton value={activeJob.identity.md5} label="MD5" />
                      </div>
                    </div>

                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <span className="text-[11px] text-muted">
                          First 64 Magic Bytes (Hex & ASCII)
                        </span>
                        <CopyButton value={activeJob.identity.magicBytesHex} label="Hex" />
                      </div>
                      <pre className="overflow-x-auto rounded border border-border bg-canvas p-2.5 font-mono text-[11px] leading-relaxed text-ink">
                        {activeJob.identity.magicBytesHex || '(empty file)'}
                        {'\n'}
                        {activeJob.identity.magicBytesAscii}
                      </pre>
                    </div>
                  </div>

                  <div className="space-y-3 rounded border border-border bg-canvas/60 p-3.5">
                    <div className="flex items-center justify-between border-b border-border pb-2">
                      <div className="flex items-center gap-2">
                        <Sparkles className="h-4 w-4 text-accent" />
                        <h2 className="text-xs font-semibold uppercase tracking-wider text-ink">
                          Auto-Extracted Hits
                        </h2>
                      </div>
                      <span className="font-mono text-[11px] text-muted">
                        strings, exiftool, structured text
                      </span>
                    </div>

                    {indicatorHitCount === 0 ? (
                      <p className="py-6 text-center text-xs text-muted">
                        No flags, JWTs, URLs, emails, IPs, or Base64 signatures matched in first-pass scan.
                      </p>
                    ) : (
                      <div className="max-h-[380px] space-y-2.5 overflow-y-auto pr-1">
                        <IndicatorGroup
                          title="Flag Patterns"
                          items={activeJob.indicators.flags}
                          accentIcon={<Flag className="h-3 w-3 text-accent" />}
                          sendTarget={{ tab: 'osint', label: 'Flag hit', buttonLabel: 'Notes' }}
                          onSendTo={onSendTo}
                          onOpenTriageJob={onJobLoaded}
                        />
                        <IndicatorGroup
                          title="Detected Hashes"
                          items={(activeJob.indicators.hashes ?? []).map(
                            (h) => `${h.candidates.join('/')}: ${h.hash}`,
                          )}
                          rawValues={(activeJob.indicators.hashes ?? []).map((h) => h.hash)}
                          sendTarget={{
                            tab: 'crypto',
                            subTab: 'hashes',
                            label: 'Detected hash',
                            buttonLabel: 'Crack Hash',
                          }}
                          onSendTo={onSendTo}
                          onOpenTriageJob={onJobLoaded}
                        />
                        <IndicatorGroup
                          title="JWT Tokens"
                          items={activeJob.indicators.jwts}
                          sendTarget={{
                            tab: 'web',
                            subTab: 'jwt',
                            label: 'Extracted JWT',
                            buttonLabel: 'JWT Lab',
                          }}
                          onSendTo={onSendTo}
                          onOpenTriageJob={onJobLoaded}
                        />
                        <IndicatorGroup
                          title="URLs"
                          items={activeJob.indicators.urls}
                          sendTarget={{
                            tab: 'web',
                            subTab: 'http',
                            label: 'Extracted URL',
                            buttonLabel: 'HTTP Lab',
                          }}
                          onSendTo={onSendTo}
                          onOpenTriageJob={onJobLoaded}
                        />
                        <IndicatorGroup
                          title="Base64 File-Signature Hits"
                          items={activeJob.indicators.base64Signatures.map(
                            (h) => `${h.detectedType} (${h.prefix}): ${h.sample}`,
                          )}
                          rawValues={activeJob.indicators.base64Signatures.map((h) => h.sample)}
                          sendTarget={{
                            tab: 'crypto',
                            subTab: 'signatures',
                            label: 'Base64 signature hit',
                            buttonLabel: 'Sig Radar',
                          }}
                          onSendTo={onSendTo}
                          onOpenTriageJob={onJobLoaded}
                        />
                        <IndicatorGroup
                          title="Base64 Blobs"
                          items={activeJob.indicators.base64Blobs}
                          sendTarget={{
                            tab: 'crypto',
                            subTab: 'signatures',
                            label: 'Base64 blob',
                            buttonLabel: 'Sig Radar',
                          }}
                          onSendTo={onSendTo}
                          onOpenTriageJob={onJobLoaded}
                        />
                        <IndicatorGroup
                          title="Emails"
                          items={activeJob.indicators.emails}
                          sendTarget={{ tab: 'osint', label: 'Extracted email', buttonLabel: 'OSINT' }}
                          onSendTo={onSendTo}
                          onOpenTriageJob={onJobLoaded}
                        />
                        <IndicatorGroup
                          title="IPv4 Addresses"
                          items={activeJob.indicators.ips}
                          sendTarget={{ tab: 'osint', label: 'Extracted IP', buttonLabel: 'OSINT' }}
                          onSendTo={onSendTo}
                          onOpenTriageJob={onJobLoaded}
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}

              {outputTab === 'metadata' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-ink">exiftool</span>
                      {exifCheck && <StatusBadge check={exifCheck} />}
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                        <input
                          type="text"
                          value={exifFilter}
                          onChange={(e) => setExifFilter(e.target.value)}
                          placeholder="Filter EXIF tags..."
                          className="rounded border border-border bg-canvas py-1 pl-8 pr-3 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
                        />
                      </div>
                      {exifCheck && (
                        <CopyButton
                          value={exifCheck.output || exifCheck.errorOutput || ''}
                          label="Copy Raw"
                        />
                      )}
                    </div>
                  </div>

                  {parsedGps && <ExifGpsMapCard gps={parsedGps} onSendTo={onSendTo} />}

                  {!exifCheck || exifCheck.status === 'not_installed' ? (
                    <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                      Binary <code className="font-mono">exiftool</code> is not installed on this host.
                    </div>
                  ) : parsedExifRows.length > 0 ? (
                    <div className="max-h-[440px] overflow-auto rounded border border-border bg-canvas">
                      <table className="w-full text-left font-mono text-xs">
                        <thead className="sticky top-0 bg-surface">
                          <tr className="border-b border-border text-[11px] text-muted">
                            <th className="px-3 py-1.5">Group</th>
                            <th className="px-3 py-1.5">Tag</th>
                            <th className="px-3 py-1.5">Value</th>
                            <th className="px-3 py-1.5 text-right">Copy</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/50">
                          {parsedExifRows.map((row, idx) => (
                            <tr key={`${row.group}-${row.tag}-${idx}`} className="hover:bg-subtle/40">
                              <td className="px-3 py-1.5 text-[11px] text-muted">{row.group}</td>
                              <td className="px-3 py-1.5 text-accent">{row.tag}</td>
                              <td className="max-w-md break-all px-3 py-1.5 text-ink">{row.value}</td>
                              <td className="px-3 py-1.5 text-right">
                                <CopyButton value={row.value} label="Copy" />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <pre className="max-h-96 overflow-auto rounded border border-border bg-canvas p-3 font-mono text-xs text-ink">
                      {exifCheck.output || exifCheck.errorOutput || 'No metadata tags extracted.'}
                    </pre>
                  )}
                </div>
              )}

              {outputTab === 'hex' && (
                <div className="space-y-4">
                  <ByteEntropySparkline
                    entropy={activeJob.entropy}
                    onJumpToOffset={(offset) =>
                      setHexJumpTarget({ offset, seq: Date.now() })
                    }
                  />

                  <HexPatchSlicer
                    job={activeJob}
                    jumpTarget={hexJumpTarget}
                    onSendTo={onSendTo}
                    onRunCommandInTerminal={onRunCommandInTerminal}
                    onJobCreated={(newJob) => {
                      onJobLoaded(newJob);
                      setOutputTab('overview');
                    }}
                  />

                  {fileCheck && (
                    <div className="rounded border border-border bg-canvas p-3 space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-mono font-semibold text-ink">file Identification</span>
                        <StatusBadge check={fileCheck} />
                      </div>
                      <pre className="overflow-x-auto font-mono text-xs text-ink">
                        {fileCheck.output}
                      </pre>
                    </div>
                  )}

                  {xxdCheck && (
                    <div className="rounded border border-border bg-canvas p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-ink">
                            xxd Head & Tail Dump
                          </span>
                          <StatusBadge check={xxdCheck} />
                        </div>
                        <OutputActionBar
                          value={xxdCheck.output || xxdCheck.errorOutput || ''}
                          label="xxd hex dump"
                          onSendTo={onSendTo}
                          onOpenTriageJob={onJobLoaded}
                          triageFilename="xxd-dump.txt"
                          extra={
                            <button
                              type="button"
                              onClick={() =>
                                onSendTo('crypto', xxdCheck.output, 'xxd hex dump', {
                                  subTab: 'signatures',
                                })
                              }
                              className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:border-accent/50 hover:text-accent"
                            >
                              <Send className="h-3 w-3" aria-hidden="true" />
                              Signature Radar
                            </button>
                          }
                        />
                      </div>
                      {xxdCheck.status === 'not_installed' ? (
                        <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                          Binary <code className="font-mono">xxd</code> is not installed.
                        </div>
                      ) : (
                        <pre className="max-h-72 overflow-auto font-mono text-xs leading-relaxed text-ink">
                          {xxdCheck.output || '(no output)'}
                        </pre>
                      )}
                    </div>
                  )}

                  {stringsCheck && (
                    <div className="rounded border border-border bg-canvas p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-ink">
                            strings (-n 6) ({filteredStringsLines.length} lines)
                          </span>
                          <StatusBadge check={stringsCheck} />
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="relative">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                            <input
                              type="text"
                              value={stringsFilter}
                              onChange={(e) => setStringsFilter(e.target.value)}
                              placeholder="Filter strings..."
                              className="rounded border border-border bg-surface py-1 pl-8 pr-3 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
                            />
                          </div>
                          <OutputActionBar
                            value={filteredStringsLines.join('\n')}
                            label="strings output"
                            onSendTo={onSendTo}
                            onOpenTriageJob={onJobLoaded}
                            triageFilename="strings-output.txt"
                          />
                        </div>
                      </div>
                      {stringsCheck.status === 'not_installed' ? (
                        <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                          Binary <code className="font-mono">strings</code> is not installed.
                        </div>
                      ) : (
                        <pre className="max-h-80 overflow-auto font-mono text-xs leading-relaxed text-ink">
                          {filteredStringsLines.slice(0, 1000).join('\n') || '(no matching strings)'}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              )}

              {outputTab === 'carving' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-mono font-semibold text-ink">
                        {binwalkCheck?.tool ?? 'binwalk'} signature scan
                      </span>
                      {binwalkCheck && <StatusBadge check={binwalkCheck} />}
                    </div>

                    <button
                      type="button"
                      disabled={carving}
                      onClick={() => void handleCarve()}
                      className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                    >
                      {carving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <FolderArchive className="h-3.5 w-3.5" />
                      )}
                      <span>{carving ? 'Extracting...' : 'Extract & Carve'}</span>
                    </button>
                  </div>

                  {binwalkCheck && (
                    <pre className="max-h-60 overflow-auto rounded border border-border bg-canvas p-3 font-mono text-xs leading-relaxed text-ink">
                      {binwalkCheck.status === 'not_installed'
                        ? 'binwalk is not installed on this host. Run ./scripts/setup-vm.sh to enable carving.'
                        : binwalkCheck.output || binwalkCheck.errorOutput || 'No embedded signatures detected.'}
                    </pre>
                  )}

                  {activeJob.carveHistory.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                        Latest Carving Log
                      </div>
                      <pre className="max-h-40 overflow-auto rounded border border-border bg-canvas p-2.5 font-mono text-[11px] text-muted">
                        {activeJob.carveHistory[activeJob.carveHistory.length - 1]?.logs.join('\n\n')}
                      </pre>
                    </div>
                  )}

                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold uppercase tracking-wider text-muted">
                        Extracted Artifacts ({activeJob.artifacts.length})
                      </span>
                      <span className="font-mono text-[11px] text-muted">
                        {activeJob.workspacePath}/extracted/
                      </span>
                    </div>

                    {activeJob.artifacts.length === 0 ? (
                      <div className="rounded border border-border bg-canvas px-4 py-5 text-center text-xs text-muted">
                        No extracted files yet. Click <strong className="text-ink">Extract &amp; Carve</strong> above to unpack embedded layers.
                      </div>
                    ) : (
                      <div className="overflow-x-auto rounded border border-border bg-canvas">
                        <table className="w-full text-left font-mono text-xs">
                          <thead>
                            <tr className="border-b border-border bg-surface text-[11px] text-muted">
                              <th className="px-3 py-2">Artifact Path</th>
                              <th className="px-3 py-2">Size</th>
                              <th className="px-3 py-2">SHA-256</th>
                              <th className="px-3 py-2 text-right">Actions &amp; Send To</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border/60">
                            {activeJob.artifacts.map((artifact) => {
                              const busy = retriagingPath === artifact.relativePath;
                              return (
                                <tr key={artifact.relativePath} className="hover:bg-subtle/40">
                                  <td className="px-3 py-2 text-ink">{artifact.relativePath}</td>
                                  <td className="px-3 py-2 tabular-nums text-muted">
                                    {formatBytes(artifact.sizeBytes)}
                                  </td>
                                  <td className="px-3 py-2 text-muted">
                                    {artifact.sha256.slice(0, 12)}...
                                  </td>
                                  <td className="px-3 py-2">
                                    <div className="flex flex-wrap items-center justify-end gap-1">
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void handleRetriage(artifact.relativePath)}
                                        className="tactical-transition inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/25 disabled:opacity-50"
                                      >
                                        {busy ? (
                                          <Loader2 className="h-3 w-3 animate-spin" />
                                        ) : (
                                          <RefreshCw className="h-3 w-3" />
                                        )}
                                        Re-Triage
                                      </button>
                                      {FILE_ROUTE_TARGETS.map((target) => (
                                        <button
                                          key={`${artifact.relativePath}-${target.shortLabel}`}
                                          type="button"
                                          onClick={() =>
                                            routeFile(artifact.relativePath, artifact.name, target)
                                          }
                                          className="tactical-transition rounded border border-border bg-surface px-1.5 py-0.5 text-[10px] text-muted hover:border-accent/50 hover:text-ink"
                                        >
                                          {target.shortLabel}
                                        </button>
                                      ))}
                                      <button type="button" onClick={() => void downloadArtifact(artifact).catch(err => setErrorMsg(err instanceof Error ? err.message : 'Download failed'))}
                                        className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-ink hover:border-accent/60"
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
                </div>
              )}

              {outputTab === 'type-checks' && (
                <div className="space-y-3">
                  {typeChecks.length === 0 ? (
                    <div className="rounded border border-border bg-canvas px-4 py-6 text-center text-xs text-muted">
                      No domain-specific checks (zsteg, steghide, zbarimg, tshark, 7z/unrar, sqlite3, structured text) were triggered for this file type.
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap gap-1.5">
                        {typeChecks.map((check) => {
                          const selected = activeTypeCheck?.id === check.id;
                          return (
                            <button
                              key={check.id}
                              type="button"
                              onClick={() => setSelectedTypeCheckId(check.id)}
                              className={`tactical-transition inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs ${
                                selected
                                  ? 'border-accent/50 bg-subtle text-ink'
                                  : 'border-border bg-canvas text-muted hover:text-ink'
                              }`}
                            >
                              <span className="font-mono">{check.label}</span>
                              <StatusBadge check={check} />
                            </button>
                          );
                        })}
                      </div>

                      {activeTypeCheck && (
                        <div className="space-y-2 rounded border border-border bg-canvas p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-semibold text-ink">
                                {activeTypeCheck.tool}
                              </span>
                              {activeTypeCheck.summary && (
                                <span className="rounded border border-border bg-surface px-2 py-0.5 font-mono text-[11px] text-muted">
                                  {activeTypeCheck.summary}
                                </span>
                              )}
                            </div>
                            <OutputActionBar
                              value={activeTypeCheck.output || activeTypeCheck.errorOutput || ''}
                              label={`${activeTypeCheck.tool} output`}
                              onSendTo={onSendTo}
                              onOpenTriageJob={onJobLoaded}
                              triageFilename={`${activeTypeCheck.tool}-output.txt`}
                              extra={
                                <button
                                  type="button"
                                  onClick={() =>
                                    onSendTo(
                                      'crypto',
                                      activeTypeCheck.output,
                                      `${activeTypeCheck.tool} output`,
                                      { subTab: 'signatures' },
                                    )
                                  }
                                  className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:border-accent/50 hover:text-ink"
                                >
                                  <Send className="h-3 w-3" aria-hidden="true" />
                                  Sig Radar
                                </button>
                              }
                            />
                          </div>

                          {activeTypeCheck.status === 'not_installed' ? (
                            <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                              Binary <code className="font-mono">{activeTypeCheck.tool}</code> is not installed on this host. Run{' '}
                              <code className="font-mono">./scripts/setup-vm.sh</code> to enable this check.
                            </div>
                          ) : (
                            <pre className="max-h-96 overflow-auto font-mono text-xs leading-relaxed text-ink">
                              {activeTypeCheck.output ||
                                activeTypeCheck.errorOutput ||
                                '(no output)'}
                            </pre>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {outputTab === 'notes' && (
                <HandoffScratchpad
                  activeJob={activeJob}
                  notes={handoffNotes}
                  syncEnabled={syncEnabled}
                  syncState={syncState}
                  onToggleSync={onToggleSync}
                  onUpdateNotes={onUpdateNotes}
                  onImportNotes={onImportNotes}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function IndicatorGroup({
  title,
  items,
  rawValues,
  accentIcon,
  sendTarget,
  onSendTo,
  onOpenTriageJob,
}: {
  title: string;
  items: string[];
  rawValues?: string[];
  accentIcon?: React.ReactNode;
  sendTarget: { tab: WorkbenchTabId; subTab?: SendToSubTab; label: string; buttonLabel?: string };
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
  onOpenTriageJob: (job: TriageJob) => void;
}) {
  if (items.length === 0) return null;

  return (
    <div className="rounded border border-border bg-canvas p-2.5">
      <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-muted">
        <span className="flex items-center gap-1.5">
          {accentIcon}
          <span>{title}</span>
        </span>
        <span className="font-mono text-accent">{items.length}</span>
      </div>
      <div className="space-y-1.5">
        {items.slice(0, 15).map((item, idx) => {
          const raw = rawValues?.[idx] ?? item;
          return (
            <div
              key={`${title}-${idx}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded bg-surface px-2 py-1.5"
            >
              <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink">{item}</code>
              <OutputActionBar
                compact
                value={raw}
                label={sendTarget.label}
                onSendTo={onSendTo}
                onOpenTriageJob={onOpenTriageJob}
                triageFilename="indicator-hit.txt"
                extra={
                  <button
                    type="button"
                    onClick={() =>
                      onSendTo(sendTarget.tab, raw, sendTarget.label, {
                        subTab: sendTarget.subTab,
                      })
                    }
                    className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-subtle px-1.5 py-0.5 text-[10px] text-muted hover:border-accent/50 hover:text-accent"
                  >
                    <Send className="h-2.5 w-2.5" aria-hidden="true" />
                    {sendTarget.buttonLabel ?? 'Send'}
                  </button>
                }
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
