export interface BinwalkSignatureEntry {
  offset: number;
  offsetHex: string;
  description: string;
  size?: number;
  name?: string;
}

export interface ParsedBinwalkLog {
  entries: BinwalkSignatureEntry[];
  formatted: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function tryParseJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    const firstBracket = trimmed.indexOf('[');
    const firstBrace = trimmed.indexOf('{');
    let start = -1;
    let end = -1;
    if (firstBracket !== -1 && (firstBrace === -1 || firstBracket < firstBrace)) {
      start = firstBracket;
      end = trimmed.lastIndexOf(']');
    } else if (firstBrace !== -1) {
      start = firstBrace;
      end = trimmed.lastIndexOf('}');
    }
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as unknown;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function pushSignatureItems(
  candidates: unknown[],
  out: BinwalkSignatureEntry[],
  seen: Set<string>,
): void {
  for (const item of candidates) {
    const rec = asRecord(item);
    if (!rec) continue;
    const offsetRaw = rec.offset;
    const offset =
      typeof offsetRaw === 'number' && Number.isFinite(offsetRaw) && offsetRaw >= 0
        ? Math.trunc(offsetRaw)
        : null;
    if (offset === null) continue;

    const descriptionRaw =
      typeof rec.description === 'string' && rec.description.trim()
        ? rec.description.trim()
        : typeof rec.name === 'string' && rec.name.trim()
          ? rec.name.trim()
          : '';
    if (!descriptionRaw) continue;

    const dedupeKey = `${offset}:${descriptionRaw}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const entry: BinwalkSignatureEntry = {
      offset,
      offsetHex: `0x${offset.toString(16).toUpperCase()}`,
      description: descriptionRaw,
    };
    if (typeof rec.size === 'number' && Number.isFinite(rec.size) && rec.size >= 0) {
      entry.size = Math.trunc(rec.size);
    }
    if (typeof rec.name === 'string' && rec.name.trim()) {
      entry.name = rec.name.trim();
    }
    out.push(entry);
  }
}

function collectFromNode(
  node: unknown,
  out: BinwalkSignatureEntry[],
  seen: Set<string>,
): boolean {
  if (Array.isArray(node)) {
    let recognized = node.length === 0;
    const directCandidates: unknown[] = [];
    for (const item of node) {
      const rec = asRecord(item);
      if (!rec) continue;
      if (typeof rec.offset === 'number') {
        recognized = true;
        directCandidates.push(rec);
      }
      if (collectFromObjectContainers(rec, out, seen)) {
        recognized = true;
      }
    }
    if (directCandidates.length > 0) {
      pushSignatureItems(directCandidates, out, seen);
    }
    return recognized;
  }

  const obj = asRecord(node);
  if (!obj) return false;
  return collectFromObjectContainers(obj, out, seen);
}

function collectFromObjectContainers(
  obj: Record<string, unknown>,
  out: BinwalkSignatureEntry[],
  seen: Set<string>,
): boolean {
  let recognized = false;
  const nestedKeys = ['Analysis', 'analysis'];
  for (const key of nestedKeys) {
    const nested = asRecord(obj[key]);
    if (nested) {
      if (collectFromObjectContainers(nested, out, seen)) {
        recognized = true;
      }
    }
  }

  const arrayKeys = ['file_map', 'analysis_results', 'signatures', 'results'];
  for (const key of arrayKeys) {
    const arr = obj[key];
    if (Array.isArray(arr)) {
      recognized = true;
      pushSignatureItems(arr, out, seen);
    }
  }

  return recognized;
}

export function formatBinwalkEntries(entries: BinwalkSignatureEntry[]): string {
  if (entries.length === 0) {
    return 'No embedded signatures detected.';
  }
  const lines = [
    `${'DECIMAL'.padEnd(14)}${'HEXADECIMAL'.padEnd(16)}DESCRIPTION`,
    '-'.repeat(80),
  ];
  for (const entry of entries) {
    lines.push(
      `${String(entry.offset).padEnd(14)}${entry.offsetHex.padEnd(16)}${entry.description}`,
    );
  }
  return lines.join('\n');
}

export function parseBinwalk3Json(rawStdout: string): ParsedBinwalkLog | null {
  const parsed = tryParseJson(rawStdout);
  if (parsed === null) return null;

  const entries: BinwalkSignatureEntry[] = [];
  const seen = new Set<string>();
  const recognized = collectFromNode(parsed, entries, seen);
  if (!recognized) return null;

  entries.sort((a, b) => a.offset - b.offset);
  return {
    entries,
    formatted: formatBinwalkEntries(entries),
  };
}
