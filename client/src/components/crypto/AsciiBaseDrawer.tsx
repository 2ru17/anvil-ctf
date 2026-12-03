import { useId, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Search, Table } from 'lucide-react';
import { CopyButton } from '../CopyButton';

const CONTROL_NAMES: Record<number, string> = {
  0: 'NUL', 1: 'SOH', 2: 'STX', 3: 'ETX', 4: 'EOT', 5: 'ENQ', 6: 'ACK', 7: 'BEL',
  8: 'BS', 9: 'TAB', 10: 'LF', 11: 'VT', 12: 'FF', 13: 'CR', 14: 'SO', 15: 'SI',
  16: 'DLE', 17: 'DC1', 18: 'DC2', 19: 'DC3', 20: 'DC4', 21: 'NAK', 22: 'SYN', 23: 'ETB',
  24: 'CAN', 25: 'EM', 26: 'SUB', 27: 'ESC', 28: 'FS', 29: 'GS', 30: 'RS', 31: 'US',
  32: 'SPC', 127: 'DEL',
};

function encodeBytes(bytes: Uint8Array) {
  return {
    utf8: new TextDecoder('utf-8', { fatal: false }).decode(bytes),
    hex: Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' '),
    dec: Array.from(bytes, (b) => String(b)).join(' '),
    oct: Array.from(bytes, (b) => b.toString(8).padStart(3, '0')).join(' '),
    bin: Array.from(bytes, (b) => b.toString(2).padStart(8, '0')).join(' '),
    byteCount: bytes.length,
  };
}

