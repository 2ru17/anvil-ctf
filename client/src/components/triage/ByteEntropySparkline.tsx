import { useMemo, useState } from 'react';
import { Activity } from 'lucide-react';
import type { ByteEntropyProfile, EntropyWindow } from '../../types/api';

interface ByteEntropySparklineProps {
  entropy?: ByteEntropyProfile;
  onJumpToOffset?: (offset: number) => void;
}

const VIEW_W = 640;
const VIEW_H = 84;
const PAD_X = 6;
const PAD_Y = 8;

export function ByteEntropySparkline({ entropy, onJumpToOffset }: ByteEntropySparklineProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const geometry = useMemo(() => {
    const bins = entropy?.bins ?? [];
    if (bins.length === 0) {
      return { linePoints: '', areaPoints: '', coords: [] as { x: number; y: number; bin: EntropyWindow }[] };
    }

    const usableW = VIEW_W - PAD_X * 2;
    const usableH = VIEW_H - PAD_Y * 2;
    const coords = bins.map((bin, idx) => {
      const ratio = bins.length === 1 ? 0.5 : idx / (bins.length - 1);
      const x = PAD_X + ratio * usableW;
      const y = PAD_Y + (1 - Math.max(0, Math.min(8, bin.entropy)) / 8) * usableH;
      return { x, y, bin };
    });

    const linePoints = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const firstX = coords[0]?.x ?? PAD_X;
    const lastX = coords[coords.length - 1]?.x ?? VIEW_W - PAD_X;
    const baseY = VIEW_H - PAD_Y;
    const areaPoints = `${firstX.toFixed(1)},${baseY} ${linePoints} ${lastX.toFixed(1)},${baseY}`;

    return { linePoints, areaPoints, coords };
  }, [entropy]);

  if (!entropy || entropy.fileSize === 0 || entropy.bins.length === 0) {
    return (
      <div className="rounded border border-border bg-canvas p-3 text-xs text-muted">
        <div className="flex items-center gap-2">
          <Activity className="h-3.5 w-3.5 text-muted" />
          <span className="font-mono font-semibold text-ink">Byte-Entropy Profile</span>
          <span>No bytes available for entropy analysis.</span>
        </div>
      </div>
    );
  }

  const thresholdY = PAD_Y + (1 - 7.2 / 8) * (VIEW_H - PAD_Y * 2);
  const midY = PAD_Y + (1 - 4.0 / 8) * (VIEW_H - PAD_Y * 2);
  const hovered = hoverIdx !== null ? geometry.coords[hoverIdx] ?? null : null;

  function handlePointerMove(e: React.MouseEvent<SVGSVGElement>) {
    if (geometry.coords.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * VIEW_W;
    const usableW = VIEW_W - PAD_X * 2;
    const norm = Math.max(0, Math.min(1, (relX - PAD_X) / usableW));
    const idx = Math.round(norm * (geometry.coords.length - 1));
    setHoverIdx(idx);
  }

  function handleClick() {
    if (hovered && onJumpToOffset) {
      onJumpToOffset(hovered.bin.offset);
    }
  }

  return (
    <div className="rounded border border-border bg-canvas p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <Activity className="h-3.5 w-3.5 text-accent" />
          <span className="font-mono font-semibold text-ink">Byte-Entropy Sparkline</span>
          <span className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-ink">
            overall {entropy.overall.toFixed(3)} b/B
          </span>
          <span className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted">
            max {entropy.max.toFixed(3)}
          </span>
          <span className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted">
            {entropy.windowSize}B win
          </span>
          <span
            className={`rounded border px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
              entropy.highEntropyCount > 0
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                : 'border-border bg-surface text-muted'
            }`}
          >
            {entropy.highEntropyCount} high (&gt;=7.2)
          </span>
        </div>

        <div className="font-mono text-[11px] tabular-nums text-muted">
          {hovered ? (
            <span className="text-ink">
              Offset: <span className="text-accent">0x{hovered.bin.offset.toString(16).toUpperCase()}</span> ({hovered.bin.offset}) | Len: {hovered.bin.length}B |{' '}
              <span className={hovered.bin.entropy >= 7.2 ? 'text-amber-300' : 'text-accent'}>
                {hovered.bin.entropy.toFixed(3)} b/B
              </span>
              {onJumpToOffset ? ' (click to jump)' : ''}
            </span>
          ) : (
            <span>Hover to inspect window; click to jump hex offset</span>
          )}
        </div>
      </div>

      <div className="relative overflow-hidden rounded border border-border/80 bg-surface/60">
        <svg
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          preserveAspectRatio="none"
          onMouseMove={handlePointerMove}
          onMouseLeave={() => setHoverIdx(null)}
          onClick={handleClick}
          className={`block h-20 w-full ${onJumpToOffset ? 'cursor-crosshair' : ''}`}
          role="img"
          aria-label="Byte entropy distribution sparkline"
        >
          <line
            x1={PAD_X}
            y1={midY}
            x2={VIEW_W - PAD_X}
            y2={midY}
            stroke="#2B3442"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
          <line
            x1={PAD_X}
            y1={thresholdY}
            x2={VIEW_W - PAD_X}
            y2={thresholdY}
            stroke="#F59E0B"
            strokeOpacity="0.65"
            strokeWidth="1"
            strokeDasharray="4 3"
          />
          <text
            x={VIEW_W - PAD_X - 2}
            y={Math.max(10, thresholdY - 2)}
            textAnchor="end"
            fill="#F59E0B"
            fontSize="8"
            fontFamily="monospace"
          >
            7.2
          </text>

          {geometry.areaPoints && (
            <polygon points={geometry.areaPoints} fill="#4ADE80" fillOpacity="0.14" />
          )}

          {geometry.coords.map((pt, idx) =>
            pt.bin.entropy >= 7.2 ? (
              <line
                key={`hi-${idx}`}
                x1={pt.x}
                y1={VIEW_H - PAD_Y}
                x2={pt.x}
                y2={pt.y}
                stroke={pt.bin.entropy >= 7.8 ? '#F87171' : '#F59E0B'}
                strokeOpacity="0.45"
                strokeWidth="2"
              />
            ) : null,
          )}

          {geometry.linePoints && (
            <polyline
              fill="none"
              stroke="#4ADE80"
              strokeWidth="1.5"
              strokeLinejoin="round"
              points={geometry.linePoints}
            />
          )}

          {hovered && (
            <>
              <line
                x1={hovered.x}
                y1={PAD_Y}
                x2={hovered.x}
                y2={VIEW_H - PAD_Y}
                stroke="#E6EDF3"
                strokeOpacity="0.5"
                strokeWidth="1"
              />
              <circle
                cx={hovered.x}
                cy={hovered.y}
                r="3"
                fill={hovered.bin.entropy >= 7.2 ? '#F59E0B' : '#4ADE80'}
                stroke="#0D1117"
                strokeWidth="1"
              />
            </>
          )}
        </svg>
      </div>
    </div>
  );
}
