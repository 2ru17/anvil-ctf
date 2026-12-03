import { buildJobFileRef, fetchLocalApi } from '../../lib/apiClient';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownUp,
  FileUp,
  MapPin,
  Search,
  Table2,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';
import { SubTabEmptyState } from '../SubTabEmptyState';
import type { SendToFileRef, TriageJob } from '../../types/api';

interface CsvGeoCruncherLabProps {
  activeJob?: TriageJob | null;
  incomingFileRef?: SendToFileRef;
  onJumpToTriage?: () => void;
}

function splitCsvLine(line: string, delimiter: string): string[] {
  if (delimiter !== ',') {
    return line.split(delimiter).map((c) => c.trim());
  }
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function detectCsvDelimiter(lines: string[]): string {
  const sample = lines.slice(0, 6);
  for (const delim of [',', '\t', ';', '|']) {
    const counts = sample.map((l) => splitCsvLine(l, delim).length);
    const first = counts[0] ?? 0;
    if (first >= 2 && counts.every((c) => c === first)) {
      return delim;
    }
  }
  return ',';
}

const EARTH_RADIUS_KM = 6371.0088;

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

interface GeoPoint {
  rowIndex: number;
  lat: number;
  lon: number;
  label: string;
}

interface GeoPair {
  a: GeoPoint;
  b: GeoPoint;
  distanceKm: number;
}

export function CsvGeoCruncherLab({
  activeJob,
  incomingFileRef,
  onJumpToTriage,
}: CsvGeoCruncherLabProps) {
  const [rawText, setRawText] = useState('');
  const [delimiterMode, setDelimiterMode] = useState<'auto' | ',' | '\t' | ';' | '|'>('auto');
  const [viewMode, setViewMode] = useState<'table' | 'geo'>('table');

  // Table state
  const [filterText, setFilterText] = useState('');
  const [filterCol, setFilterCol] = useState<number>(-1);
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortAsc, setSortAsc] = useState(true);
  const [regexPattern, setRegexPattern] = useState('');
  const [regexCol, setRegexCol] = useState<number>(-1);

  // Geo state
  const [latCol, setLatCol] = useState<number>(0);
  const [lonCol, setLonCol] = useState<number>(1);
  const [labelCol, setLabelCol] = useState<number>(-1);
  const [hoveredPoint, setHoveredPoint] = useState<{
    point: GeoPoint;
    x: number;
    y: number;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const geoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const projectedPointsRef = useRef<{ point: GeoPoint; x: number; y: number }[]>([]);
  const lastRoutedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!incomingFileRef) return;
    const key = `${incomingFileRef.jobId}:${incomingFileRef.relativePath}`;
    if (lastRoutedKeyRef.current === key) return;
    lastRoutedKeyRef.current = key;

    let cancelled = false;
    void (async () => {
      try {
        const res = await fetchLocalApi(incomingFileRef.downloadUrl);
        if (!res.ok) return;
        const text = await res.text();
        if (!cancelled) {
          setRawText(text);
        }
      } catch {
        // ignore load failure
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [incomingFileRef]);

  const parsedTable = useMemo(() => {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    if (lines.length === 0) {
      return { headers: [] as string[], rows: [] as string[][], delimiter: ',' };
    }
    const delim = delimiterMode === 'auto' ? detectCsvDelimiter(lines) : delimiterMode;
    const headers = splitCsvLine(lines[0] ?? '', delim);
    const rows = lines.slice(1).map((line) => splitCsvLine(line, delim));
    return { headers, rows, delimiter: delim };
  }, [rawText, delimiterMode]);

  // Auto-select lat/lon columns when headers change
  useEffect(() => {
    if (parsedTable.headers.length === 0) return;
    const lower = parsedTable.headers.map((h) => h.toLowerCase());
    const foundLat = lower.findIndex((h) => /\b(lat|latitude)\b/.test(h));
    const foundLon = lower.findIndex((h) => /\b(lon|lng|long|longitude)\b/.test(h));
    const foundLabel = lower.findIndex((h) => /\b(name|label|id|city|place)\b/.test(h));
    if (foundLat !== -1) setLatCol(foundLat);
    if (foundLon !== -1) setLonCol(foundLon);
    if (foundLabel !== -1) setLabelCol(foundLabel);
  }, [parsedTable.headers]);

  const filteredSortedRows = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    let list = parsedTable.rows.map((cells, idx) => ({ rowNumber: idx + 1, cells }));

    if (q) {
      list = list.filter((entry) => {
        if (filterCol >= 0) {
          return (entry.cells[filterCol] ?? '').toLowerCase().includes(q);
        }
        return entry.cells.some((c) => c.toLowerCase().includes(q));
      });
    }

    if (sortCol !== null) {
      const col = sortCol;
      list = [...list].sort((a, b) => {
        const va = a.cells[col] ?? '';
        const vb = b.cells[col] ?? '';
        const na = Number(va);
        const nb = Number(vb);
        if (va !== '' && vb !== '' && Number.isFinite(na) && Number.isFinite(nb)) {
          return sortAsc ? na - nb : nb - na;
        }
        return sortAsc ? va.localeCompare(vb) : vb.localeCompare(va);
      });
    }

    return list;
  }, [parsedTable.rows, filterText, filterCol, sortCol, sortAsc]);

  const regexExtraction = useMemo(() => {
    const pat = regexPattern.trim();
    if (!pat) return { matches: [] as string[], error: null as string | null };
    try {
      const re = new RegExp(pat, 'gi');
      const seen = new Set<string>();
      const matches: string[] = [];
      for (const row of filteredSortedRows) {
        const text =
          regexCol >= 0 ? (row.cells[regexCol] ?? '') : row.cells.join(' ');
        for (const m of text.matchAll(re)) {
          const hit = m[0];
          if (hit && !seen.has(hit)) {
            seen.add(hit);
            matches.push(hit);
            if (matches.length >= 250) break;
          }
        }
        if (matches.length >= 250) break;
      }
      return { matches, error: null };
    } catch (err) {
      return {
        matches: [],
        error: err instanceof Error ? err.message : 'Invalid regular expression',
      };
    }
  }, [regexPattern, regexCol, filteredSortedRows]);

  const geoAnalysis = useMemo(() => {
    const points: GeoPoint[] = [];
    let truncated = false;

    for (let i = 0; i < parsedTable.rows.length; i += 1) {
      const row = parsedTable.rows[i];
      if (!row) continue;
      const lat = Number.parseFloat(row[latCol] ?? '');
      const lon = Number.parseFloat(row[lonCol] ?? '');
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        lat < -90 ||
        lat > 90 ||
        lon < -180 ||
        lon > 180
      ) {
        continue;
      }
      if (points.length >= 4000) {
        truncated = true;
        break;
      }
      const label =
        labelCol >= 0 ? (row[labelCol] ?? `Row ${i + 1}`) : `Row ${i + 1}`;
      points.push({ rowIndex: i + 1, lat, lon, label });
    }

    if (points.length < 2) {
      return {
        points,
        truncated,
        nearest: null as GeoPair | null,
        farthest: null as GeoPair | null,
      };
    }

    let nearest: GeoPair | null = null;
    let farthest: GeoPair | null = null;

    for (let i = 0; i < points.length; i += 1) {
      const a = points[i]!;
      for (let j = i + 1; j < points.length; j += 1) {
        const b = points[j]!;
        const dist = haversineKm(a.lat, a.lon, b.lat, b.lon);
        if (!nearest || dist < nearest.distanceKm) {
          nearest = { a, b, distanceKm: dist };
        }
        if (!farthest || dist > farthest.distanceKm) {
          farthest = { a, b, distanceKm: dist };
        }
      }
    }

    return { points, truncated, nearest, farthest };
  }, [parsedTable.rows, latCol, lonCol, labelCol]);

  // Draw Geo 2D Canvas scatter plot
  useEffect(() => {
    if (viewMode !== 'geo') return;
    const canvas = geoCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#0D1117';
    ctx.fillRect(0, 0, w, h);

    const pts = geoAnalysis.points;
    if (pts.length === 0) {
      projectedPointsRef.current = [];
      return;
    }

    let minLat = pts[0]!.lat;
    let maxLat = pts[0]!.lat;
    let minLon = pts[0]!.lon;
    let maxLon = pts[0]!.lon;
    for (const p of pts) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
    }

    const latSpan = Math.max(0.01, maxLat - minLat);
    const lonSpan = Math.max(0.01, maxLon - minLon);
    const pad = 42;
    const plotW = w - pad * 2;
    const plotH = h - pad * 2;

    const toCanvas = (p: GeoPoint) => ({
      x: pad + ((p.lon - minLon) / lonSpan) * plotW,
      y: h - pad - ((p.lat - minLat) / latSpan) * plotH,
    });

    // Grid lines
    ctx.strokeStyle = '#1F2630';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i += 1) {
      const gx = pad + (plotW * i) / 4;
      const gy = pad + (plotH * i) / 4;
      ctx.beginPath();
      ctx.moveTo(gx, pad);
      ctx.lineTo(gx, h - pad);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(pad, gy);
      ctx.lineTo(w - pad, gy);
      ctx.stroke();
    }

    ctx.fillStyle = '#8B949E';
    ctx.font = '11px monospace';
    ctx.fillText(`Lat ${maxLat.toFixed(3)}`, 6, pad + 4);
    ctx.fillText(`Lat ${minLat.toFixed(3)}`, 6, h - pad);
    ctx.fillText(`Lon ${minLon.toFixed(3)}`, pad, h - 14);
    ctx.fillText(`Lon ${maxLon.toFixed(3)}`, w - pad - 76, h - 14);

    // Highlight Farthest Pair (amber)
    if (geoAnalysis.farthest) {
      const pa = toCanvas(geoAnalysis.farthest.a);
      const pb = toCanvas(geoAnalysis.farthest.b);
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Highlight Nearest Pair (green)
    if (geoAnalysis.nearest) {
      const pa = toCanvas(geoAnalysis.nearest.a);
      const pb = toCanvas(geoAnalysis.nearest.b);
      ctx.strokeStyle = '#4ADE80';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }

    const projected: { point: GeoPoint; x: number; y: number }[] = [];
    for (const p of pts) {
      const pos = toCanvas(p);
      projected.push({ point: p, x: pos.x, y: pos.y });
      const isNearest =
        geoAnalysis.nearest &&
        (p.rowIndex === geoAnalysis.nearest.a.rowIndex ||
          p.rowIndex === geoAnalysis.nearest.b.rowIndex);
      const isFarthest =
        geoAnalysis.farthest &&
        (p.rowIndex === geoAnalysis.farthest.a.rowIndex ||
          p.rowIndex === geoAnalysis.farthest.b.rowIndex);

      ctx.beginPath();
      ctx.arc(pos.x, pos.y, isNearest || isFarthest ? 5.5 : 3.2, 0, Math.PI * 2);
      ctx.fillStyle = isNearest ? '#4ADE80' : isFarthest ? '#F59E0B' : '#38BDF8';
      ctx.fill();
    }
    projectedPointsRef.current = projected;
  }, [viewMode, geoAnalysis]);

  function handleGeoHover(e: React.MouseEvent<HTMLCanvasElement>) {
    const canvas = geoCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    const cx = (e.clientX - rect.left) * scaleX;
    const cy = (e.clientY - rect.top) * scaleY;

    let closest: { point: GeoPoint; x: number; y: number } | null = null;
    let minD2 = 144; // 12px radius squared
    for (const item of projectedPointsRef.current) {
      const d2 = (item.x - cx) ** 2 + (item.y - cy) ** 2;
      if (d2 < minD2) {
        minD2 = d2;
        closest = item;
      }
    }
    setHoveredPoint(closest);
  }

  function handleFileDrop(file: File | undefined) {
    if (!file) return;
    void file.text().then((txt) => setRawText(txt));
  }

  function handleLoadActiveJobCsv() {
    if (!activeJob) return;
    const ref = buildJobFileRef(
      activeJob.jobId,
      activeJob.inputRelativePath,
      activeJob.identity.sanitizedName,
    );
    void fetchLocalApi(ref.downloadUrl)
      .then((res) => (res.ok ? res.text() : ''))
      .then((txt) => {
        if (txt) setRawText(txt);
      })
      .catch(() => undefined);
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Table2 className="h-4 w-4 text-accent" />
            <div>
              <h2 className="text-sm font-semibold text-ink">
                CSV &amp; Geo Distance Cruncher
              </h2>
              <p className="text-xs text-muted">
                Filter/sort delimited tables, extract regex matches, or compute exact Haversine nearest/farthest coordinates.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={delimiterMode}
              onChange={(e) =>
                setDelimiterMode(e.target.value as 'auto' | ',' | '\t' | ';' | '|')
              }
              className="rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
            >
              <option value="auto">Delimiter: Auto</option>
              <option value=",">Comma (,)</option>
              <option value={'\t'}>Tab (TSV)</option>
              <option value=";">Semicolon (;)</option>
              <option value="|">Pipe (|)</option>
            </select>

            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.tsv,.txt,text/*"
              className="hidden"
              onChange={(e) => {
                handleFileDrop(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2.5 py-1 text-xs text-ink hover:border-accent/50"
            >
              <FileUp className="h-3.5 w-3.5 text-accent" />
              Load CSV/TSV
            </button>

            <div className="flex rounded border border-border bg-canvas p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-medium ${
                  viewMode === 'table'
                    ? 'bg-accent/20 text-accent'
                    : 'text-muted hover:text-ink'
                }`}
              >
                <Table2 className="h-3.5 w-3.5" />
                Table &amp; Regex
              </button>
              <button
                type="button"
                onClick={() => setViewMode('geo')}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-medium ${
                  viewMode === 'geo'
                    ? 'bg-accent/20 text-accent'
                    : 'text-muted hover:text-ink'
                }`}
              >
                <MapPin className="h-3.5 w-3.5" />
                Geo Distance
              </button>
            </div>
          </div>
        </div>

        <textarea
          rows={4}
          value={rawText}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFileDrop(e.dataTransfer.files?.[0]);
          }}
          onChange={(e) => setRawText(e.target.value)}
          placeholder="Paste or drop CSV/TSV rows (e.g. id,label,latitude,longitude)..."
          className="w-full rounded border border-border bg-canvas p-2.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
        />

        {!rawText.trim() && (
          <SubTabEmptyState
            title="No CSV or Coordinate Data Loaded"
            description="Drop a .csv or .tsv file here, load the active triage job, or paste rows above."
            activeJob={activeJob}
            onLoadActiveJob={activeJob ? handleLoadActiveJobCsv : undefined}
            onSelectLocalFile={() => fileInputRef.current?.click()}
            onDropFile={handleFileDrop}
            onJumpToTriage={onJumpToTriage}
            loadLocalLabel="Load CSV/TSV"
          />
        )}

        {parsedTable.headers.length > 0 && viewMode === 'table' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                <input
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="Filter rows..."
                  className="w-full rounded border border-border bg-canvas py-1.5 pl-8 pr-3 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
                />
              </div>

              <select
                value={filterCol}
                onChange={(e) => setFilterCol(Number(e.target.value))}
                className="rounded border border-border bg-canvas px-2 py-1.5 font-mono text-xs text-ink"
              >
                <option value={-1}>All Columns</option>
                {parsedTable.headers.map((h, idx) => (
                  <option key={`${h}-${idx}`} value={idx}>
                    {h || `Col ${idx + 1}`}
                  </option>
                ))}
              </select>

              <span className="font-mono text-[11px] tabular-nums text-muted">
                {filteredSortedRows.length} / {parsedTable.rows.length} rows
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded border border-border bg-canvas p-2.5">
              <span className="text-xs font-medium text-muted">Regex Extract:</span>
              <input
                type="text"
                value={regexPattern}
                onChange={(e) => setRegexPattern(e.target.value)}
                placeholder="Pattern (e.g. flag\{[^}]+\} or \b\d+\.\d+\b)"
                className="min-w-[240px] flex-1 rounded border border-border bg-surface px-2.5 py-1 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
              />
              <select
                value={regexCol}
                onChange={(e) => setRegexCol(Number(e.target.value))}
                className="rounded border border-border bg-surface px-2 py-1 font-mono text-xs text-ink"
              >
                <option value={-1}>Across Whole Row</option>
                {parsedTable.headers.map((h, idx) => (
                  <option key={`re-${h}-${idx}`} value={idx}>
                    {h || `Col ${idx + 1}`}
                  </option>
                ))}
              </select>
              {regexExtraction.matches.length > 0 && (
                <CopyButton
                  value={regexExtraction.matches.join('\n')}
                  label={`Copy ${regexExtraction.matches.length}`}
                />
              )}
            </div>

            {regexExtraction.error && (
              <div className="rounded border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs text-red-300">
                {regexExtraction.error}
              </div>
            )}

            {regexExtraction.matches.length > 0 && (
              <div className="max-h-32 overflow-auto rounded border border-border bg-canvas p-2 font-mono text-xs text-accent">
                {regexExtraction.matches.join('\n')}
              </div>
            )}

            <div className="max-h-80 overflow-auto rounded border border-border bg-canvas">
              <table className="w-full text-left font-mono text-xs">
                <thead className="sticky top-0 bg-surface">
                  <tr className="border-b border-border text-[11px] text-muted">
                    <th className="px-2.5 py-1.5">#</th>
                    {parsedTable.headers.map((header, idx) => (
                      <th key={`${header}-${idx}`} className="px-2.5 py-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            if (sortCol === idx) {
                              setSortAsc((a) => !a);
                            } else {
                              setSortCol(idx);
                              setSortAsc(true);
                            }
                          }}
                          className="inline-flex items-center gap-1 hover:text-accent"
                        >
                          <span>{header || `Col ${idx + 1}`}</span>
                          <ArrowDownUp className="h-3 w-3" />
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {filteredSortedRows.slice(0, 500).map((row) => (
                    <tr key={row.rowNumber} className="hover:bg-subtle/40">
                      <td className="px-2.5 py-1 tabular-nums text-muted">{row.rowNumber}</td>
                      {parsedTable.headers.map((_, colIdx) => (
                        <td key={colIdx} className="px-2.5 py-1 text-ink">
                          {row.cells[colIdx] ?? ''}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {parsedTable.headers.length > 0 && viewMode === 'geo' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3 rounded border border-border bg-canvas p-2.5 text-xs">
              <label className="flex items-center gap-1.5 text-muted">
                Latitude:
                <select
                  value={latCol}
                  onChange={(e) => setLatCol(Number(e.target.value))}
                  className="rounded border border-border bg-surface px-2 py-1 font-mono text-xs text-ink"
                >
                  {parsedTable.headers.map((h, idx) => (
                    <option key={`lat-${idx}`} value={idx}>
                      {h || `Col ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center gap-1.5 text-muted">
                Longitude:
                <select
                  value={lonCol}
                  onChange={(e) => setLonCol(Number(e.target.value))}
                  className="rounded border border-border bg-surface px-2 py-1 font-mono text-xs text-ink"
                >
                  {parsedTable.headers.map((h, idx) => (
                    <option key={`lon-${idx}`} value={idx}>
                      {h || `Col ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center gap-1.5 text-muted">
                Label:
                <select
                  value={labelCol}
                  onChange={(e) => setLabelCol(Number(e.target.value))}
                  className="rounded border border-border bg-surface px-2 py-1 font-mono text-xs text-ink"
                >
                  <option value={-1}>Row Index</option>
                  {parsedTable.headers.map((h, idx) => (
                    <option key={`lbl-${idx}`} value={idx}>
                      {h || `Col ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </label>

              <span className="ml-auto font-mono text-[11px] tabular-nums text-muted">
                {geoAnalysis.points.length} valid coordinate(s)
                {geoAnalysis.truncated ? ' (capped at 4,000)' : ''}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <GeoPairCard
                title="Nearest Pair (Haversine)"
                pair={geoAnalysis.nearest}
                accentClass="border-accent/40 text-accent"
              />
              <GeoPairCard
                title="Farthest Pair (Haversine Outlier)"
                pair={geoAnalysis.farthest}
                accentClass="border-amber-500/40 text-amber-300"
              />
            </div>

            <div className="relative overflow-hidden rounded border border-border bg-canvas p-2">
              <canvas
                ref={geoCanvasRef}
                width={820}
                height={360}
                onMouseMove={handleGeoHover}
                onMouseLeave={() => setHoveredPoint(null)}
                className="h-[320px] w-full"
              />
              {hoveredPoint && (
                <div className="pointer-events-none absolute right-4 top-4 rounded border border-border bg-surface/95 px-2.5 py-1.5 font-mono text-[11px] text-ink shadow-lg">
                  <div className="font-semibold text-accent">
                    #{hoveredPoint.point.rowIndex}: {hoveredPoint.point.label}
                  </div>
                  <div className="tabular-nums text-muted">
                    {hoveredPoint.point.lat.toFixed(6)}, {hoveredPoint.point.lon.toFixed(6)}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function GeoPairCard({
  title,
  pair,
  accentClass,
}: {
  title: string;
  pair: GeoPair | null;
  accentClass: string;
}) {
  return (
    <div className={`rounded border bg-canvas p-3 text-xs space-y-1.5 ${accentClass}`}>
      <div className="flex items-center justify-between">
        <span className="font-semibold uppercase tracking-wider">{title}</span>
        {pair && (
          <span className="font-mono font-bold tabular-nums">
            {pair.distanceKm < 1
              ? `${(pair.distanceKm * 1000).toFixed(2)} m`
              : `${pair.distanceKm.toFixed(4)} km`}
          </span>
        )}
      </div>
      {!pair ? (
        <p className="text-muted">Need at least 2 valid coordinate rows.</p>
      ) : (
        <div className="space-y-1 font-mono text-[11px] text-ink">
          <div>
            A (#{pair.a.rowIndex} {pair.a.label}): {pair.a.lat.toFixed(6)}, {pair.a.lon.toFixed(6)}
          </div>
          <div>
            B (#{pair.b.rowIndex} {pair.b.label}): {pair.b.lat.toFixed(6)}, {pair.b.lon.toFixed(6)}
          </div>
        </div>
      )}
    </div>
  );
}
