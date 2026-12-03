import { loadArtifactImage } from '../../lib/artifacts';
import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileUp,
  Image as ImageIcon,
  Send,
  ZoomIn,
} from 'lucide-react';
import { OutputActionBar } from '../OutputActionBar';
import { SubTabEmptyState } from '../SubTabEmptyState';
import { buildJobFileRef } from '../../lib/apiClient';
import { bytesToHex } from '../../lib/encoding';
import type {
  SendToFileRef,
  SendToSubTab,
  TriageJob,
  WorkbenchTabId,
} from '../../types/api';

interface ImageBitPlanesLabProps {
  activeJob: TriageJob | null;
  incomingFileRef?: SendToFileRef;
  onJumpToTriage?: () => void;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

type PlaneMode =
  | 'full-color'
  | 'inverted'
  | 'red'
  | 'green'
  | 'blue'
  | 'alpha'
  | 'gray'
  | 'rgb-xor'
  | 'lsb-rgb';

const PLANE_MODES: { id: PlaneMode; label: string; usesBit: boolean }[] = [
  { id: 'full-color', label: 'Full Color', usesBit: false },
  { id: 'inverted', label: 'Inverted', usesBit: false },
  { id: 'lsb-rgb', label: 'RGB Planes', usesBit: true },
  { id: 'red', label: 'Red', usesBit: true },
  { id: 'green', label: 'Green', usesBit: true },
  { id: 'blue', label: 'Blue', usesBit: true },
  { id: 'alpha', label: 'Alpha', usesBit: true },
  { id: 'gray', label: 'Gray', usesBit: true },
  { id: 'rgb-xor', label: 'RGB XOR', usesBit: true },
];

export function ImageBitPlanesLab({
  activeJob,
  incomingFileRef,
  onJumpToTriage,
  onSendTo,
}: ImageBitPlanesLabProps) {
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const [localName, setLocalName] = useState<string | null>(null);
  const [sourcePreference, setSourcePreference] = useState<'auto' | 'local' | 'incoming' | 'job'>('auto');
  const [mode, setMode] = useState<PlaneMode>('full-color');
  const [bitIndex, setBitIndex] = useState<number>(0);
  const [zoomActual, setZoomActual] = useState(false);
  const [original, setOriginal] = useState<ImageData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // LSB Bitstream Extractor state
  const [extractChannels, setExtractChannels] = useState({ R: true, G: true, B: true, A: false });
  const [extractBit, setExtractBit] = useState(0);
  const [scanOrder, setScanOrder] = useState<'row' | 'col'>('row');
  const [bitOrder, setBitOrder] = useState<'msb' | 'lsb'>('msb');
  const [maxExtractBytes, setMaxExtractBytes] = useState(1024);
  const [extractedAscii, setExtractedAscii] = useState('');
  const [extractedHex, setExtractedHex] = useState('');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (incomingFileRef) {
      setSourcePreference('incoming');
    }
  }, [incomingFileRef]);

  useEffect(() => {
    return () => {
      if (localUrl) {
        URL.revokeObjectURL(localUrl);
      }
    };
  }, [localUrl]);

  const activeJobImageUrl =
    activeJob && (activeJob.identity.domainTags.includes('image') || sourcePreference === 'job')
      ? buildJobFileRef(activeJob.jobId, activeJob.inputRelativePath, activeJob.identity.sanitizedName)
          .inlineUrl
      : null;

  let activeSourceUrl: string | null = null;
  let activeSourceName = '';
  if (sourcePreference === 'local' && localUrl) {
    activeSourceUrl = localUrl;
    activeSourceName = localName ?? 'local-image';
  } else if (sourcePreference === 'incoming' && incomingFileRef) {
    activeSourceUrl = incomingFileRef.inlineUrl;
    activeSourceName = incomingFileRef.name;
  } else if (sourcePreference === 'job' && activeJobImageUrl && activeJob) {
    activeSourceUrl = activeJobImageUrl;
    activeSourceName = activeJob.identity.sanitizedName;
  } else if (incomingFileRef) {
    activeSourceUrl = incomingFileRef.inlineUrl;
    activeSourceName = incomingFileRef.name;
  } else if (activeJobImageUrl && activeJob) {
    activeSourceUrl = activeJobImageUrl;
    activeSourceName = activeJob.identity.sanitizedName;
  } else if (localUrl) {
    activeSourceUrl = localUrl;
    activeSourceName = localName ?? 'local-image';
  }

  function handleLocalFile(file: File | undefined) {
    if (!file) return;
    if (localUrl) {
      URL.revokeObjectURL(localUrl);
    }
    const nextUrl = URL.createObjectURL(file);
    setLocalUrl(nextUrl);
    setLocalName(file.name);
    setSourcePreference('local');
  }

  useEffect(() => {
    setOriginal(null);
    if (!activeSourceUrl) return;

    let cancelled = false;
    setLoadError(null);
    void loadArtifactImage(activeSourceUrl).then(img => {
      if (cancelled || !canvasRef.current) return;
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      ctx.drawImage(img, 0, 0);

      setOriginal(ctx.getImageData(0, 0, canvas.width, canvas.height));
    }).catch(() => {
      if (!cancelled) {
        setLoadError('Unable to decode image artifact into browser canvas.');
      }
    });

    return () => {
      cancelled = true;
    };
  }, [activeSourceUrl]);

  useEffect(() => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx || !original) return;
    if (mode === 'full-color') {
      ctx.putImageData(original, 0, 0);
      return;
    }

    const rendered = new ImageData(
      new Uint8ClampedArray(original.data),
      original.width,
      original.height,
    );
    const data = rendered.data;
    const mask = 1 << bitIndex;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      const a = data[i + 3] ?? 255;

      if (mode === 'inverted') {
        data[i] = 255 - r;
        data[i + 1] = 255 - g;
        data[i + 2] = 255 - b;
        data[i + 3] = a;
      } else if (mode === 'lsb-rgb') {
        data[i] = (r & mask) !== 0 ? 255 : 0;
        data[i + 1] = (g & mask) !== 0 ? 255 : 0;
        data[i + 2] = (b & mask) !== 0 ? 255 : 0;
        data[i + 3] = 255;
      } else if (mode === 'gray') {
        const luma = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
        const bit = (luma & mask) !== 0 ? 255 : 0;
        data[i] = bit;
        data[i + 1] = bit;
        data[i + 2] = bit;
        data[i + 3] = 255;
      } else if (mode === 'rgb-xor') {
        const xored = r ^ g ^ b;
        const bit = (xored & mask) !== 0 ? 255 : 0;
        data[i] = bit;
        data[i + 1] = bit;
        data[i + 2] = bit;
        data[i + 3] = 255;
      } else {
        const val = mode === 'red' ? r : mode === 'green' ? g : mode === 'blue' ? b : a;
        const bit = (val & mask) !== 0 ? 255 : 0;
        data[i] = bit;
        data[i + 1] = bit;
        data[i + 2] = bit;
        data[i + 3] = 255;
      }
    }

    ctx.putImageData(rendered, 0, 0);
  }, [original, mode, bitIndex]);

  function handleExtractBitstream() {
    const imgData = original;
    if (!imgData) return;

    const channelOffsets: number[] = [];
    if (extractChannels.R) channelOffsets.push(0);
    if (extractChannels.G) channelOffsets.push(1);
    if (extractChannels.B) channelOffsets.push(2);
    if (extractChannels.A) channelOffsets.push(3);
    if (channelOffsets.length === 0) return;

    const { width, height, data } = imgData;
    const mask = 1 << extractBit;
    const outBytes: number[] = [];
    let currentByte = 0;
    let bitCount = 0;

    const pushPixel = (pxOffset: number) => {
      for (const chOffset of channelOffsets) {
        const bit = ((data[pxOffset + chOffset] ?? 0) & mask) !== 0 ? 1 : 0;
        if (bitOrder === 'msb') {
          currentByte = (currentByte << 1) | bit;
        } else {
          currentByte |= bit << bitCount;
        }
        bitCount += 1;
        if (bitCount === 8) {
          outBytes.push(currentByte);
          currentByte = 0;
          bitCount = 0;
          if (outBytes.length >= maxExtractBytes) {
            return true;
          }
        }
      }
      return false;
    };

    if (scanOrder === 'row') {
      outerRow: for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          if (pushPixel((y * width + x) * 4)) break outerRow;
        }
      }
    } else {
      outerCol: for (let x = 0; x < width; x += 1) {
        for (let y = 0; y < height; y += 1) {
          if (pushPixel((y * width + x) * 4)) break outerCol;
        }
      }
    }

    const bytes = Uint8Array.from(outBytes);
    const ascii = Array.from(bytes, (b) =>
      (b >= 0x20 && b <= 0x7e) || b === 0x0a || b === 0x0d || b === 0x09
        ? String.fromCharCode(b)
        : '.',
    ).join('');
    setExtractedAscii(ascii);
    setExtractedHex(bytesToHex(bytes, ' '));
  }

  function handleDownloadCanvas() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const url = canvas.toDataURL('image/png');
    const link = document.createElement('a');
    link.href = url;
    link.download = `${activeSourceName || 'plane'}-${mode}-b${bitIndex}.png`;
    link.click();
  }

  const activeModeSpec = PLANE_MODES.find((m) => m.id === mode);

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <ImageIcon className="h-4 w-4 text-accent" />
            <div>
              <h2 className="text-sm font-semibold text-ink">RGB / Alpha Bit-Plane Stepper</h2>
              <p className="text-xs text-muted">
                Isolate bit planes 0 (LSB) to 7 (MSB), Gray bits, RGB XOR, Inverted, and extract LSB bitstreams.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeSourceName && (
              <span className="rounded border border-border bg-canvas px-2 py-0.5 font-mono text-[11px] text-ink">
                {activeSourceName}
              </span>
            )}
            {original && (
              <span className="rounded border border-border bg-canvas px-2 py-0.5 font-mono text-[11px] tabular-nums text-accent">
                {original.width}x{original.height}px
              </span>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                handleLocalFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas px-2.5 py-1 text-xs text-ink hover:border-accent/50"
            >
              <FileUp className="h-3.5 w-3.5 text-accent" />
              Load Image
            </button>
            {activeSourceUrl && (
              <>
                <button
                  type="button"
                  onClick={() => setZoomActual((z) => !z)}
                  className={`tactical-transition inline-flex items-center gap-1 rounded border px-2 py-1 text-xs ${
                    zoomActual
                      ? 'border-accent/60 bg-accent/15 text-accent'
                      : 'border-border bg-canvas text-muted hover:text-ink'
                  }`}
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                  {zoomActual ? '1:1' : 'Fit'}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadCanvas}
                  className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-1 text-xs text-muted hover:text-ink"
                >
                  <Download className="h-3.5 w-3.5" />
                  PNG
                </button>
              </>
            )}
          </div>
        </div>

        {!activeSourceUrl ? (
          <SubTabEmptyState
            title="No Image Loaded in Bit-Plane Lab"
            description="Drop a PNG, BMP, or JPEG image here, load the active triage job, or return to Triage."
            activeJob={activeJob}
            onLoadActiveJob={activeJob ? () => setSourcePreference('job') : undefined}
            onSelectLocalFile={() => fileInputRef.current?.click()}
            onDropFile={handleLocalFile}
            onJumpToTriage={onJumpToTriage}
            loadLocalLabel="Load Image"
          />
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {PLANE_MODES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setMode(item.id)}
                    className={`tactical-transition rounded border px-2.5 py-1 font-mono text-xs ${
                      mode === item.id
                        ? 'border-accent/60 bg-accent/15 text-accent'
                        : 'border-border bg-canvas text-muted hover:text-ink'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {activeModeSpec?.usesBit && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setBitIndex((b) => (b + 7) % 8)}
                    title="Previous bit plane"
                    className="rounded border border-border bg-canvas p-1 text-muted hover:text-ink"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  {[0, 1, 2, 3, 4, 5, 6, 7].map((bit) => (
                    <button
                      key={bit}
                      type="button"
                      onClick={() => setBitIndex(bit)}
                      className={`h-6 w-6 rounded border font-mono text-xs ${
                        bitIndex === bit
                          ? 'border-accent bg-accent/20 text-accent'
                          : 'border-border bg-canvas text-muted hover:text-ink'
                      }`}
                    >
                      {bit}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setBitIndex((b) => (b + 1) % 8)}
                    title="Next bit plane"
                    className="rounded border border-border bg-canvas p-1 text-muted hover:text-ink"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>

            {loadError ? (
              <div className="rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300">
                {loadError}
              </div>
            ) : (
              <div className="flex max-h-[460px] items-center justify-center overflow-auto rounded border border-border bg-canvas p-3">
                <canvas
                  ref={canvasRef}
                  style={{ imageRendering: zoomActual ? 'pixelated' : 'auto' }}
                  className={zoomActual ? 'max-w-none' : 'max-h-[420px] max-w-full object-contain'}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {activeSourceUrl && (
        <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-ink">
              LSB Bitstream Extractor
            </h3>
            <button
              type="button"
              onClick={handleExtractBitstream}
              className="tactical-transition rounded border border-accent/50 bg-accent/15 px-3 py-1 text-xs font-semibold text-accent hover:bg-accent/25"
            >
              Extract Bitstream
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-muted">Channels:</span>
              {(['R', 'G', 'B', 'A'] as const).map((ch) => (
                <label key={ch} className="inline-flex items-center gap-1 font-mono text-ink">
                  <input
                    type="checkbox"
                    checked={extractChannels[ch]}
                    onChange={(e) =>
                      setExtractChannels((prev) => ({ ...prev, [ch]: e.target.checked }))
                    }
                    className="accent-accent"
                  />
                  {ch}
                </label>
              ))}
            </div>

            <label className="flex items-center gap-1.5 text-muted">
              Bit:
              <select
                value={extractBit}
                onChange={(e) => setExtractBit(Number(e.target.value))}
                className="rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
              >
                {[0, 1, 2, 3, 4, 5, 6, 7].map((b) => (
                  <option key={b} value={b}>
                    Plane {b}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1.5 text-muted">
              Scan:
              <select
                value={scanOrder}
                onChange={(e) => setScanOrder(e.target.value as 'row' | 'col')}
                className="rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
              >
                <option value="row">Row-major (X then Y)</option>
                <option value="col">Col-major (Y then X)</option>
              </select>
            </label>

            <label className="flex items-center gap-1.5 text-muted">
              Order:
              <select
                value={bitOrder}
                onChange={(e) => setBitOrder(e.target.value as 'msb' | 'lsb')}
                className="rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
              >
                <option value="msb">MSB-first</option>
                <option value="lsb">LSB-first</option>
              </select>
            </label>

            <label className="flex items-center gap-1.5 text-muted">
              Max bytes:
              <select
                value={maxExtractBytes}
                onChange={(e) => setMaxExtractBytes(Number(e.target.value))}
                className="rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
              >
                {[256, 512, 1024, 4096, 8192].map((n) => (
                  <option key={n} value={n}>
                    {n} B
                  </option>
                ))}
              </select>
            </label>
          </div>

          {(extractedAscii || extractedHex) && (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <div className="rounded border border-border bg-canvas p-2.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                  <span>ASCII Preview</span>
                  <OutputActionBar
                    compact
                    value={extractedAscii}
                    label="LSB ASCII"
                    copyLabel="ASCII"
                    onSendTo={onSendTo}
                  />
                </div>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-ink">
                  {extractedAscii}
                </pre>
              </div>

              <div className="rounded border border-border bg-canvas p-2.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                  <span>Raw Hex Bytes</span>
                  <OutputActionBar
                    compact
                    value={extractedHex}
                    label="LSB Hex"
                    copyLabel="Hex"
                    onSendTo={onSendTo}
                    extra={
                      <button
                        type="button"
                        onClick={() =>
                          onSendTo('crypto', extractedHex, 'LSB Hex', { subTab: 'signatures' })
                        }
                        className="inline-flex items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 text-[10px] text-muted hover:text-ink"
                      >
                        <Send className="h-2.5 w-2.5" aria-hidden="true" />
                        Sig Radar
                      </button>
                    }
                  />
                </div>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-accent">
                  {extractedHex}
                </pre>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
