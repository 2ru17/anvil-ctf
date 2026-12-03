import { loadArtifactImage } from '../../lib/artifacts';
import { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  CheckCircle2,
  FileUp,
  FlipHorizontal2,
  FlipVertical2,
  Grid,
  QrCode,
  RotateCw,
  Send,
  Trash2,
} from 'lucide-react';
import { buildJobFileRef } from '../../lib/apiClient';
import { OutputActionBar } from '../OutputActionBar';
import { SubTabEmptyState } from '../SubTabEmptyState';
import type { SendToFileRef, SendToSubTab, TriageJob, WorkbenchTabId } from '../../types/api';

interface QrReassemblerLabProps {
  activeJob?: TriageJob | null;
  incomingFileRef?: SendToFileRef;
  onJumpToTriage?: () => void;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

interface QrTile {
  id: string;
  name: string;
  img: HTMLImageElement;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
}


const BOARD_W = 560;
const BOARD_H = 560;

export function QrReassemblerLab({
  activeJob,
  incomingFileRef,
  onJumpToTriage,
  onSendTo,
}: QrReassemblerLabProps) {
  const [tiles, setTiles] = useState<QrTile[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [snapToGrid, setSnapToGrid] = useState(true);
  const [gridSize, setGridSize] = useState<number>(0); // 0 = auto from max tile dimension
  const [invertColors, setInvertColors] = useState(false);
  const [quietZone, setQuietZone] = useState(true);
  const [decodedText, setDecodedText] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const boardCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragStateRef = useRef<{
    tileId: string;
    startPointerX: number;
    startPointerY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const lastRoutedKeyRef = useRef<string | null>(null);

  const effectiveGrid =
    gridSize > 0
      ? gridSize
      : tiles.length > 0
        ? Math.max(8, Math.min(...tiles.map((t) => Math.min(t.width, t.height))))
        : 32;

  const snapCoord = useCallback(
    (val: number) => {
      if (!snapToGrid || effectiveGrid <= 1) return Math.round(val);
      return Math.round(val / effectiveGrid) * effectiveGrid;
    },
    [snapToGrid, effectiveGrid],
  );

  const addTileFromUrl = useCallback(
    async (src: string, name: string, revokeAfter = false) => {
      setErrorMsg(null);
      try {
        const img = await loadArtifactImage(src);
        setTiles((prev) => {
          const cols = Math.max(2, Math.ceil(Math.sqrt(prev.length + 1)));
          const idx = prev.length;
          const stepW = img.naturalWidth;
          const stepH = img.naturalHeight;
          const x = 32 + (idx % cols) * stepW;
          const y = 32 + Math.floor(idx / cols) * stepH;
          const nextTile: QrTile = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            name,
            img,
            x,
            y,
            width: img.naturalWidth,
            height: img.naturalHeight,
            rotation: 0,
            flipH: false,
            flipV: false,
          };
          setSelectedId(nextTile.id);
          return [...prev, nextTile];
        });
        if (revokeAfter) URL.revokeObjectURL(src);
      } catch {
        if (revokeAfter) URL.revokeObjectURL(src);
        setErrorMsg(`Unable to decode image tile "${name}".`);
      }
    },
    [],
  );

  useEffect(() => {
    if (!incomingFileRef) return;
    const key = `${incomingFileRef.jobId}:${incomingFileRef.relativePath}`;
    if (lastRoutedKeyRef.current === key) return;
    lastRoutedKeyRef.current = key;
    void addTileFromUrl(incomingFileRef.inlineUrl, incomingFileRef.name);
  }, [incomingFileRef, addTileFromUrl]);

  function handleFiles(files: FileList | null) {
    if (!files) return;
    for (const file of Array.from(files)) {
      const url = URL.createObjectURL(file);
      void addTileFromUrl(url, file.name, true);
    }
  }

  function autoArrangeGrid() {
    if (tiles.length === 0) return;
    const cols = Math.ceil(Math.sqrt(tiles.length));
    const cellW = Math.max(...tiles.map((t) => (t.rotation % 180 === 0 ? t.width : t.height)));
    const cellH = Math.max(...tiles.map((t) => (t.rotation % 180 === 0 ? t.height : t.width)));
    const pad = quietZone ? 32 : 0;

    setTiles((prev) =>
      prev.map((tile, idx) => ({
        ...tile,
        x: pad + (idx % cols) * cellW,
        y: pad + Math.floor(idx / cols) * cellH,
      })),
    );
  }

  function updateSelected(updater: (tile: QrTile) => QrTile) {
    if (!selectedId) return;
    setTiles((prev) => prev.map((t) => (t.id === selectedId ? updater(t) : t)));
  }

  // Render composite board and run offline jsQR decode
  useEffect(() => {
    const canvas = boardCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, BOARD_W, BOARD_H);

    // Subtle grid backdrop for assembly
    if (snapToGrid && effectiveGrid >= 8) {
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = 1;
      for (let gx = 0; gx <= BOARD_W; gx += effectiveGrid) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, BOARD_H);
        ctx.stroke();
      }
      for (let gy = 0; gy <= BOARD_H; gy += effectiveGrid) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(BOARD_W, gy);
        ctx.stroke();
      }
      ctx.restore();
    }

