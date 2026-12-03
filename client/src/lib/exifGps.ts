export interface ParsedExifGps {
  lat: number;
  lon: number;
  altitude: string | null;
  latDms: string;
  lonDms: string;
  decimalPair: string;
  dmsPair: string;
  svgX: number;
  svgY: number;
}

function formatDms(decimalDeg: number, posHem: string, negHem: string): string {
  const hem = decimalDeg >= 0 ? posHem : negHem;
  const abs = Math.abs(decimalDeg);
  const deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  const min = Math.floor(minFloat);
  const sec = (minFloat - min) * 60;
  return `${deg}° ${min}' ${sec.toFixed(2)}" ${hem}`;
}

export function parseGpsCoordinateValue(raw: string, refHint?: string): number | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;

  const refFromVal = cleaned.match(/\b([NSEW])\s*$/i)?.[1]?.toUpperCase();
  const ref = (refFromVal || refHint?.trim().charAt(0).toUpperCase() || '').toUpperCase();

  // Match ExifTool DMS: "37 deg 46' 29.99\" N" or "37° 46' 30\" N"
  const dms = cleaned.match(
    /(-?\d+(?:\.\d+)?)\s*(?:deg|°)\s*(\d+(?:\.\d+)?)\s*['′]\s*(\d+(?:\.\d+)?)\s*["″]?/i,
  );
  if (dms) {
    const d = Number.parseFloat(dms[1] ?? '');
    const m = Number.parseFloat(dms[2] ?? '0');
    const s = Number.parseFloat(dms[3] ?? '0');
    if (!Number.isFinite(d) || !Number.isFinite(m) || !Number.isFinite(s)) return null;
    let val = Math.abs(d) + m / 60 + s / 3600;
    if (d < 0 || ref === 'S' || ref === 'W') val = -val;
    return val;
  }

  const numMatch = cleaned.match(/^-?\d+(?:\.\d+)?/);
  if (!numMatch) return null;
  let val = Number.parseFloat(numMatch[0]);
  if (!Number.isFinite(val)) return null;
  if ((ref === 'S' || ref === 'W') && val > 0) val = -val;
  return val;
}

export function extractGpsFromExifRows(
  rows: { group: string; tag: string; value: string }[],
): ParsedExifGps | null {
  const byTag = new Map<string, string>();
  for (const row of rows) {
    byTag.set(row.tag.toLowerCase(), row.value.trim());
  }

  let lat: number | null = null;
  let lon: number | null = null;

  const latRaw = byTag.get('gpslatitude') ?? byTag.get('gps latitude');
  const lonRaw = byTag.get('gpslongitude') ?? byTag.get('gps longitude');
  const latRef = byTag.get('gpslatituderef') ?? byTag.get('gps latitude ref');
  const lonRef = byTag.get('gpslongituderef') ?? byTag.get('gps longitude ref');

  if (latRaw && lonRaw) {
    lat = parseGpsCoordinateValue(latRaw, latRef);
    lon = parseGpsCoordinateValue(lonRaw, lonRef);
  }

  if ((lat === null || lon === null) && (byTag.has('gpsposition') || byTag.has('gps position'))) {
    const pos = byTag.get('gpsposition') ?? byTag.get('gps position') ?? '';
    const parts = pos.split(',');
    if (parts.length === 2) {
      lat = parseGpsCoordinateValue(parts[0] ?? '', latRef);
      lon = parseGpsCoordinateValue(parts[1] ?? '', lonRef);
    }
  }

  if (lat === null || lon === null || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return null;
  }

  const altitude = byTag.get('gpsaltitude') ?? byTag.get('gps altitude') ?? null;
  const latDms = formatDms(lat, 'N', 'S');
  const lonDms = formatDms(lon, 'E', 'W');
  const svgX = Math.round(((lon + 180) / 360) * 720 * 10) / 10;
  const svgY = Math.round(((90 - lat) / 180) * 360 * 10) / 10;

  return {
    lat: Math.round(lat * 1_000_000) / 1_000_000,
    lon: Math.round(lon * 1_000_000) / 1_000_000,
    altitude,
    latDms,
    lonDms,
    decimalPair: `${lat.toFixed(6)}, ${lon.toFixed(6)}`,
    dmsPair: `${latDms}, ${lonDms}`,
    svgX,
    svgY,
  };
}
