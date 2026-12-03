import { loadArtifactImage } from '../../lib/artifacts';
import { useEffect, useRef, useState } from 'react';
import {
  Download,
  Eye,
  EyeOff,
  FileUp,
  Layers,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { buildJobFileRef } from '../../lib/apiClient';
import { SubTabEmptyState } from '../SubTabEmptyState';
import type { SendToFileRef, TriageJob } from '../../types/api';

interface VisualCryptoLabProps {
  activeJob: TriageJob | null;
  incomingFileRef?: SendToFileRef;
  onJumpToTriage?: () => void;
}

type BlendMode = 'XOR' | 'AND' | 'OR' | 'DIFF' | 'SUB';

interface ShareLayer {
  id: string;
  name: string;
  img: HTMLImageElement;
  width: number;
  height: number;
  enabled: boolean;
  opacity: number;
  offsetX: number;
  offsetY: number;
}


export function VisualCryptoLab({
  activeJob,
  incomingFileRef,
  onJumpToTriage,
}: VisualCryptoLabProps) {
  const [shares, setShares] = useState<ShareLayer[]>([]);
  const [blendMode, setBlendMode] = useState<BlendMode>('XOR');
  const [invertOutput, setInvertOutput] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastRoutedKeyRef = useRef<string | null>(null);

  async function addImageFromUrl(src: string, name: string, revokeAfterLoad = false) {
    setErrorMsg(null);
    try {
      const img = await loadArtifactImage(src);
      setShares((prev) => [
        ...prev,
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name,
          img,
          width: img.naturalWidth,
          height: img.naturalHeight,
          enabled: true,
          opacity: 100,
          offsetX: 0,
          offsetY: 0,
        },
      ]);
      if (revokeAfterLoad) {
        URL.revokeObjectURL(src);
      }
    } catch {
      if (revokeAfterLoad) {
        URL.revokeObjectURL(src);
      }
      setErrorMsg(`Unable to load share "${name}".`);
    }
  }

  useEffect(() => {
    if (!incomingFileRef) return;
    const key = `${incomingFileRef.jobId}:${incomingFileRef.relativePath}`;
    if (lastRoutedKeyRef.current === key) return;
    lastRoutedKeyRef.current = key;
    void addImageFromUrl(incomingFileRef.inlineUrl, incomingFileRef.name);
  }, [incomingFileRef]);

  function handleFilesSelected(files: FileList | null) {
    if (!files) return;
    for (const file of Array.from(files)) {
      const url = URL.createObjectURL(file);
      void addImageFromUrl(url, file.name, true);
    }
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const enabledShares = shares.filter((s) => s.enabled);
    if (enabledShares.length === 0) {
      canvas.width = 1;
      canvas.height = 1;
      ctx.clearRect(0, 0, 1, 1);
      return;
    }

    const outW = Math.min(
      4096,
      Math.max(...enabledShares.map((s) => s.width)),
    );
    const outH = Math.min(
      4096,
      Math.max(...enabledShares.map((s) => s.height)),
    );

    canvas.width = outW;
    canvas.height = outH;

    const scratch = document.createElement('canvas');
    scratch.width = outW;
    scratch.height = outH;
    const sCtx = scratch.getContext('2d', { willReadFrequently: true });
    if (!sCtx) return;

    const buffers = enabledShares.map((share) => {
      sCtx.clearRect(0, 0, outW, outH);
      sCtx.drawImage(share.img, share.offsetX, share.offsetY);
      return {
        share,
        data: sCtx.getImageData(0, 0, outW, outH).data,
      };
    });

    const outImg = ctx.createImageData(outW, outH);
    const out = outImg.data;
    const firstBuf = buffers[0];
    if (!firstBuf) return;

    const totalPixels = outW * outH * 4;
    const op0 = firstBuf.share.opacity / 100;
    for (let i = 0; i < totalPixels; i += 4) {
      out[i] = Math.round((firstBuf.data[i] ?? 0) * op0);
      out[i + 1] = Math.round((firstBuf.data[i + 1] ?? 0) * op0);
      out[i + 2] = Math.round((firstBuf.data[i + 2] ?? 0) * op0);
      out[i + 3] = firstBuf.data[i + 3] ?? 255;
    }

    for (let idx = 1; idx < buffers.length; idx += 1) {
      const layer = buffers[idx];
      if (!layer) continue;
      const src = layer.data;
      const op = layer.share.opacity / 100;

      for (let i = 0; i < totalPixels; i += 4) {
        const srcAlpha = src[i + 3] ?? 0;
        if (srcAlpha === 0 && blendMode === 'AND') {
          continue;
        }

        for (let c = 0; c < 3; c += 1) {
          const a = out[i + c] ?? 0;
          const b = src[i + c] ?? 0;
          let combined = a;

          if (blendMode === 'XOR') {
            combined = a ^ b;
          } else if (blendMode === 'AND') {
            combined = a & b;
          } else if (blendMode === 'OR') {
            combined = a | b;
          } else if (blendMode === 'DIFF') {
            combined = Math.abs(a - b);
          } else if (blendMode === 'SUB') {
            combined = Math.max(0, a - b);
          }

          out[i + c] = Math.round(a * (1 - op) + combined * op);
        }
        out[i + 3] = Math.max(out[i + 3] ?? 0, srcAlpha);
      }
    }

    if (invertOutput) {
      for (let i = 0; i < totalPixels; i += 4) {
        out[i] = 255 - (out[i] ?? 0);
        out[i + 1] = 255 - (out[i + 1] ?? 0);
        out[i + 2] = 255 - (out[i + 2] ?? 0);
      }
    }

    ctx.putImageData(outImg, 0, 0);
  }, [shares, blendMode, invertOutput]);

  function updateShare(id: string, patch: Partial<ShareLayer>) {
    setShares((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }

  function handleExportPng() {
    const canvas = canvasRef.current;
    if (!canvas || shares.length === 0) return;
    const link = document.createElement('a');
    link.href = canvas.toDataURL('image/png');
    link.download = `visual-crypto-${blendMode.toLowerCase()}.png`;
    link.click();
  }

  const activeJobIsImage = Boolean(activeJob?.identity.domainTags.includes('image'));

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-accent" />
            <div>
              <h2 className="text-sm font-semibold text-ink">Visual Cryptography Combiner</h2>
              <p className="text-xs text-muted">
                Stack 2+ image shares and blend live with bitwise/pixel operations, opacity sliders, and X/Y nudge controls.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                handleFilesSelected(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25"
            >
              <FileUp className="h-3.5 w-3.5" />
              Add Share Images
            </button>
            {activeJob && activeJobIsImage && (
              <button
                type="button"
                onClick={() => {
                  const ref = buildJobFileRef(
                    activeJob.jobId,
                    activeJob.inputRelativePath,
                    activeJob.identity.sanitizedName,
                  );
                  void addImageFromUrl(ref.inlineUrl, ref.name);
                }}
                className="tactical-transition rounded border border-border bg-canvas px-2.5 py-1.5 text-xs text-ink hover:border-accent/50"
              >
                + Active Job Image
              </button>
            )}
            {shares.length > 0 && (
              <button
                type="button"
                onClick={handleExportPng}
                className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas px-2.5 py-1.5 text-xs text-muted hover:text-ink"
              >
                <Download className="h-3.5 w-3.5" />
                Export PNG
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted">Blend Mode:</span>
            {(['XOR', 'AND', 'OR', 'DIFF', 'SUB'] as BlendMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setBlendMode(mode)}
                className={`tactical-transition rounded border px-2.5 py-1 font-mono text-xs ${
                  blendMode === mode
                    ? 'border-accent/60 bg-accent/15 text-accent'
                    : 'border-border bg-canvas text-muted hover:text-ink'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-1.5 text-xs text-muted">
            <input
              type="checkbox"
              checked={invertOutput}
              onChange={(e) => setInvertOutput(e.target.checked)}
              className="accent-accent"
            />
            Invert Result Colors
          </label>
        </div>

        {errorMsg && (
          <div className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {errorMsg}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <div className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-muted">
              Shares ({shares.length})
            </div>

            {shares.length === 0 ? (
              <SubTabEmptyState
                title="No Image Shares Loaded"
                description="Drop 2 or more share PNGs here, add the active job image, or jump back to Triage."
                activeJob={activeJob}
                onLoadActiveJob={
                  activeJob
                    ? () => {
                        const ref = buildJobFileRef(
                          activeJob.jobId,
                          activeJob.inputRelativePath,
                          activeJob.identity.sanitizedName,
                        );
                        void addImageFromUrl(ref.inlineUrl, ref.name);
                      }
                    : undefined
                }
                onSelectLocalFile={() => fileInputRef.current?.click()}
                onDropFile={(file) => {
                  const url = URL.createObjectURL(file);
                  void addImageFromUrl(url, file.name, true);
                }}
                onJumpToTriage={onJumpToTriage}
                loadLocalLabel="Add Share Images"
              />
            ) : (
              <div className="max-h-[400px] space-y-2 overflow-y-auto pr-1">
                {shares.map((share, idx) => (
                  <div
                    key={share.id}
                    className="rounded border border-border bg-canvas p-3 space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-mono font-semibold text-ink">
                          #{idx + 1} {share.name}
                        </div>
                        <div className="font-mono text-[10px] tabular-nums text-muted">
                          {share.width}x{share.height}px
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => updateShare(share.id, { enabled: !share.enabled })}
                          title={share.enabled ? 'Hide share' : 'Show share'}
                          className={`rounded border p-1 ${
                            share.enabled
                              ? 'border-accent/40 bg-accent/10 text-accent'
                              : 'border-border bg-surface text-muted'
                          }`}
                        >
                          {share.enabled ? (
                            <Eye className="h-3.5 w-3.5" />
                          ) : (
                            <EyeOff className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            updateShare(share.id, { offsetX: 0, offsetY: 0, opacity: 100 })
                          }
                          title="Reset offset & opacity"
                          className="rounded border border-border bg-surface p-1 text-muted hover:text-ink"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setShares((prev) => prev.filter((item) => item.id !== share.id))
                          }
                          title="Remove share"
                          className="rounded border border-border bg-surface p-1 text-muted hover:text-red-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="w-14 text-[11px] text-muted">Opacity</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={share.opacity}
                        onChange={(e) =>
                          updateShare(share.id, { opacity: Number(e.target.value) })
                        }
                        className="flex-1 accent-accent"
                      />
                      <span className="w-9 text-right font-mono text-[11px] tabular-nums text-ink">
                        {share.opacity}%
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <NudgeAxis
                        axis="X"
                        value={share.offsetX}
                        onChange={(next) => updateShare(share.id, { offsetX: next })}
                      />
                      <NudgeAxis
                        axis="Y"
                        value={share.offsetY}
                        onChange={(next) => updateShare(share.id, { offsetY: next })}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleFilesSelected(e.dataTransfer.files);
            }}
            className="xl:col-span-2 flex min-h-[340px] items-center justify-center overflow-auto rounded border border-border bg-canvas p-3"
          >
            {shares.filter((s) => s.enabled).length === 0 ? (
              <span className="text-xs text-muted">
                Enable at least one share image to render blended output.
              </span>
            ) : (
              <canvas
                ref={canvasRef}
                className="max-h-[420px] max-w-full object-contain"
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function NudgeAxis({
  axis,
  value,
  onChange,
}: {
  axis: 'X' | 'Y';
  value: number;
  onChange: (next: number) => void;
}) {
  return (
    <div className="flex items-center gap-1 rounded border border-border bg-surface px-1.5 py-1">
      <span className="font-mono text-[10px] text-muted">{axis}</span>
      <button
        type="button"
        onClick={() => onChange(value - 1)}
        className="rounded border border-border bg-canvas px-1 font-mono text-[10px] text-muted hover:text-ink"
      >
        -1
      </button>
      <input
        type="number"
        value={value}
        onChange={(e) => onChange(Number.parseInt(e.target.value || '0', 10) || 0)}
        className="w-11 bg-transparent text-center font-mono text-[11px] tabular-nums text-ink focus:outline-none"
      />
      <button
        type="button"
        onClick={() => onChange(value + 1)}
        className="rounded border border-border bg-canvas px-1 font-mono text-[10px] text-muted hover:text-ink"
      >
        +1
      </button>
    </div>
  );
}