    if (tiles.length === 0) {
      setDecodedText(null);
      return;
    }

    // Build clean decode canvas without grid lines
    const decodeCanvas = document.createElement('canvas');
    decodeCanvas.width = BOARD_W;
    decodeCanvas.height = BOARD_H;
    const dCtx = decodeCanvas.getContext('2d', { willReadFrequently: true });
    if (!dCtx) return;

    dCtx.fillStyle = '#FFFFFF';
    dCtx.fillRect(0, 0, BOARD_W, BOARD_H);

    for (const tile of tiles) {
      const drawW = tile.rotation % 180 === 0 ? tile.width : tile.height;
      const drawH = tile.rotation % 180 === 0 ? tile.height : tile.width;

      const drawToTarget = (targetCtx: CanvasRenderingContext2D) => {
        targetCtx.save();
        targetCtx.translate(tile.x + drawW / 2, tile.y + drawH / 2);
        targetCtx.rotate((tile.rotation * Math.PI) / 180);
        targetCtx.scale(tile.flipH ? -1 : 1, tile.flipV ? -1 : 1);
        targetCtx.drawImage(tile.img, -tile.width / 2, -tile.height / 2);
        targetCtx.restore();
      };

      drawToTarget(dCtx);
      drawToTarget(ctx);
    }

    if (invertColors) {
      for (const targetCtx of [dCtx, ctx]) {
        const img = targetCtx.getImageData(0, 0, BOARD_W, BOARD_H);
        const px = img.data;
        for (let i = 0; i < px.length; i += 4) {
          px[i] = 255 - (px[i] ?? 0);
          px[i + 1] = 255 - (px[i + 1] ?? 0);
          px[i + 2] = 255 - (px[i + 2] ?? 0);
        }
        targetCtx.putImageData(img, 0, 0);
      }
    }

    // Add quiet zone border around bounding box of tiles on decodeCanvas if enabled
    const decodeData = dCtx.getImageData(0, 0, BOARD_W, BOARD_H);
    const result = jsQR(decodeData.data, BOARD_W, BOARD_H, {
      inversionAttempts: 'attemptBoth',
    });

    if (result && result.data) {
      setDecodedText(result.data);
      const loc = result.location;
      ctx.save();
      ctx.strokeStyle = '#4ADE80';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(loc.topLeftCorner.x, loc.topLeftCorner.y);
      ctx.lineTo(loc.topRightCorner.x, loc.topRightCorner.y);
      ctx.lineTo(loc.bottomRightCorner.x, loc.bottomRightCorner.y);
      ctx.lineTo(loc.bottomLeftCorner.x, loc.bottomLeftCorner.y);
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    } else {
      setDecodedText(null);
    }