export function AsciiBaseDrawer({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  const uid = useId();
  const [sourceMode, setSourceMode] = useState<'utf8' | 'hex' | 'dec' | 'oct' | 'bin'>('utf8');
  const [rawInput, setRawInput] = useState('flag{anvil}');
  const [tableFilter, setTableFilter] = useState('');

  const converted = useMemo(() => {
    const trimmed = rawInput.trim();
    if (!rawInput) {
      return { error: null, ...encodeBytes(new Uint8Array(0)) };
    }
    try {
      let bytes: Uint8Array;
      if (sourceMode === 'utf8') {
        bytes = new TextEncoder().encode(rawInput);
      } else if (sourceMode === 'hex') {
        const clean = trimmed.replace(/(?:0x|\\x|[\s,;:-])+/gi, '');
        if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
          throw new Error('Expected even-length hex digits');
        }
        bytes = Uint8Array.from(
          { length: clean.length / 2 },
          (_, i) => Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16),
        );
      } else if (sourceMode === 'dec') {
        const parts = trimmed.split(/[\s,;|]+/).filter(Boolean);
        const nums = parts.map((p) => {
          if (!/^\d{1,3}$/.test(p)) throw new Error('Expected integers 0..255');
          const v = Number.parseInt(p, 10);
          if (v < 0 || v > 255) throw new Error('Byte out of range 0..255');
          return v;
        });
        bytes = Uint8Array.from(nums);
      } else if (sourceMode === 'oct') {
        const parts = trimmed.replace(/\\/g, ' ').split(/[\s,;|]+/).filter(Boolean);
        const nums = parts.map((p) => {
          const clean = p.replace(/^0o/i, '');
          if (!/^[0-7]{1,3}$/.test(clean)) throw new Error('Expected octal bytes 000..377');
          const v = Number.parseInt(clean, 8);
          if (v > 255) throw new Error('Octal value exceeds 255');
          return v;
        });
        bytes = Uint8Array.from(nums);
      } else {
        const bits = trimmed.replace(/[\s,;|]+/g, '');
        if (!bits || bits.length % 8 !== 0 || !/^[01]+$/.test(bits)) {
          throw new Error('Expected 8-bit binary groups');
        }
        bytes = Uint8Array.from(
          { length: bits.length / 8 },
          (_, i) => Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2),
        );
      }
      return { error: null, ...encodeBytes(bytes) };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : 'Invalid input',
        utf8: '',
        hex: '',
        dec: '',
        oct: '',
        bin: '',
        byteCount: 0,
      };
    }
  }, [rawInput, sourceMode]);

  const asciiRows = useMemo(() => {
    const q = tableFilter.trim().toLowerCase();
    const rows: { dec: number; hex: string; oct: string; bin: string; ch: string }[] = [];
    for (let i = 0; i <= 127; i += 1) {
      const ch = CONTROL_NAMES[i] ?? String.fromCharCode(i);
      const hex = i.toString(16).padStart(2, '0').toUpperCase();
      const oct = i.toString(8).padStart(3, '0');
      const bin = i.toString(2).padStart(8, '0');
      if (
        !q ||
        String(i).includes(q) ||
        hex.toLowerCase().includes(q) ||
        oct.includes(q) ||
        bin.includes(q) ||
        ch.toLowerCase().includes(q)
      ) {
        rows.push({ dec: i, hex, oct, bin, ch });
      }
    }
    return rows;
  }, [tableFilter]);

  return (
    <div className="rounded-lg border border-border bg-surface">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-semibold text-ink hover:bg-subtle/40"
      >
        <span className="inline-flex items-center gap-2">
          <Table className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          <span>Offline ASCII Table (0-127) &amp; Live Base Converter</span>
        </span>
        {open ? (
          <ChevronUp className="h-4 w-4 text-muted" aria-hidden="true" />
        ) : (
          <ChevronDown className="h-4 w-4 text-muted" aria-hidden="true" />
        )}
      </button>

      {open && (
        <div className="grid grid-cols-1 gap-4 border-t border-border p-4 xl:grid-cols-2">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    { id: 'utf8', label: 'UTF-8' },
                    { id: 'hex', label: 'Hex' },
                    { id: 'dec', label: 'Dec' },
                    { id: 'oct', label: 'Oct' },
                    { id: 'bin', label: 'Bin' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSourceMode(item.id)}
                    className={`rounded border px-2 py-0.5 font-mono text-[11px] ${
                      sourceMode === item.id
                        ? 'border-accent/60 bg-accent/15 text-accent'
                        : 'border-border bg-canvas text-muted hover:text-ink'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <span className="font-mono text-[11px] text-muted">
                {converted.byteCount} byte(s)
              </span>
            </div>

            <textarea
              id={`${uid}-conv-in`}
              aria-label="Base converter input"
              rows={2}
              value={rawInput}
              onChange={(e) => setRawInput(e.target.value)}
              className="w-full rounded border border-border bg-canvas p-2 font-mono text-xs text-ink focus:border-accent/60 focus:outline-none"
            />
            {converted.error && (
              <div className="text-xs text-red-300">{converted.error}</div>
            )}

            <div className="space-y-1.5 font-mono text-xs">
              {(
                [
                  { label: 'UTF-8', val: converted.utf8 },
                  { label: 'Hex', val: converted.hex },
                  { label: 'Decimal', val: converted.dec },
                  { label: 'Octal', val: converted.oct },
                  { label: 'Binary', val: converted.bin },
                ] as const
              ).map((row) => (
                <div
                  key={row.label}
                  className="flex items-center justify-between gap-2 rounded border border-border bg-canvas px-2.5 py-1.5"
                >
                  <span className="w-16 shrink-0 text-[11px] text-muted">{row.label}</span>
                  <code className="min-w-0 flex-1 truncate text-ink">{row.val || '-'}</code>
                  <CopyButton value={row.val} label="Copy" />
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink">
                ASCII 0-127 Reference ({asciiRows.length})
              </span>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted" />
                <input
                  type="text"
                  value={tableFilter}
                  onChange={(e) => setTableFilter(e.target.value)}
                  placeholder="Filter dec, hex, char..."
                  className="rounded border border-border bg-canvas py-1 pl-7 pr-2 font-mono text-[11px] text-ink placeholder:text-muted"
                />
              </div>
            </div>
            <div className="max-h-64 overflow-auto rounded border border-border bg-canvas">
              <table className="w-full text-left font-mono text-[11px]">
                <thead className="sticky top-0 bg-surface text-muted">
                  <tr className="border-b border-border">
                    <th className="px-2 py-1">Dec</th>
                    <th className="px-2 py-1">Hex</th>
                    <th className="px-2 py-1">Oct</th>
                    <th className="px-2 py-1">Bin</th>
                    <th className="px-2 py-1">Char</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/40">
                  {asciiRows.map((r) => (
                    <tr key={r.dec} className="hover:bg-subtle/40">
                      <td className="px-2 py-0.5 tabular-nums text-muted">{r.dec}</td>
                      <td className="px-2 py-0.5 text-accent">0x{r.hex}</td>
                      <td className="px-2 py-0.5 text-muted">{r.oct}</td>
                      <td className="px-2 py-0.5 text-muted">{r.bin}</td>
                      <td className="px-2 py-0.5 font-semibold text-ink">{r.ch}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
