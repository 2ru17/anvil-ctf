import { MapPin, Send } from 'lucide-react';
import { CopyButton } from '../CopyButton';
import type { ParsedExifGps } from '../../lib/exifGps';
import type { SendToFileRef, SendToSubTab, WorkbenchTabId } from '../../types/api';

// Simplified equirectangular continent outlines (720x360 projection: x=(lon+180)*2, y=(90-lat)*2)
const CONTINENT_PATHS = [
  // North America
  'M 40,42 L 130,36 L 195,52 L 245,62 L 236,92 L 210,115 L 185,135 L 165,152 L 148,144 L 132,126 L 106,110 L 82,92 L 42,66 Z',
  // Greenland
  'M 250,18 L 315,16 L 325,44 L 280,58 L 254,44 Z',
  // South America
  'M 192,158 L 240,164 L 288,188 L 278,230 L 246,276 L 222,306 L 208,298 L 202,248 L 190,198 Z',
  // Europe
  'M 340,48 L 415,42 L 448,60 L 442,92 L 404,104 L 368,108 L 342,96 L 336,74 Z',
  // Africa
  'M 332,112 L 406,108 L 448,128 L 464,162 L 440,210 L 414,254 L 386,250 L 368,200 L 336,162 L 324,134 Z',
  // Asia
  'M 420,40 L 580,34 L 680,48 L 692,86 L 642,120 L 604,152 L 566,168 L 516,158 L 478,142 L 444,120 L 424,90 Z',
  // Southeast Asia / Indonesia
  'M 556,176 L 606,180 L 622,196 L 574,198 Z',
  // Australia
  'M 588,214 L 656,210 L 684,244 L 664,274 L 614,270 L 584,246 Z',
  // Antarctica
  'M 40,336 L 680,336 L 680,356 L 40,356 Z',
];

interface ExifGpsMapCardProps {
  gps: ParsedExifGps;
  onSendTo?: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

export function ExifGpsMapCard({ gps, onSendTo }: ExifGpsMapCardProps) {
  return (
    <div className="rounded-lg border border-accent/40 bg-canvas p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          <MapPin className="h-4 w-4 text-accent" aria-hidden="true" />
          <span className="font-semibold text-ink">EXIF GPS Coordinate Plot (Offline World Grid)</span>
          {gps.altitude && (
            <span className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted">
              Alt: {gps.altitude}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <CopyButton value={gps.decimalPair} label="Copy Decimal" />
          <CopyButton value={gps.dmsPair} label="Copy DMS" />
          {onSendTo && (
            <button
              type="button"
              onClick={() =>
                onSendTo('crypto', `lat,lon\n${gps.lat},${gps.lon}\n`, 'EXIF GPS coordinates', {
                  subTab: 'csv',
                })
              }
              className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:border-accent/50 hover:text-accent"
            >
              <Send className="h-3 w-3" aria-hidden="true" />
              CSV/Geo Lab
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <div className="lg:col-span-2 overflow-hidden rounded border border-border bg-[#0A0E14]">
          <svg
            viewBox="0 0 720 360"
            className="h-48 w-full"
            role="img"
            aria-label={`Equirectangular world grid pin at ${gps.decimalPair}`}
          >
            {/* Latitude / longitude grid lines every 30 degrees */}
            {[-150, -120, -90, -60, -30, 0, 30, 60, 90, 120, 150].map((lon) => {
              const x = (lon + 180) * 2;
              return (
                <line
                  key={`lon-${lon}`}
                  x1={x}
                  y1={0}
                  x2={x}
                  y2={360}
                  stroke={lon === 0 ? '#2B3442' : '#18202B'}
                  strokeWidth={lon === 0 ? 1.2 : 0.7}
                />
              );
            })}
            {[-60, -30, 0, 30, 60].map((lat) => {
              const y = (90 - lat) * 2;
              return (
                <line
                  key={`lat-${lat}`}
                  x1={0}
                  y1={y}
                  x2={720}
                  y2={y}
                  stroke={lat === 0 ? '#2B3442' : '#18202B'}
                  strokeWidth={lat === 0 ? 1.2 : 0.7}
                />
              );
            })}

            {/* Static offline landmass silhouettes */}
            {CONTINENT_PATHS.map((d, idx) => (
              <path
                key={idx}
                d={d}
                fill="#161B22"
                stroke="#2B3442"
                strokeWidth={1}
              />
            ))}

            {/* Crosshair lines */}
            <line
              x1={gps.svgX}
              y1={0}
              x2={gps.svgX}
              y2={360}
              stroke="#4ADE80"
              strokeOpacity={0.35}
              strokeDasharray="4 4"
            />
            <line
              x1={0}
              y1={gps.svgY}
              x2={720}
              y2={gps.svgY}
              stroke="#4ADE80"
              strokeOpacity={0.35}
              strokeDasharray="4 4"
            />

            {/* Target pin */}
            <circle cx={gps.svgX} cy={gps.svgY} r={10} fill="#4ADE80" fillOpacity={0.2} />
            <circle cx={gps.svgX} cy={gps.svgY} r={4.5} fill="#4ADE80" stroke="#0D1117" strokeWidth={1.5} />
          </svg>
        </div>

        <div className="space-y-2 font-mono text-xs">
          <div className="rounded border border-border bg-surface p-2.5">
            <div className="text-[10px] uppercase text-muted">Decimal (Lat, Lon)</div>
            <div className="mt-0.5 text-accent">{gps.decimalPair}</div>
          </div>
          <div className="rounded border border-border bg-surface p-2.5">
            <div className="text-[10px] uppercase text-muted">DMS</div>
            <div className="mt-0.5 text-ink">{gps.latDms}</div>
            <div className="text-ink">{gps.lonDms}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