    // Highlight selected tile
    const selectedTile = tiles.find((t) => t.id === selectedId);
    if (selectedTile) {
      const selW =
        selectedTile.rotation % 180 === 0 ? selectedTile.width : selectedTile.height;
      const selH =
        selectedTile.rotation % 180 === 0 ? selectedTile.height : selectedTile.width;
      ctx.save();
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(selectedTile.x, selectedTile.y, selW, selH);
      ctx.restore();
    }
  }, [tiles, selectedId, snapToGrid, effectiveGrid, invertColors]);

  function canvasCoordsFromEvent(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = BOARD_W / Math.max(1, rect.width);
    const scaleY = BOARD_H / Math.max(1, rect.height);
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const pt = canvasCoordsFromEvent(e);
    for (let i = tiles.length - 1; i >= 0; i -= 1) {
      const tile = tiles[i];
      if (!tile) continue;
      const w = tile.rotation % 180 === 0 ? tile.width : tile.height;
      const h = tile.rotation % 180 === 0 ? tile.height : tile.width;
      if (pt.x >= tile.x && pt.x <= tile.x + w && pt.y >= tile.y && pt.y <= tile.y + h) {
        setSelectedId(tile.id);
        dragStateRef.current = {
          tileId: tile.id,
          startPointerX: pt.x,
          startPointerY: pt.y,
          origX: tile.x,
          origY: tile.y,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }
    setSelectedId(null);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const drag = dragStateRef.current;
    if (!drag) return;
    const pt = canvasCoordsFromEvent(e);
    const dx = pt.x - drag.startPointerX;
    const dy = pt.y - drag.startPointerY;
    const nextX = snapCoord(drag.origX + dx);
    const nextY = snapCoord(drag.origY + dy);

    setTiles((prev) =>
      prev.map((t) => (t.id === drag.tileId ? { ...t, x: nextX, y: nextY } : t)),
    );
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (dragStateRef.current) {
      dragStateRef.current = null;
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }

  const selectedTile = tiles.find((t) => t.id === selectedId) ?? null;

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <QrCode className="h-4 w-4 text-accent" />
            <div>
              <h2 className="text-sm font-semibold text-ink">
                QR Code Reassembler &amp; Live Offline Decoder
              </h2>
              <p className="text-xs text-muted">
                Load sliced QR tiles, drag to snap on grid, rotate/flip/invert, and decode live via <code className="font-mono text-ink">jsQR</code>.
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
                handleFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25"
            >
              <FileUp className="h-3.5 w-3.5" />
              Add QR Tiles
            </button>
            {tiles.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={autoArrangeGrid}
                  className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2.5 py-1.5 text-xs text-ink hover:border-accent/50"
                >
                  <Grid className="h-3.5 w-3.5 text-accent" />
                  Auto-Tile Grid
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTiles([]);
                    setSelectedId(null);
                    setDecodedText(null);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2.5 py-1.5 text-xs text-muted hover:text-red-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clear
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs">
          <label className="inline-flex items-center gap-1.5 text-muted">
            <input
              type="checkbox"
              checked={snapToGrid}
              onChange={(e) => setSnapToGrid(e.target.checked)}
              className="accent-accent"
            />
            Snap to Grid ({effectiveGrid}px)
          </label>

          <label className="flex items-center gap-1.5 text-muted">
            Grid:
            <select
              value={gridSize}
              onChange={(e) => setGridSize(Number(e.target.value))}
              className="rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
            >
              <option value={0}>Auto (tile size)</option>
              <option value={8}>8 px</option>
              <option value={16}>16 px</option>
              <option value={32}>32 px</option>
              <option value={64}>64 px</option>
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 text-muted">
            <input
              type="checkbox"
              checked={invertColors}
              onChange={(e) => setInvertColors(e.target.checked)}
              className="accent-accent"
            />
            Invert Colors
          </label>

          <label className="inline-flex items-center gap-1.5 text-muted">
            <input
              type="checkbox"
              checked={quietZone}
              onChange={(e) => setQuietZone(e.target.checked)}
              className="accent-accent"
            />
            Auto-Tile Margin
          </label>
        </div>

        {errorMsg && (
          <div className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {errorMsg}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          {tiles.length === 0 ? (
            <div className="xl:col-span-2">
              <SubTabEmptyState
                title="No QR Image Tiles Loaded"
                description="Drop QR image tiles here, load the active triage job image, or jump to Triage."
                activeJob={activeJob}
                onLoadActiveJob={
                  activeJob
                    ? () => {
                        const ref = buildJobFileRef(
                          activeJob.jobId,
                          activeJob.inputRelativePath,
                          activeJob.identity.sanitizedName,
                        );
                        void addTileFromUrl(ref.inlineUrl, ref.name);
                      }
                    : undefined
                }
                onSelectLocalFile={() => fileInputRef.current?.click()}
                onDropFile={(file) => {
                  const url = URL.createObjectURL(file);
                  void addTileFromUrl(url, file.name, true);
                }}
                onJumpToTriage={onJumpToTriage}
                loadLocalLabel="Add Tile Images"
              />
            </div>
          ) : (
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                handleFiles(e.dataTransfer.files);
              }}
              className="xl:col-span-2 flex items-center justify-center overflow-auto rounded border border-border bg-canvas p-3"
            >
              <canvas
                ref={boardCanvasRef}
                width={BOARD_W}
                height={BOARD_H}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                className="max-h-[520px] max-w-full cursor-move rounded border border-border"
              />
            </div>
          )}

          <div className="space-y-3">
            <div className="rounded border border-border bg-canvas p-3 space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-muted">
                Live jsQR Result
              </div>
              {decodedText ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-accent">
                    <CheckCircle2 className="h-4 w-4" />
                    QR Code Decoded
                  </div>
                  <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all rounded border border-accent/40 bg-surface p-2 font-mono text-xs text-ink">
                    {decodedText}
                  </pre>
                  <OutputActionBar
                    compact
                    value={decodedText}
                    label="Decoded QR"
                    onSendTo={onSendTo}
                    extra={
                      /^https?:\/\//i.test(decodedText) ? (
                        <button
                          type="button"
                          onClick={() => onSendTo('web', decodedText, 'Decoded QR', { subTab: 'http' })}
                          className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-[10px] text-muted hover:text-ink"
                        >
                          <Send className="h-2.5 w-2.5" aria-hidden="true" />
                          HTTP Lab
                        </button>
                      ) : undefined
                    }
                  />
                </div>
              ) : (
                <p className="text-xs text-muted">
                  {tiles.length === 0
                    ? 'Drop QR image tiles onto the board to start assembling.'
                    : 'No valid QR symbol detected yet. Adjust tile placement, rotation, or invert colors.'}
                </p>
              )}
            </div>

            {selectedTile && (
              <div className="rounded border border-border bg-canvas p-3 space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="truncate font-mono font-semibold text-accent">
                    Selected: {selectedTile.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setTiles((prev) => prev.filter((t) => t.id !== selectedTile.id));
                      setSelectedId(null);
                    }}
                    className="text-muted hover:text-red-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      updateSelected((t) => ({
                        ...t,
                        rotation: ((t.rotation + 90) % 360) as 0 | 90 | 180 | 270,
                      }))
                    }
                    className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-1 text-[11px] text-ink hover:border-accent/50"
                  >
                    <RotateCw className="h-3 w-3" />
                    Rotate 90° ({selectedTile.rotation}°)
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSelected((t) => ({ ...t, flipH: !t.flipH }))}
                    className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
                      selectedTile.flipH
                        ? 'border-accent/60 bg-accent/15 text-accent'
                        : 'border-border bg-surface text-ink'
                    }`}
                  >
                    <FlipHorizontal2 className="h-3 w-3" />
                    Flip H
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSelected((t) => ({ ...t, flipV: !t.flipV }))}
                    className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
                      selectedTile.flipV
                        ? 'border-accent/60 bg-accent/15 text-accent'
                        : 'border-border bg-surface text-ink'
                    }`}
                  >
                    <FlipVertical2 className="h-3 w-3" />
                    Flip V
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                  <label className="flex items-center justify-between rounded border border-border bg-surface px-2 py-1">
                    <span className="text-muted">X</span>
                    <input
                      type="number"
                      value={selectedTile.x}
                      onChange={(e) =>
                        updateSelected((t) => ({
                          ...t,
                          x: Number.parseInt(e.target.value || '0', 10) || 0,
                        }))
                      }
                      className="w-16 bg-transparent text-right text-ink focus:outline-none"
                    />
                  </label>
                  <label className="flex items-center justify-between rounded border border-border bg-surface px-2 py-1">
                    <span className="text-muted">Y</span>
                    <input
                      type="number"
                      value={selectedTile.y}
                      onChange={(e) =>
                        updateSelected((t) => ({
                          ...t,
                          y: Number.parseInt(e.target.value || '0', 10) || 0,
                        }))
                      }
                      className="w-16 bg-transparent text-right text-ink focus:outline-none"
                    />
                  </label>
                </div>
              </div>
            )}

            {tiles.length > 0 && (
              <div className="rounded border border-border bg-canvas p-3 space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Loaded Tiles ({tiles.length})
                </div>
                <div className="max-h-40 space-y-1 overflow-y-auto">
                  {tiles.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSelectedId(t.id)}
                      className={`flex w-full items-center justify-between rounded border px-2 py-1 text-left font-mono text-[11px] ${
                        t.id === selectedId
                          ? 'border-accent/50 bg-subtle text-accent'
                          : 'border-border/60 bg-surface text-muted hover:text-ink'
                      }`}
                    >
                      <span className="truncate">{t.name}</span>
                      <span className="ml-2 shrink-0">
                        ({t.x},{t.y})
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
