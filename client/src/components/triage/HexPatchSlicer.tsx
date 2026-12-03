import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Loader2,
  RefreshCw,
  RotateCcw,
  Scissors,
  Wand2,
} from 'lucide-react';
import { fetchJobBytes, patchSliceJob } from '../../lib/apiClient';
import { formatBytes } from '../../lib/clipboard';
import { bytesToHex } from '../../lib/encoding';
import type {
  HexBytePatch,
  SendToFileRef,
  SendToSubTab,
  TriageJob,
  WorkbenchTabId,
} from '../../types/api';
import { OutputActionBar } from '../OutputActionBar';

interface HexPatchSlicerProps {
  job: TriageJob;
  jumpTarget?: { offset: number; seq: number } | null;
  onJobCreated: (job: TriageJob) => void;
  onSendTo?: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
  onRunCommandInTerminal?: (command: string) => void;
}

const PAGE_SIZE = 4096;

interface MagicPreset {
  label: string;
  bytes: number[];
  hexPreview: string;
}

const MAGIC_PRESETS: MagicPreset[] = [
  { label: 'PNG', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], hexPreview: '89 50 4E 47 0D 0A 1A 0A' },
  { label: 'JPEG', bytes: [0xff, 0xd8, 0xff, 0xe0], hexPreview: 'FF D8 FF E0' },
  { label: 'GIF', bytes: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], hexPreview: '47 49 46 38 39 61' },
  { label: 'PDF', bytes: [0x25, 0x50, 0x44, 0x46, 0x2d], hexPreview: '25 50 44 46 2D' },
  { label: 'ZIP', bytes: [0x50, 0x4b, 0x03, 0x04], hexPreview: '50 4B 03 04' },
  { label: 'RAR', bytes: [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00], hexPreview: '52 61 72 21 1A 07 00' },
  { label: 'GZIP', bytes: [0x1f, 0x8b, 0x08], hexPreview: '1F 8B 08' },
  { label: 'ELF', bytes: [0x7f, 0x45, 0x4c, 0x46], hexPreview: '7F 45 4C 46' },
];

function parseOffsetInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^0x[0-9a-fA-F]+$/i.test(trimmed)) {
    const val = Number.parseInt(trimmed.slice(2), 16);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  if (/^\d+$/.test(trimmed)) {
    const val = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  return null;
}

function formatHexOffset(offset: number): string {
  return `0x${offset.toString(16).toUpperCase()}`;
}

function coalescePatches(patchesMap: Map<number, number>): HexBytePatch[] {
  if (patchesMap.size === 0) return [];
  const sortedOffsets = Array.from(patchesMap.keys()).sort((a, b) => a - b);
  const runs: HexBytePatch[] = [];
  let runStart = sortedOffsets[0]!;
  let hex = (patchesMap.get(runStart) ?? 0).toString(16).padStart(2, '0');
  let prev = runStart;

  for (let i = 1; i < sortedOffsets.length; i += 1) {
    const offset = sortedOffsets[i]!;
    const byteHex = (patchesMap.get(offset) ?? 0).toString(16).padStart(2, '0');
    if (offset === prev + 1 && hex.length < 131_072) {
      hex += byteHex;
      prev = offset;
    } else {
      runs.push({ offset: runStart, hex });
      runStart = offset;
      hex = byteHex;
      prev = offset;
    }
  }
  runs.push({ offset: runStart, hex });
  return runs;
}

export function HexPatchSlicer({
  job,
  jumpTarget,
  onJobCreated,
  onSendTo,
  onRunCommandInTerminal,
}: HexPatchSlicerProps) {
  const fileSize = job.identity.sizeBytes;
  const [pageOffset, setPageOffset] = useState(0);
  const [pageBytes, setPageBytes] = useState<Uint8Array>(new Uint8Array(0));
  const [loadingPage, setLoadingPage] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  const [patches, setPatches] = useState<Map<number, number>>(() => new Map());
  const [selectedOffset, setSelectedOffset] = useState<number | null>(null);
  const [editingDraft, setEditingDraft] = useState<string>('');
  const [jumpInput, setJumpInput] = useState('0x0');

  const [startInput, setStartInput] = useState('0x0');
  const [endInput, setEndInput] = useState(() => formatHexOffset(fileSize));
  const [outputFilename, setOutputFilename] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const inlineEditRef = useRef<HTMLInputElement | null>(null);

  // Reset editor state when active job changes
  useEffect(() => {
    setPageOffset(0);
    setPatches(new Map());
    setSelectedOffset(null);
    setEditingDraft('');
    setJumpInput('0x0');
    setStartInput('0x0');
    setEndInput(formatHexOffset(job.identity.sizeBytes));
    setOutputFilename('');
    setActionError(null);
    setPageError(null);
  }, [job.jobId, job.identity.sizeBytes]);

  // Jump from entropy sparkline click
  useEffect(() => {
    if (!jumpTarget || fileSize === 0) return;
    const clamped = Math.max(0, Math.min(fileSize - 1, jumpTarget.offset));
    const alignedPage = Math.floor(clamped / PAGE_SIZE) * PAGE_SIZE;
    setPageOffset(alignedPage);
    setSelectedOffset(clamped);
    setJumpInput(formatHexOffset(clamped));
  }, [jumpTarget, fileSize]);

  // Fetch current 4KB window from backend
  useEffect(() => {
    if (fileSize === 0) {
      setPageBytes(new Uint8Array(0));
      return;
    }

    let cancelled = false;
    setLoadingPage(true);
    setPageError(null);

    void fetchJobBytes(job.jobId, {
      offset: pageOffset,
      length: PAGE_SIZE,
      relativePath: job.inputRelativePath,
    })
      .then((res) => {
        if (cancelled) return;
        const count = Math.floor(res.hex.length / 2);
        const bytes = new Uint8Array(count);
        for (let i = 0; i < count; i += 1) {
          bytes[i] = Number.parseInt(res.hex.slice(i * 2, i * 2 + 2), 16);
        }
        setPageBytes(bytes);
      })
      .catch((err) => {
        if (cancelled) return;
        setPageError(err instanceof Error ? err.message : 'Failed to load byte page');
      })
      .finally(() => {
        if (!cancelled) setLoadingPage(false);
      });

    return () => {
      cancelled = true;
    };
  }, [job.jobId, job.inputRelativePath, pageOffset, fileSize]);

  const getEffectiveByte = useCallback(
    (absOffset: number, fallbackOriginal: number): number => {
      const patched = patches.get(absOffset);
      return patched !== undefined ? patched : fallbackOriginal;
    },
    [patches],
  );

  const selectByte = useCallback(
    (absOffset: number) => {
      if (absOffset < 0 || absOffset >= fileSize) return;
      const targetPage = Math.floor(absOffset / PAGE_SIZE) * PAGE_SIZE;
      if (targetPage !== pageOffset) {
        setPageOffset(targetPage);
      }
      setSelectedOffset(absOffset);
      const localIdx = absOffset - pageOffset;
      const orig = localIdx >= 0 && localIdx < pageBytes.length ? pageBytes[localIdx]! : 0;
      const eff = getEffectiveByte(absOffset, orig);
      setEditingDraft(eff.toString(16).padStart(2, '0').toUpperCase());
    },
    [fileSize, pageOffset, pageBytes, getEffectiveByte],
  );

  useEffect(() => {
    if (selectedOffset !== null && selectedOffset >= pageOffset && selectedOffset < pageOffset + pageBytes.length) {
      const localIdx = selectedOffset - pageOffset;
      const orig = pageBytes[localIdx] ?? 0;
      const eff = getEffectiveByte(selectedOffset, orig);
      setEditingDraft(eff.toString(16).padStart(2, '0').toUpperCase());
      inlineEditRef.current?.focus();
      inlineEditRef.current?.select();
    }
  }, [selectedOffset, pageOffset, pageBytes, getEffectiveByte]);

  function commitBytePatch(absOffset: number, val: number) {
    setPatches((prev) => {
      const next = new Map(prev);
      const localIdx = absOffset - pageOffset;
      if (localIdx >= 0 && localIdx < pageBytes.length && pageBytes[localIdx] === val) {
        next.delete(absOffset);
      } else {
        next.set(absOffset, val);
      }
      return next;
    });
  }

  function handleInlineInputChange(raw: string, absOffset: number) {
    const clean = raw.replace(/[^0-9a-fA-F]/g, '').toUpperCase().slice(0, 2);
    setEditingDraft(clean);
    if (clean.length === 2) {
      const val = Number.parseInt(clean, 16);
      commitBytePatch(absOffset, val);
      if (absOffset + 1 < fileSize) {
        selectByte(absOffset + 1);
      }
    }
  }

  function handleInlineKeyDown(e: React.KeyboardEvent<HTMLInputElement>, absOffset: number) {
    if (e.key === 'Escape') {
      e.preventDefault();
      setSelectedOffset(null);
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (absOffset + 1 < fileSize) selectByte(absOffset + 1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (absOffset - 1 >= 0) selectByte(absOffset - 1);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (absOffset + 16 < fileSize) selectByte(absOffset + 16);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (absOffset - 16 >= 0) selectByte(absOffset - 16);
    }
  }

  function applyMagicPreset(preset: MagicPreset) {
    setActionError(null);
    if (fileSize < preset.bytes.length) {
      setActionError(
        `File is only ${fileSize} bytes; cannot apply ${preset.label} header (${preset.bytes.length} bytes).`,
      );
      return;
    }
    setPatches((prev) => {
      const next = new Map(prev);
      preset.bytes.forEach((b, idx) => {
        if (pageOffset === 0 && idx < pageBytes.length && pageBytes[idx] === b) {
          next.delete(idx);
        } else {
          next.set(idx, b);
        }
      });
      return next;
    });
    setPageOffset(0);
    setSelectedOffset(0);
  }

  function handleJumpSubmit(e: React.FormEvent) {
    e.preventDefault();
    setActionError(null);
    const parsed = parseOffsetInput(jumpInput);
    if (parsed === null || parsed >= fileSize) {
      setActionError(`Offset must be between 0 and ${formatHexOffset(Math.max(0, fileSize - 1))}.`);
      return;
    }
    selectByte(parsed);
  }

  const parsedStart = parseOffsetInput(startInput);
  const parsedEnd = parseOffsetInput(endInput);
  const sliceValid =
    fileSize > 0 &&
    parsedStart !== null &&
    parsedEnd !== null &&
    parsedStart >= 0 &&
    parsedEnd <= fileSize &&
    parsedStart < parsedEnd;
  const sliceSize = sliceValid ? parsedEnd - parsedStart : 0;
  const isSliced = sliceValid && (parsedStart > 0 || parsedEnd < fileSize);
  const hasModifications = patches.size > 0 || isSliced;

  async function handlePatchSliceSubmit() {
    if (!sliceValid || !hasModifications) return;
    setActionError(null);
    setSubmitting(true);
    try {
      const coalesced = coalescePatches(patches);
      const newJob = await patchSliceJob(job.jobId, {
        relativePath: job.inputRelativePath,
        patches: coalesced.length > 0 ? coalesced : undefined,
        startOffset: parsedStart,
        endOffset: parsedEnd,
        filename: outputFilename.trim() || undefined,
      });
      onJobCreated(newJob);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to patch/slice file');
    } finally {
      setSubmitting(false);
    }
  }

  const rows = useMemo(() => {
    const out: { rowOffset: number; bytes: number[] }[] = [];
    for (let i = 0; i < pageBytes.length; i += 16) {
      const slice: number[] = [];
      for (let j = 0; j < 16 && i + j < pageBytes.length; j += 1) {
        slice.push(pageBytes[i + j]!);
      }
      out.push({ rowOffset: pageOffset + i, bytes: slice });
    }
    return out;
  }, [pageBytes, pageOffset]);

  const totalPages = Math.max(1, Math.ceil(fileSize / PAGE_SIZE));
  const currentPage = Math.floor(pageOffset / PAGE_SIZE) + 1;
  const pageHex = useMemo(() => {
    if (pageBytes.length === 0) return '';
    const effective = new Uint8Array(pageBytes.length);
    for (let i = 0; i < pageBytes.length; i += 1) {
      effective[i] = getEffectiveByte(pageOffset + i, pageBytes[i] ?? 0);
    }
    return bytesToHex(effective, ' ');
  }, [pageBytes, pageOffset, getEffectiveByte]);

  if (fileSize === 0) {
    return (
      <div className="rounded border border-border bg-canvas p-3 text-xs text-muted">
        Interactive hex patcher/slicer is unavailable for an empty (0-byte) file.
      </div>
    );
  }

  return (
    <div className="rounded border border-border bg-canvas p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Scissors className="h-4 w-4 text-accent" />
          <span className="font-mono text-xs font-semibold text-ink">
            Interactive Hex Patcher &amp; Offset Slicer
          </span>
          <span className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted">
            {formatBytes(fileSize)} ({fileSize} B)
          </span>
          {patches.size > 0 && (
            <span className="rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-amber-300">
              {patches.size} byte patch{patches.size === 1 ? '' : 'es'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {pageHex && (
            <OutputActionBar
              compact
              value={pageHex}
              label={`Hex page ${formatHexOffset(pageOffset)}`}
              copyLabel="Copy Hex"
              onSendTo={onSendTo}
              onRunInTerminal={onRunCommandInTerminal}
              terminalCommand={`xxd -s ${pageOffset} -l ${pageBytes.length} -- ${job.inputRelativePath}`}
            />
          )}
          {patches.size > 0 && (
            <button
              type="button"
              onClick={() => {
                setPatches(new Map());
                setSelectedOffset(null);
              }}
              className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-1 text-[11px] text-muted hover:text-ink"
            >
              <RotateCcw className="h-3 w-3" />
              Reset Patches
            </button>
          )}
        </div>
      </div>

      {/* Magic-Byte Repair Presets */}
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted">
          <Wand2 className="h-3 w-3 text-accent" />
          Magic Repair @ 0x00:
        </span>
        {MAGIC_PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            disabled={fileSize < preset.bytes.length}
            onClick={() => applyMagicPreset(preset)}
            title={`Patch offset 0x00 with ${preset.hexPreview}`}
            className="tactical-transition rounded border border-border bg-surface px-2 py-0.5 font-mono text-[11px] text-ink hover:border-accent/50 hover:text-accent disabled:opacity-40"
          >
            {preset.label}
          </button>
        ))}
      </div>

      {/* Paging & Jump Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-surface/60 px-2.5 py-1.5 text-xs">
        <form onSubmit={handleJumpSubmit} className="flex items-center gap-1.5">
          <label className="font-mono text-[11px] text-muted" htmlFor="hex-jump-input">
            Offset:
          </label>
          <input
            id="hex-jump-input"
            type="text"
            value={jumpInput}
            onChange={(e) => setJumpInput(e.target.value)}
            placeholder="0x100 or 256"
            className="w-28 rounded border border-border bg-canvas px-2 py-0.5 font-mono text-xs text-ink focus:border-accent/60 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded border border-border bg-canvas px-2 py-0.5 font-mono text-[11px] text-ink hover:border-accent/50 hover:text-accent"
          >
            Jump
          </button>
        </form>

        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-muted">
          <span>
            Showing {formatHexOffset(pageOffset)} -{' '}
            {formatHexOffset(Math.max(pageOffset, pageOffset + pageBytes.length - 1))}
          </span>
          <button
            type="button"
            disabled={pageOffset === 0 || loadingPage}
            onClick={() => setPageOffset((p) => Math.max(0, p - PAGE_SIZE))}
            className="rounded border border-border bg-canvas p-1 text-ink hover:border-accent/50 disabled:opacity-40"
            aria-label="Previous 4KB page"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <span>
            {currentPage}/{totalPages}
          </span>
          <button
            type="button"
            disabled={pageOffset + PAGE_SIZE >= fileSize || loadingPage}
            onClick={() => setPageOffset((p) => p + PAGE_SIZE)}
            className="rounded border border-border bg-canvas p-1 text-ink hover:border-accent/50 disabled:opacity-40"
            aria-label="Next 4KB page"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {pageError && (
        <div className="flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{pageError}</span>
        </div>
      )}

      {/* Interactive Hex Grid */}
      <div className="max-h-80 overflow-auto rounded border border-border bg-surface/40 p-2 font-mono text-xs">
        {loadingPage ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent" />
            Loading byte window...
          </div>
        ) : (
          <div className="min-w-[660px] space-y-0.5">
            {rows.map((row) => {
              const asciiChars: { char: string; patched: boolean }[] = [];
              for (let j = 0; j < row.bytes.length; j += 1) {
                const abs = row.rowOffset + j;
                const orig = row.bytes[j]!;
                const val = getEffectiveByte(abs, orig);
                asciiChars.push({
                  char: val >= 0x20 && val <= 0x7e ? String.fromCharCode(val) : '.',
                  patched: patches.has(abs),
                });
              }

              return (
                <div
                  key={row.rowOffset}
                  className="flex items-center gap-3 rounded px-1.5 py-0.5 hover:bg-subtle/30"
                >
                  <span className="w-16 shrink-0 select-none tabular-nums text-muted">
                    {row.rowOffset.toString(16).padStart(8, '0')}
                  </span>

                  <div className="flex flex-1 items-center gap-1">
                    {Array.from({ length: 16 }, (_, colIdx) => {
                      const gapClass = colIdx === 8 ? 'ml-2' : '';
                      if (colIdx >= row.bytes.length) {
                        return (
                          <span key={colIdx} className={`inline-block w-6 text-center ${gapClass}`}>
                            {'  '}
                          </span>
                        );
                      }
                      const abs = row.rowOffset + colIdx;
                      const orig = row.bytes[colIdx]!;
                      const isPatched = patches.has(abs);
                      const eff = getEffectiveByte(abs, orig);
                      const isSelected = selectedOffset === abs;

                      if (isSelected) {
                        return (
                          <input
                            key={colIdx}
                            ref={inlineEditRef}
                            type="text"
                            maxLength={2}
                            value={editingDraft}
                            onChange={(e) => handleInlineInputChange(e.target.value, abs)}
                            onKeyDown={(e) => handleInlineKeyDown(e, abs)}
                            aria-label={`Hex byte at offset ${formatHexOffset(abs)}`}
                            className={`w-6 rounded border border-accent bg-canvas px-0.5 text-center font-mono text-xs uppercase text-accent focus:outline-none ${gapClass}`}
                          />
                        );
                      }

                      return (
                        <button
                          key={colIdx}
                          type="button"
                          onClick={() => selectByte(abs)}
                          title={`Offset ${formatHexOffset(abs)} (${abs}) | Orig 0x${orig.toString(16).padStart(2, '0').toUpperCase()}`}
                          className={`w-6 rounded text-center uppercase transition-colors ${gapClass} ${
                            isPatched
                              ? 'bg-amber-500/20 font-semibold text-amber-300'
                              : 'text-ink hover:bg-subtle hover:text-accent'
                          }`}
                        >
                          {eff.toString(16).padStart(2, '0')}
                        </button>
                      );
                    })}
                  </div>

                  <div className="w-36 shrink-0 select-none border-l border-border/70 pl-2 text-[11px] tracking-tight">
                    {asciiChars.map((item, idx) => (
                      <span
                        key={idx}
                        className={item.patched ? 'font-semibold text-amber-300' : 'text-muted'}
                      >
                        {item.char}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected Byte Status */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-muted">
        <div>
          {selectedOffset !== null ? (
            <span>
              Selected: <span className="text-accent">{formatHexOffset(selectedOffset)}</span> ({selectedOffset}) | type 2 hex digits to patch, arrows to move
            </span>
          ) : (
            <span>Click any byte in the grid above to edit in place.</span>
          )}
        </div>
        {selectedOffset !== null && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setStartInput(formatHexOffset(selectedOffset))}
              className="rounded border border-border bg-surface px-2 py-0.5 text-ink hover:border-accent/50 hover:text-accent"
            >
              Set Start = Selected
            </button>
            <button
              type="button"
              onClick={() => setEndInput(formatHexOffset(Math.min(fileSize, selectedOffset + 1)))}
              className="rounded border border-border bg-surface px-2 py-0.5 text-ink hover:border-accent/50 hover:text-accent"
            >
              Set End = Selected + 1
            </button>
          </div>
        )}
      </div>

      {/* Offset Range Slicer & Re-Triage */}
      <div className="flex flex-wrap items-end justify-between gap-3 rounded border border-border bg-surface/60 p-2.5 text-xs">
        <div className="flex flex-wrap items-end gap-2.5">
          <label className="space-y-1">
            <span className="block font-mono text-[10px] uppercase text-muted">Start Offset</span>
            <input
              type="text"
              value={startInput}
              onChange={(e) => setStartInput(e.target.value)}
              placeholder="0x0"
              className="w-28 rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink focus:border-accent/60 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="block font-mono text-[10px] uppercase text-muted">End Offset (excl.)</span>
            <input
              type="text"
              value={endInput}
              onChange={(e) => setEndInput(e.target.value)}
              placeholder={formatHexOffset(fileSize)}
              className="w-28 rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink focus:border-accent/60 focus:outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="block font-mono text-[10px] uppercase text-muted">Output Name (optional)</span>
            <input
              type="text"
              value={outputFilename}
              onChange={(e) => setOutputFilename(e.target.value)}
              placeholder="auto-named"
              className="w-40 rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
            />
          </label>
          <button
            type="button"
            onClick={() => {
              setStartInput('0x0');
              setEndInput(formatHexOffset(fileSize));
            }}
            className="rounded border border-border bg-canvas px-2 py-1 font-mono text-[11px] text-muted hover:text-ink"
          >
            Full Range
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <span
            className={`font-mono text-[11px] tabular-nums ${
              sliceValid ? 'text-muted' : 'text-red-300'
            }`}
          >
            {sliceValid ? `Output: ${formatBytes(sliceSize)} (${sliceSize} B)` : 'Invalid slice range'}
          </span>

          <button
            type="button"
            disabled={!sliceValid || !hasModifications || submitting}
            onClick={() => void handlePatchSliceSubmit()}
            className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-45"
          >
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>{submitting ? 'Re-Triaging...' : 'Re-Triage Patched File'}</span>
          </button>
        </div>
      </div>

      {actionError && (
        <div className="flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}
    </div>
  );
}
