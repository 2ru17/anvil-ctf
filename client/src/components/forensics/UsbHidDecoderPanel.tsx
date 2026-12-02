import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Binary,
  Download,
  Eraser,
  Keyboard,
  Loader2,
  Maximize2,
  MousePointer,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { decodePcapUsbHid } from '../../lib/apiClient';
import type { UsbHidResponse, WorkbenchTabId } from '../../types/api';
import { CopyButton } from '../CopyButton';

interface UsbHidDecoderPanelProps {
  jobId: string;
  relativePath?: string;
  onSendTo: (targetTab: WorkbenchTabId, payload: string, label?: string) => void;
}

export function UsbHidDecoderPanel({
  jobId,
  relativePath,
  onSendTo,
}: UsbHidDecoderPanelProps) {
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [data, setData] = useState<UsbHidResponse | null>(null);

  const [sourceFilter, setSourceFilter] = useState('');
  const [mouseByteOffset, setMouseByteOffset] = useState<0 | 1>(0);
  const [showRawKeys, setShowRawKeys] = useState(false);

  const [leftClickOnly, setLeftClickOnly] = useState(true);
  const [invertY, setInvertY] = useState(false);
  const [cleared, setCleared] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragLastRef = useRef<{ x: number; y: number } | null>(null);

  const runDecode = useCallback(
    async (nextSource = sourceFilter, nextMouseOffset = mouseByteOffset) => {
      if (!jobId) return;
      setLoading(true);
      setErrorMsg(null);
      setCleared(false);
      try {
        const res = await decodePcapUsbHid(jobId, {
          relativePath,
          sourceFilter: nextSource || undefined,
          mouseByteOffset: nextMouseOffset,
        });
        setData(res);
        setZoom(1);
        setPan({ x: 0, y: 0 });
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'USB HID decode failed');
      } finally {
        setLoading(false);
      }
    },
    [jobId, relativePath, sourceFilter, mouseByteOffset],
  );

  // Reset when capture changes
  useEffect(() => {
    setData(null);
    setSourceFilter('');
    setErrorMsg(null);
    setCleared(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [jobId, relativePath]);

  const drawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;

    ctx.fillStyle = '#0D1117';
    ctx.fillRect(0, 0, width, height);

    // Subtle coordinate grid
    ctx.strokeStyle = '#1F2630';
    ctx.lineWidth = 1;
    for (let gx = 0; gx < width; gx += 40) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, height);
      ctx.stroke();
    }
    for (let gy = 0; gy < height; gy += 40) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(width, gy);
      ctx.stroke();
    }

    if (cleared || !data || data.mouse.points.length === 0) return;

    const pts = data.mouse.points;
    const pad = 24;
    const b = data.mouse.bounds;
    const minY = invertY ? -b.maxY : b.minY;
    const maxY = invertY ? -b.minY : b.maxY;
    const spanX = Math.max(1, b.maxX - b.minX);
    const spanY = Math.max(1, maxY - minY);
    const baseScale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
    const scale = baseScale * zoom;

    const midX = (b.minX + b.maxX) / 2;
    const midY = (minY + maxY) / 2;

    const mapPoint = (px: number, pyRaw: number) => {
      const py = invertY ? -pyRaw : pyRaw;
      return {
        cx: width / 2 + (px - midX) * scale + pan.x,
        cy: height / 2 + (py - midY) * scale + pan.y,
      };
    };

    if (!leftClickOnly) {
      // Draw faint full cursor trajectory when not restricted to click-only
      ctx.strokeStyle = 'rgba(139, 148, 158, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 1) {
        const pt = pts[i]!;
        const { cx, cy } = mapPoint(pt.x, pt.y);
        if (i === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      }
      ctx.stroke();
    }

    // Draw primary strokes (left-click held, or all points when leftClickOnly is false)
    ctx.strokeStyle = '#4ADE80';
    ctx.fillStyle = '#4ADE80';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    let drawing = false;
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 1) {
      const pt = pts[i]!;
      const prev = i > 0 ? pts[i - 1]! : null;
      const active = leftClickOnly ? pt.leftClick : true;
      const { cx, cy } = mapPoint(pt.x, pt.y);

      if (active) {
        if (!drawing) {
          if (prev) {
            const p0 = mapPoint(prev.x, prev.y);
            ctx.moveTo(p0.cx, p0.cy);
            ctx.lineTo(cx, cy);
          } else {
            ctx.moveTo(cx, cy);
          }
          drawing = true;
        } else {
          ctx.lineTo(cx, cy);
        }
      } else {
        drawing = false;
      }
    }
    ctx.stroke();

    // Mark click points explicitly so stationary clicks / single-point dots remain visible
    if (leftClickOnly) {
      for (const pt of pts) {
        if (!pt.leftClick) continue;
        const { cx, cy } = mapPoint(pt.x, pt.y);
        ctx.fillRect(cx - 1, cy - 1, 2, 2);
      }
    }
  }, [cleared, data, invertY, leftClickOnly, pan, zoom]);

  useEffect(() => {
    drawCanvas();
  }, [drawCanvas]);

  function handleSavePng() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `usb-mouse-${jobId}.png`;
    a.click();
  }

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-surface p-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void runDecode()}
            className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Keyboard className="h-3.5 w-3.5" />}
            <span>{loading ? 'Extracting HID...' : 'Decode USB HID'}</span>
          </button>

          {data && data.sources.length > 0 && (
            <label className="flex items-center gap-1.5 text-muted">
              Device:
              <select
                value={sourceFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setSourceFilter(val);
                  void runDecode(val, mouseByteOffset);
                }}
                className="rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
              >
                <option value="">All sources ({data.sources.length})</option>
                {data.sources.map((s) => (
                  <option key={s.src} value={s.src}>
                    {s.src} ({s.count} pkts, {s.lengths.join('/')}B)
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="flex items-center gap-1.5 text-muted">
            Mouse layout:
            <select
              value={mouseByteOffset}
              onChange={(e) => {
                const nextOffset = Number(e.target.value) === 1 ? 1 : 0;
                setMouseByteOffset(nextOffset);
                if (data) void runDecode(sourceFilter, nextOffset);
              }}
              className="rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
            >
              <option value={0}>Standard [btn, dx, dy]</option>
              <option value={1}>Report-ID prefix [id, btn, dx, dy]</option>
            </select>
          </label>
        </div>

        {data && (
          <span className="font-mono text-[11px] tabular-nums text-muted">
            {data.totalReports} HID payloads | {data.keyboard.reportCount} kbd |{' '}
            {data.mouse.reportCount} mouse
          </span>
        )}
      </div>

      {errorMsg && (
        <div className="flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-red-300">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {data && !data.installed && (
        <div className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-200">
          {data.errorOutput || 'tshark is not installed on this host.'}
        </div>
      )}

      {data && data.installed && data.errorOutput && (
        <div className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 font-mono text-[11px] text-red-300">
          {data.errorOutput}
        </div>
      )}

      {!data && !loading && (
        <div className="rounded border border-dashed border-border bg-surface/50 px-4 py-6 text-center text-muted">
          Click <strong className="text-ink">Decode USB HID</strong> to extract <code className="font-mono">usbhid.data</code> and <code className="font-mono">usb.capdata</code> reports into reconstructed keystrokes and an interactive mouse trajectory plot.
        </div>
      )}

      {data && data.installed && !data.errorOutput && (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          {/* Keyboard Reconstructor */}
          <div className="rounded border border-border bg-surface p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
              <div className="flex items-center gap-2">
                <Keyboard className="h-3.5 w-3.5 text-accent" />
                <span className="font-mono font-semibold text-ink">
                  USB Keyboard Keystrokes ({data.keyboard.events.length}
                  {data.keyboard.truncatedEvents ? '+' : ''})
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <label className="inline-flex items-center gap-1 text-[11px] text-muted">
                  <input
                    type="checkbox"
                    checked={showRawKeys}
                    onChange={(e) => setShowRawKeys(e.target.checked)}
                    className="accent-accent"
                  />
                  Raw tokens
                </label>
                {(showRawKeys ? data.keyboard.rawText : data.keyboard.text) && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        onSendTo(
                          'cyberchef',
                          showRawKeys ? data.keyboard.rawText : data.keyboard.text,
                          'USB HID keystrokes',
                        )
                      }
                      className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-muted hover:text-ink"
                    >
                      <Binary className="h-3 w-3" />
                      CyberChef
                    </button>
                    <CopyButton
                      value={showRawKeys ? data.keyboard.rawText : data.keyboard.text}
                      label="Copy"
                    />
                  </>
                )}
              </div>
            </div>

            <pre className="max-h-72 min-h-36 overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-canvas p-2.5 font-mono text-xs leading-relaxed text-accent">
              {(showRawKeys ? data.keyboard.rawText : data.keyboard.text) ||
                '(no 8-byte USB keyboard keystrokes decoded)'}
            </pre>
          </div>

          {/* Mouse Trajectory Canvas */}
          <div className="rounded border border-border bg-surface p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
              <div className="flex items-center gap-2">
                <MousePointer className="h-3.5 w-3.5 text-accent" />
                <span className="font-mono font-semibold text-ink">
                  USB Mouse Path ({data.mouse.points.length} pts, {data.mouse.leftClickCount} left-hold)
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(20, z * 1.35))}
                  title="Zoom in"
                  className="rounded border border-border bg-canvas p-1 text-muted hover:text-ink"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.2, z / 1.35))}
                  title="Zoom out"
                  className="rounded border border-border bg-canvas p-1 text-muted hover:text-ink"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCleared(false);
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                  className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-muted hover:text-ink"
                >
                  <Maximize2 className="h-3 w-3" />
                  Fit
                </button>
                <button
                  type="button"
                  onClick={() => setCleared(true)}
                  className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-muted hover:text-ink"
                >
                  <Eraser className="h-3 w-3" />
                  Clear
                </button>
                <button
                  type="button"
                  onClick={handleSavePng}
                  className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-ink hover:border-accent/50"
                >
                  <Download className="h-3 w-3" />
                  PNG
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-[11px] text-ink">
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={leftClickOnly}
                  onChange={(e) => setLeftClickOnly(e.target.checked)}
                  className="accent-accent"
                />
                <span>Draw only while Left-Click held</span>
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={invertY}
                  onChange={(e) => setInvertY(e.target.checked)}
                  className="accent-accent"
                />
                <span>Invert Y-axis</span>
              </label>
              <span className="ml-auto font-mono text-muted">
                Zoom {zoom.toFixed(1)}x (drag to pan, wheel to zoom)
              </span>
            </div>

            <div className="overflow-hidden rounded border border-border bg-canvas">
              <canvas
                ref={canvasRef}
                width={640}
                height={320}
                onWheel={(e) => {
                  e.preventDefault();
                  const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
                  setZoom((z) => Math.max(0.2, Math.min(20, z * factor)));
                }}
                onMouseDown={(e) => {
                  setDragging(true);
                  dragLastRef.current = { x: e.clientX, y: e.clientY };
                }}
                onMouseMove={(e) => {
                  if (!dragging || !dragLastRef.current) return;
                  const dx = e.clientX - dragLastRef.current.x;
                  const dy = e.clientY - dragLastRef.current.y;
                  dragLastRef.current = { x: e.clientX, y: e.clientY };
                  setPan((p) => ({ x: p.x + dx, y: p.y + dy }));
                }}
                onMouseUp={() => {
                  setDragging(false);
                  dragLastRef.current = null;
                }}
                onMouseLeave={() => {
                  setDragging(false);
                  dragLastRef.current = null;
                }}
                className={`h-72 w-full ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
