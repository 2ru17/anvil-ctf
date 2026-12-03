import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileUp,
  Loader2,
  RefreshCw,
  Scissors,
  Search,
  Send,
  Wrench,
  X,
} from 'lucide-react';
import { OutputActionBar } from '../OutputActionBar';
import { SubTabEmptyState } from '../SubTabEmptyState';
import {
  buildJobFileRef,
  fetchLocalApi,
  patchSliceJob,
  uploadTriageFile,
} from '../../lib/apiClient';
import { formatBytes } from '../../lib/clipboard';
import {
  bruteForcePngDimensionsAsync,
  buildRepairedPng,
  parseJpegStructure,
  parsePngStructure,
  type DimensionCandidate,
} from '../../lib/imageStructure';
import type { SendToFileRef, SendToSubTab, TriageJob, WorkbenchTabId } from '../../types/api';

interface StructureRepairLabProps {
  activeJob: TriageJob | null;
  incomingFileRef?: SendToFileRef;
  onOpenTriageJob: (job: TriageJob) => void;
  onJumpToTriage?: () => void;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

interface LoadedSourceMeta {
  name: string;
  jobRef?: { jobId: string; relativePath: string };
}

function triggerBytesDownload(bytes: Uint8Array, filename: string, mime = 'application/octet-stream') {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatHex32(val: number): string {
  return `0x${(val >>> 0).toString(16).padStart(8, '0').toUpperCase()}`;
}

export function StructureRepairLab({
  activeJob,
  incomingFileRef,
  onOpenTriageJob,
  onJumpToTriage,
  onSendTo,
}: StructureRepairLabProps) {
  const [rawBytes, setRawBytes] = useState<Uint8Array | null>(null);
  const [sourceMeta, setSourceMeta] = useState<LoadedSourceMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [maxWidth, setMaxWidth] = useState(4096);
  const [maxHeight, setMaxHeight] = useState(4096);
  const [manualWidth, setManualWidth] = useState('');
  const [manualHeight, setManualHeight] = useState('');
  const [appliedDims, setAppliedDims] = useState<{ width: number; height: number } | null>(null);

  const [bruting, setBruting] = useState(false);
  const [bruteProgress, setBruteProgress] = useState(0);
  const [candidates, setCandidates] = useState<DimensionCandidate[]>([]);
  const [bruteCompleted, setBruteCompleted] = useState(false);

  const [carvingTail, setCarvingTail] = useState(false);
  const [sendingRepaired, setSendingRepaired] = useState(false);

  const pngCheckFromJob =
    activeJob && sourceMeta?.jobRef?.jobId === activeJob.jobId
      ? activeJob.checks.find((c) => c.id === 'pngcheck') ?? null
      : null;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastAutoKeyRef = useRef<string | null>(null);
  const bruteAbortRef = useRef<AbortController | null>(null);

  const loadFromJobRef = useCallback(
    async (jobId: string, relativePath: string, name: string, key: string) => {
      bruteAbortRef.current?.abort();
      setLoading(true);
      setErrorMsg(null);
      setCandidates([]);
      setBruteCompleted(false);
      setAppliedDims(null);
      try {
        const ref = buildJobFileRef(jobId, relativePath, name);
        const res = await fetchLocalApi(ref.downloadUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = new Uint8Array(await res.arrayBuffer());
        setRawBytes(buf);
        setSourceMeta({ name, jobRef: { jobId, relativePath } });
        lastAutoKeyRef.current = key;
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load artifact');
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    return () => {
      bruteAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (incomingFileRef) {
      const key = `ref:${incomingFileRef.jobId}:${incomingFileRef.relativePath}`;
      if (lastAutoKeyRef.current !== key) {
        void loadFromJobRef(
          incomingFileRef.jobId,
          incomingFileRef.relativePath,
          incomingFileRef.name,
          key,
        );
      }
      return;
    }

    if (
      activeJob &&
      (activeJob.identity.domainTags.includes('image') ||
        /\.(png|jpe?g)$/i.test(activeJob.identity.sanitizedName))
    ) {
      const key = `job:${activeJob.jobId}`;
      if (lastAutoKeyRef.current !== key) {
        void loadFromJobRef(
          activeJob.jobId,
          activeJob.inputRelativePath,
          activeJob.identity.sanitizedName,
          key,
        );
      }
    }
  }, [activeJob, incomingFileRef, loadFromJobRef]);

  function handleLocalFile(file: File | undefined) {
    if (!file) return;
    bruteAbortRef.current?.abort();
    setLoading(true);
    setErrorMsg(null);
    setCandidates([]);
    setBruteCompleted(false);
    setAppliedDims(null);
    void file
      .arrayBuffer()
      .then((buf) => {
        setRawBytes(new Uint8Array(buf));
        setSourceMeta({ name: file.name });
        lastAutoKeyRef.current = `local:${file.name}:${file.size}`;
      })
      .catch((err) => {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to read file');
      })
      .finally(() => {
        setLoading(false);
      });
  }

  const structure = useMemo(() => {
    if (!rawBytes) return null;
    return parsePngStructure(rawBytes) ?? parseJpegStructure(rawBytes);
  }, [rawBytes]);

  useEffect(() => {
    if (structure?.format === 'png' && structure.ihdr) {
      setManualWidth(String(structure.ihdr.width));
      setManualHeight(String(structure.ihdr.height));
      setAppliedDims(null);
    }
  }, [structure]);

  const repairedPngBytes = useMemo(() => {
    if (!rawBytes || structure?.format !== 'png' || !structure.ihdr) return null;
    const dims = appliedDims ?? {
      width: structure.ihdr.width,
      height: structure.ihdr.height,
    };
    return buildRepairedPng(rawBytes, structure.ihdr.dataOffset, dims.width, dims.height);
  }, [rawBytes, structure, appliedDims]);

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  useEffect(() => {
    let url: string | null = null;
    if (repairedPngBytes) {
      const copy = new Uint8Array(repairedPngBytes.byteLength);
      copy.set(repairedPngBytes);
      url = URL.createObjectURL(new Blob([copy.buffer], { type: 'image/png' }));
      setPreviewUrl(url);
    } else if (rawBytes && structure?.format === 'jpeg') {
      const copy = new Uint8Array(rawBytes.byteLength);
      copy.set(rawBytes);
      url = URL.createObjectURL(new Blob([copy.buffer], { type: 'image/jpeg' }));
      setPreviewUrl(url);
    } else {
      setPreviewUrl(null);
    }
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [repairedPngBytes, rawBytes, structure]);

  async function handleBruteForce() {
    if (structure?.format !== 'png' || !structure.ihdr) return;
    bruteAbortRef.current?.abort();
    const controller = new AbortController();
    bruteAbortRef.current = controller;

    setBruting(true);
    setBruteProgress(0);
    setBruteCompleted(false);
    setCandidates([]);
    setErrorMsg(null);

    try {
      const matches = await bruteForcePngDimensionsAsync({
        tail5Bytes: structure.ihdr.tail5Bytes,
        storedCrc: structure.ihdr.storedCrc,
        currentWidth: structure.ihdr.width,
        currentHeight: structure.ihdr.height,
        maxWidth,
        maxHeight,
        onProgress: setBruteProgress,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setCandidates(matches);
        setBruteCompleted(true);
        if (matches[0]) {
          setAppliedDims({ width: matches[0].width, height: matches[0].height });
          setManualWidth(String(matches[0].width));
          setManualHeight(String(matches[0].height));
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setErrorMsg(err instanceof Error ? err.message : 'Brute-force failed');
      }
    } finally {
      if (bruteAbortRef.current === controller) {
        bruteAbortRef.current = null;
      }
      setBruting(false);
    }
  }

  function handleApplyManualDims(e: React.FormEvent) {
    e.preventDefault();
    const w = Number.parseInt(manualWidth, 10);
    const h = Number.parseInt(manualHeight, 10);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1 || w > 65_535 || h > 65_535) {
      setErrorMsg('Width and height must be integers between 1 and 65535.');
      return;
    }
    setErrorMsg(null);
    setAppliedDims({ width: w, height: h });
  }

  async function handleSendRepairedToTriage() {
    if (!repairedPngBytes || !sourceMeta) return;
    setSendingRepaired(true);
    setErrorMsg(null);
    try {
      const stem = sourceMeta.name.replace(/\.png$/i, '') || 'image';
      const copy = new Uint8Array(repairedPngBytes.byteLength);
      copy.set(repairedPngBytes);
      const file = new File([copy.buffer], `${stem}_repaired.png`, { type: 'image/png' });
      const newJob = await uploadTriageFile(file);
      onOpenTriageJob(newJob);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to upload repaired PNG');
    } finally {
      setSendingRepaired(false);
    }
  }

  async function handleCarveTrailing() {
    if (!rawBytes || !structure?.trailingData || !sourceMeta) return;
    setCarvingTail(true);
    setErrorMsg(null);
    const trailing = structure.trailingData;
    const outName = `${sourceMeta.name.replace(/\.[^.]+$/, '') || 'artifact'}_trailing.bin`;

    try {
      let newJob: TriageJob;
      if (sourceMeta.jobRef) {
        newJob = await patchSliceJob(sourceMeta.jobRef.jobId, {
          relativePath: sourceMeta.jobRef.relativePath,
          startOffset: trailing.offset,
          endOffset: rawBytes.length,
          filename: outName,
        });
      } else {
        const sliced = rawBytes.slice(trailing.offset);
        const file = new File([sliced.buffer], outName, { type: 'application/octet-stream' });
        newJob = await uploadTriageFile(file);
      }
      onOpenTriageJob(newJob);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to carve trailing bytes');
    } finally {
      setCarvingTail(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Wrench className="h-4 w-4 text-accent" />
            <div>
              <h2 className="text-sm font-semibold text-ink">
                PNG / JPEG Structure &amp; Dimension Repairer
              </h2>
              <p className="text-xs text-muted">
                Inspect PNG chunks and CRC32 checksums, brute-force corrupted IHDR dimensions, and carve trailing data past IEND or JPEG EOI.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeJob && (
              <button
                type="button"
                onClick={() =>
                  void loadFromJobRef(
                    activeJob.jobId,
                    activeJob.inputRelativePath,
                    activeJob.identity.sanitizedName,
                    `manual:${activeJob.jobId}:${Date.now()}`,
                  )
                }
                className="tactical-transition rounded border border-border bg-canvas px-2.5 py-1.5 text-xs text-ink hover:border-accent/50 hover:text-accent"
              >
                Load Active Job ({activeJob.identity.sanitizedName})
              </button>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,.png,.jpg,.jpeg"
              className="hidden"
              onChange={(e) => {
                handleLocalFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25"
            >
              <FileUp className="h-3.5 w-3.5" />
              Load PNG / JPEG
            </button>
          </div>
        </div>

        {loading && (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent" />
            Parsing binary image structure...
          </div>
        )}

        {errorMsg && (
          <div className="flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {!loading && !rawBytes && (
          <SubTabEmptyState
            title="No PNG or JPEG Loaded"
            description="Drop a PNG or JPEG here, load the active triage job, or return to Triage."
            activeJob={activeJob}
            onLoadActiveJob={
              activeJob
                ? () =>
                    void loadFromJobRef(
                      activeJob.jobId,
                      activeJob.inputRelativePath,
                      activeJob.identity.sanitizedName,
                      `manual:${activeJob.jobId}:${Date.now()}`,
                    )
                : undefined
            }
            onSelectLocalFile={() => fileInputRef.current?.click()}
            onDropFile={handleLocalFile}
            onJumpToTriage={onJumpToTriage}
            loadLocalLabel="Load PNG / JPEG"
          />
        )}

        {!loading && rawBytes && !structure && (
          <div className="rounded border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
            File <span className="font-mono text-ink">{sourceMeta?.name}</span> ({formatBytes(rawBytes.length)}) does not start with a PNG (`89 50 4E 47`) or JPEG (`FF D8`) header. Repair its magic bytes first in Triage -&gt; Hex &amp; Signatures.
          </div>
        )}

        {!loading && rawBytes && structure && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 rounded border border-border bg-canvas px-3 py-2 font-mono text-xs">
              <span className="font-semibold text-ink">{sourceMeta?.name}</span>
              <span className="rounded border border-accent/40 bg-accent/10 px-1.5 py-0.5 text-[10px] uppercase text-accent">
                {structure.format}
              </span>
              <span className="tabular-nums text-muted">{formatBytes(rawBytes.length)} ({rawBytes.length} B)</span>
              {structure.format === 'png' && structure.ihdr && (
                <span className="text-ink">
                  IHDR: {structure.ihdr.width}x{structure.ihdr.height}
                </span>
              )}
              {structure.format === 'jpeg' && structure.width !== null && structure.height !== null && (
                <span className="text-ink">
                  SOF: {structure.width}x{structure.height}
                </span>
              )}
            </div>

            {/* Trailing Data Detector */}
            {structure.trailingData && (
              <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <AlertTriangle className="h-4 w-4 text-amber-400" />
                    <span className="font-semibold text-amber-300">
                      Trailing Data Detected After {structure.format === 'png' ? 'PNG IEND' : 'JPEG EOI'}
                    </span>
                    <span className="rounded border border-amber-500/40 bg-canvas px-2 py-0.5 font-mono text-[11px] tabular-nums text-ink">
                      {structure.trailingData.length} bytes @ 0x
                      {structure.trailingData.offset.toString(16).toUpperCase()} (
                      {structure.trailingData.offset})
                    </span>
                    <span className="rounded border border-border bg-canvas px-2 py-0.5 font-mono text-[11px] text-accent">
                      {structure.trailingData.magic}
                    </span>
                  </div>

                  <OutputActionBar
                    compact
                    value={structure.trailingData.hexPreview}
                    label="Trailing bytes hex"
                    copyLabel="Copy Hex"
                    onSendTo={onSendTo}
                    extra={
                      <>
                        <button
                          type="button"
                          disabled={carvingTail}
                          onClick={() => void handleCarveTrailing()}
                          className="tactical-transition inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2 py-0.5 text-[11px] font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                        >
                          {carvingTail ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Scissors className="h-3 w-3" />
                          )}
                          Carve &amp; Re-Triage Trailing
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            triggerBytesDownload(
                              rawBytes.subarray(structure.trailingData!.offset),
                              `${sourceMeta?.name ?? 'artifact'}.trailing.bin`,
                            )
                          }
                          className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-ink hover:border-accent/50"
                        >
                          <Download className="h-3 w-3" />
                          Save Trailing
                        </button>
                      </>
                    }
                  />
                </div>

                <pre className="max-h-24 overflow-auto rounded border border-border bg-canvas p-2 font-mono text-[11px] text-ink">
                  {structure.trailingData.hexPreview}
                  {'\n'}
                  {structure.trailingData.asciiPreview}
                </pre>
              </div>
            )}

            {/* PNG IHDR Dimension Brute-Forcer & Live Repair */}
            {structure.format === 'png' && structure.ihdr && (
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                <div className="rounded border border-border bg-canvas p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-mono font-semibold text-ink">
                        IHDR Dimension Repair &amp; CRC32 Brute-Force
                      </span>
                      {structure.ihdr.crcValid ? (
                        <span className="inline-flex items-center gap-1 rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                          <CheckCircle2 className="h-3 w-3" />
                          IHDR CRC OK
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded bg-red-500/20 px-1.5 py-0.5 font-mono text-[10px] text-red-300">
                          <AlertTriangle className="h-3 w-3" />
                          IHDR CRC MISMATCH
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[11px] text-muted">
                      Stored {formatHex32(structure.ihdr.storedCrc)} vs{' '}
                      {formatHex32(structure.ihdr.computedCrc)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-end gap-2 text-xs">
                    <label className="space-y-1">
                      <span className="block font-mono text-[10px] uppercase text-muted">
                        Max Width
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={16384}
                        value={maxWidth}
                        onChange={(e) =>
                          setMaxWidth(
                            Math.max(1, Math.min(16_384, Number.parseInt(e.target.value || '4096', 10) || 4096)),
                          )
                        }
                        className="w-24 rounded border border-border bg-surface px-2 py-1 font-mono text-xs tabular-nums text-ink"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="block font-mono text-[10px] uppercase text-muted">
                        Max Height
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={16384}
                        value={maxHeight}
                        onChange={(e) =>
                          setMaxHeight(
                            Math.max(1, Math.min(16_384, Number.parseInt(e.target.value || '4096', 10) || 4096)),
                          )
                        }
                        className="w-24 rounded border border-border bg-surface px-2 py-1 font-mono text-xs tabular-nums text-ink"
                      />
                    </label>
                    {!bruting ? (
                      <button
                        type="button"
                        onClick={() => void handleBruteForce()}
                        className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25"
                      >
                        <Search className="h-3.5 w-3.5" />
                        Brute-Force IHDR CRC32
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => bruteAbortRef.current?.abort()}
                        className="inline-flex items-center gap-1 rounded border border-red-500/50 bg-red-500/15 px-3 py-1.5 text-xs font-semibold text-red-300"
                      >
                        <X className="h-3.5 w-3.5" />
                        Cancel ({bruteProgress}%)
                      </button>
                    )}
                  </div>

                  {bruting && (
                    <div className="h-1.5 w-full overflow-hidden rounded bg-surface">
                      <div
                        className="h-full bg-accent transition-all"
                        style={{ width: `${bruteProgress}%` }}
                      />
                    </div>
                  )}

                  {bruteCompleted && (
                    <div className="space-y-1.5 text-xs">
                      <div className="font-mono text-[11px] text-muted">
                        {candidates.length > 0
                          ? `Matched ${candidates.length} (width x height) candidate(s):`
                          : `No dimensions within 1..${maxWidth} x 1..${maxHeight} matched stored IHDR CRC32.`}
                      </div>
                      {candidates.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {candidates.map((cand) => {
                            const selected =
                              appliedDims?.width === cand.width &&
                              appliedDims?.height === cand.height;
                            return (
                              <button
                                key={`${cand.width}x${cand.height}`}
                                type="button"
                                onClick={() => {
                                  setAppliedDims({ width: cand.width, height: cand.height });
                                  setManualWidth(String(cand.width));
                                  setManualHeight(String(cand.height));
                                }}
                                className={`rounded border px-2 py-1 font-mono text-xs ${
                                  selected
                                    ? 'border-accent bg-accent/20 font-semibold text-accent'
                                    : 'border-border bg-surface text-ink hover:border-accent/50'
                                }`}
                              >
                                {cand.width} x {cand.height}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  <form
                    onSubmit={handleApplyManualDims}
                    className="flex flex-wrap items-end gap-2 border-t border-border/70 pt-2.5 text-xs"
                  >
                    <label className="space-y-1">
                      <span className="block font-mono text-[10px] uppercase text-muted">
                        Manual Width
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={manualWidth}
                        onChange={(e) => setManualWidth(e.target.value)}
                        className="w-24 rounded border border-border bg-surface px-2 py-1 font-mono text-xs tabular-nums text-ink"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="block font-mono text-[10px] uppercase text-muted">
                        Manual Height
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={manualHeight}
                        onChange={(e) => setManualHeight(e.target.value)}
                        className="w-24 rounded border border-border bg-surface px-2 py-1 font-mono text-xs tabular-nums text-ink"
                      />
                    </label>
                    <button
                      type="submit"
                      className="rounded border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-ink hover:border-accent/50 hover:text-accent"
                    >
                      Apply &amp; Preview
                    </button>
                  </form>
                </div>

                {/* Live Repaired Preview */}
                <div className="rounded border border-border bg-canvas p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 text-xs">
                    <span className="font-mono font-semibold text-ink">
                      Live Image Preview ({appliedDims ? `${appliedDims.width}x${appliedDims.height}` : `${structure.ihdr.width}x${structure.ihdr.height}`})
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {repairedPngBytes && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              triggerBytesDownload(
                                repairedPngBytes,
                                `${sourceMeta?.name.replace(/\.png$/i, '') || 'image'}_repaired.png`,
                                'image/png',
                              )
                            }
                            className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-1 text-[11px] text-ink hover:border-accent/50"
                          >
                            <Download className="h-3 w-3" />
                            Download Repaired
                          </button>
                          <button
                            type="button"
                            disabled={sendingRepaired}
                            onClick={() => void handleSendRepairedToTriage()}
                            className="inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2.5 py-1 text-[11px] font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                          >
                            {sendingRepaired ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3 w-3" />
                            )}
                            Send to Triage
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex min-h-44 items-center justify-center overflow-auto rounded border border-border/80 bg-surface/40 p-2">
                    {previewUrl ? (
                      <img
                        src={previewUrl}
                        alt="Repaired PNG preview"
                        className="max-h-72 max-w-full object-contain"
                      />
                    ) : (
                      <span className="text-xs text-muted">Preview unavailable</span>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* PNG Chunks Table */}
            {structure.format === 'png' && (
              <div className="space-y-3">
                {pngCheckFromJob && (
                  <div className="rounded border border-border bg-canvas p-3 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-ink">
                          pngcheck Validation ({pngCheckFromJob.summary ?? pngCheckFromJob.status})
                        </span>
                        <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[10px] text-accent">
                          {pngCheckFromJob.status}
                        </span>
                      </div>
                      <OutputActionBar
                        compact
                        value={pngCheckFromJob.output || pngCheckFromJob.errorOutput || ''}
                        label="pngcheck output"
                        onSendTo={onSendTo}
                      />
                    </div>
                    <pre className="max-h-28 overflow-auto font-mono text-[11px] text-muted">
                      {pngCheckFromJob.output || pngCheckFromJob.errorOutput || '(no output)'}
                    </pre>
                  </div>
                )}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono font-semibold uppercase tracking-wider text-muted">
                    PNG Chunks ({structure.chunks.length})
                    {structure.truncated ? ' (truncated chunk stream detected)' : ''}
                  </span>
                </div>
                <div className="max-h-72 overflow-auto rounded border border-border bg-canvas">
                  <table className="w-full text-left font-mono text-xs">
                    <thead className="sticky top-0 bg-surface text-[11px] text-muted">
                      <tr className="border-b border-border">
                        <th className="px-2.5 py-1.5">#</th>
                        <th className="px-2.5 py-1.5">Offset</th>
                        <th className="px-2.5 py-1.5">Type</th>
                        <th className="px-2.5 py-1.5">Length</th>
                        <th className="px-2.5 py-1.5">Stored CRC</th>
                        <th className="px-2.5 py-1.5">Computed CRC</th>
                        <th className="px-2.5 py-1.5">CRC Status</th>
                        <th className="px-2.5 py-1.5">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {structure.chunks.map((chunk) => (
                        <tr key={`${chunk.index}-${chunk.offset}`} className="hover:bg-subtle/40">
                          <td className="px-2.5 py-1 tabular-nums text-muted">{chunk.index}</td>
                          <td className="px-2.5 py-1 tabular-nums text-muted">
                            0x{chunk.offset.toString(16).toUpperCase()}
                          </td>
                          <td className="px-2.5 py-1 font-semibold text-accent">{chunk.type}</td>
                          <td className="px-2.5 py-1 tabular-nums text-ink">{chunk.length}</td>
                          <td className="px-2.5 py-1 tabular-nums text-muted">
                            {formatHex32(chunk.storedCrc)}
                          </td>
                          <td className="px-2.5 py-1 tabular-nums text-muted">
                            {formatHex32(chunk.computedCrc)}
                          </td>
                          <td className="px-2.5 py-1">
                            {chunk.crcValid ? (
                              <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] text-accent">
                                OK
                              </span>
                            ) : (
                              <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] text-red-300">
                                MISMATCH
                              </span>
                            )}
                          </td>
                          <td className="max-w-sm truncate px-2.5 py-1 text-ink">
                            {chunk.details || '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                </div>
              </div>
            )}

            {/* JPEG Markers, DQT & Preview */}
            {structure.format === 'jpeg' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-1.5 rounded border border-border bg-canvas px-3 py-2 font-mono text-[11px]">
                  <span className="text-muted">Markers:</span>
                  {structure.markerSummary.map((ms) => (
                    <span
                      key={ms.name}
                      className="rounded border border-border bg-surface px-1.5 py-0.5 text-ink"
                    >
                      {ms.name}: <span className="text-accent">{ms.count}</span>
                    </span>
                  ))}
                </div>

                {structure.dqtTables.length > 0 && (
                  <div className="space-y-2 rounded border border-border bg-canvas p-3">
                    <div className="text-xs font-semibold text-ink">
                      JPEG Quantization Tables (DQT: {structure.dqtTables.length})
                    </div>
                    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                      {structure.dqtTables.map((dqt) => (
                        <div
                          key={`${dqt.id}-${dqt.precisionBits}`}
                          className={`space-y-1.5 rounded border p-2.5 font-mono text-[11px] ${
                            dqt.isUnusedCandidate
                              ? 'border-amber-500/50 bg-amber-500/10'
                              : 'border-border bg-surface'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-accent">
                              Table ID {dqt.id} ({dqt.precisionBits}-bit, avg {dqt.avgValue})
                            </span>
                            {dqt.isUnusedCandidate && (
                              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-200">
                                Unused DQT ID (stego check)
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-muted">
                            LSB-8 hex: <span className="text-ink">{dqt.lsbHex}</span> | ASCII:{' '}
                            <span className="text-accent">{dqt.lsbAscii}</span>
                          </div>
                          <div className="grid grid-cols-8 gap-1 rounded bg-canvas p-1.5 text-center text-[10px] tabular-nums text-ink">
                            {dqt.values.map((v, idx) => (
                              <span key={idx}>{v}</span>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                <div className="max-h-72 overflow-auto rounded border border-border bg-canvas">
                  <table className="w-full text-left font-mono text-xs">
                    <thead className="sticky top-0 bg-surface text-[11px] text-muted">
                      <tr className="border-b border-border">
                        <th className="px-2.5 py-1.5">#</th>
                        <th className="px-2.5 py-1.5">Offset</th>
                        <th className="px-2.5 py-1.5">Marker</th>
                        <th className="px-2.5 py-1.5">Length</th>
                        <th className="px-2.5 py-1.5">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {structure.markers.map((m) => (
                        <tr key={`${m.index}-${m.offset}`} className="hover:bg-subtle/40">
                          <td className="px-2.5 py-1 tabular-nums text-muted">{m.index}</td>
                          <td className="px-2.5 py-1 tabular-nums text-muted">
                            0x{m.offset.toString(16).toUpperCase()}
                          </td>
                          <td className="px-2.5 py-1 font-semibold text-accent">
                            {m.name} ({m.marker})
                          </td>
                          <td className="px-2.5 py-1 tabular-nums text-ink">{m.length}</td>
                          <td className="max-w-xs truncate px-2.5 py-1 text-ink">
                            {m.details || '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="rounded border border-border bg-canvas p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-mono font-semibold text-ink">JPEG Preview</span>
                    {structure.comments.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          onSendTo('cyberchef', structure.comments.join('\n'), 'JPEG COM comments')
                        }
                        className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:text-ink"
                      >
                        <Send className="h-3 w-3" />
                        Send Comments to CyberChef
                      </button>
                    )}
                  </div>
                  <div className="flex min-h-44 items-center justify-center rounded border border-border/80 bg-surface/40 p-2">
                    {previewUrl ? (
                      <img
                        src={previewUrl}
                        alt="JPEG preview"
                        className="max-h-64 max-w-full object-contain"
                      />
                    ) : (
                      <span className="text-xs text-muted">Preview unavailable</span>
                    )}
                  </div>
                </div>
              </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
