import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Download,
  FileSearch,
  Loader2,
  Radar,
  Search,
} from 'lucide-react';
import fileSignaturesData from '../../data/fileSignatures.json';
import { uploadBase64Triage } from '../../lib/apiClient';
import { base64ToBytes } from '../../lib/encoding';
import { CopyButton } from '../CopyButton';
import type { SendToPayload, TriageJob } from '../../types/api';

interface SignatureSpec {
  id: string;
  name: string;
  category: string;
  extension: string;
  hexMagic: string;
  hexDisplay: string;
  asciiMagic: string;
  b64Prefixes: string[];
  b64WildcardRegex: string;
  notes: string;
}

const SIGNATURES = fileSignaturesData as SignatureSpec[];

interface SignatureDetection {
  id: string;
  sig: SignatureSpec;
  matchKind: 'Base64 Wildcard' | 'Base64 Prefix' | 'Hex Header' | 'ASCII Magic';
  offsetLabel: string;
  snippet: string;
  base64Token?: string;
}

interface SignatureRadarLabProps {
  incomingPayload: SendToPayload | null;
  onOpenTriageJob: (job: TriageJob) => void;
}

export function SignatureRadarLab({
  incomingPayload,
  onOpenTriageJob,
}: SignatureRadarLabProps) {
  const [input, setInput] = useState('');
  const [tableFilter, setTableFilter] = useState('');
  const [triagingKey, setTriagingKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (incomingPayload?.targetTab !== 'crypto') return;
    if (incomingPayload.payload) {
      setInput(incomingPayload.payload);
    } else if (incomingPayload.subTab === 'signatures' && incomingPayload.label) {
      setTableFilter(incomingPayload.label);
    }
  }, [incomingPayload]);

  const detections = useMemo<SignatureDetection[]>(() => {
    if (!input.trim()) return [];
    const hits: SignatureDetection[] = [];
    const seenKeys = new Set<string>();

    // 1. Scan Base64 tokens for exact prefixes and 2-byte wildcard groups (TV[opqr], UE[stuv], H4[stuv], Qk[0123])
    const b64TokenRe = /[A-Za-z0-9+/_-]{8,}={0,2}/g;
    for (const match of input.matchAll(b64TokenRe)) {
      const token = match[0];
      const normalized = token.replace(/-/g, '+').replace(/_/g, '/');
      const offset = match.index ?? 0;

      for (const sig of SIGNATURES) {
        let matched = false;
        let kind: SignatureDetection['matchKind'] = 'Base64 Prefix';

        for (const prefix of sig.b64Prefixes) {
          if (normalized.startsWith(prefix)) {
            matched = true;
            kind = 'Base64 Prefix';
            break;
          }
        }

        if (!matched && sig.b64WildcardRegex) {
          const re = new RegExp(sig.b64WildcardRegex);
          if (re.test(normalized)) {
            matched = true;
            kind = 'Base64 Wildcard';
          }
        }

        if (matched) {
          const dedupKey = `b64:${sig.id}:${offset}`;
          if (!seenKeys.has(dedupKey)) {
            seenKeys.add(dedupKey);
            hits.push({
              id: dedupKey,
              sig,
              matchKind: kind,
              offsetLabel: `char ${offset}`,
              snippet: token.length > 72 ? `${token.slice(0, 72)}...` : token,
              base64Token: normalized,
            });
          }
        }
      }
      if (hits.length >= 60) break;
    }

    // 2. Hex stream scan when input contains hex runs (>= 8 hex chars)
    const strippedHex = input.replace(/0x/gi, '').replace(/[\s,:-]+/g, '');
    if (strippedHex.length >= 4 && /^[0-9a-fA-F]+$/.test(strippedHex)) {
      const lowerHex = strippedHex.toLowerCase();
      for (const sig of SIGNATURES) {
        let searchFrom = 0;
        while (searchFrom < lowerHex.length) {
          const idx = lowerHex.indexOf(sig.hexMagic, searchFrom);
          if (idx === -1) break;
          if (idx % 2 === 0) {
            const byteOffset = idx / 2;
            const dedupKey = `hex:${sig.id}:${byteOffset}`;
            if (!seenKeys.has(dedupKey)) {
              seenKeys.add(dedupKey);
              hits.push({
                id: dedupKey,
                sig,
                matchKind: 'Hex Header',
                offsetLabel: `byte 0x${byteOffset.toString(16)} (${byteOffset})`,
                snippet: lowerHex.slice(idx, idx + Math.max(16, sig.hexMagic.length)),
              });
            }
          }
          searchFrom = idx + 2;
          if (hits.length >= 80) break;
        }
      }
    }

    // 3. Raw ASCII magic scan for distinctive printable headers
    const distinctiveAscii = SIGNATURES.filter(
      (s) => s.asciiMagic.length >= 4 && !/^\.+$/.test(s.asciiMagic),
    );
    for (const sig of distinctiveAscii) {
      const idx = input.indexOf(sig.asciiMagic);
      if (idx !== -1) {
        const dedupKey = `ascii:${sig.id}:${idx}`;
        if (!seenKeys.has(dedupKey)) {
          seenKeys.add(dedupKey);
          hits.push({
            id: dedupKey,
            sig,
            matchKind: 'ASCII Magic',
            offsetLabel: `char ${idx}`,
            snippet: input.slice(idx, idx + 48),
          });
        }
      }
    }

    return hits;
  }, [input]);

  function handleDownloadBase64(token: string, filename: string) {
    setErrorMsg(null);
    try {
      const bytes = base64ToBytes(token);
      if (bytes.length === 0) {
        setErrorMsg('Decoded Base64 payload is empty.');
        return;
      }
      const blob = new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to decode Base64 token');
    }
  }

  async function handleSendBase64ToTriage(key: string, token: string, filename: string) {
    setErrorMsg(null);
    setTriagingKey(key);
    try {
      const job = await uploadBase64Triage(filename, token);
      onOpenTriageJob(job);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to send Base64 binary to Triage');
    } finally {
      setTriagingKey(null);
    }
  }

  const filteredSignatures = useMemo(() => {
    const q = tableFilter.trim().toLowerCase();
    if (!q) return SIGNATURES;
    return SIGNATURES.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.extension.toLowerCase().includes(q) ||
        s.hexDisplay.toLowerCase().includes(q) ||
        s.b64Prefixes.some((p) => p.toLowerCase().includes(q)) ||
        s.b64WildcardRegex.toLowerCase().includes(q) ||
        s.notes.toLowerCase().includes(q),
    );
  }, [tableFilter]);

  const inputLooksLikeBase64 = /^[A-Za-z0-9+/_-\s]{8,}={0,2}$/.test(input.trim());

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
          <div className="flex items-center gap-2">
            <Radar className="h-4 w-4 text-accent" />
            <div>
              <h2 className="text-sm font-semibold text-ink">
                Magic-Byte &amp; Base64 Signature Radar
              </h2>
              <p className="text-xs text-muted">
                Detect embedded file headers in Hex, ASCII, or Base64 including 2-byte wildcard groups (<code className="font-mono text-ink">TV[opqr]</code>, <code className="font-mono text-ink">UE[stuv]</code>, <code className="font-mono text-ink">H4[stuv]</code>, <code className="font-mono text-ink">Qk[0123]</code>).
              </p>
            </div>
          </div>

          {inputLooksLikeBase64 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleDownloadBase64(input, 'decoded.bin')}
                className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2.5 py-1 text-xs text-ink hover:border-accent/50"
              >
                <Download className="h-3.5 w-3.5 text-accent" />
                Download Base64 as Binary
              </button>
              <button
                type="button"
                disabled={triagingKey === 'full-input'}
                onClick={() =>
                  void handleSendBase64ToTriage('full-input', input, 'decoded-base64.bin')
                }
                className="inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2.5 py-1 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
              >
                {triagingKey === 'full-input' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileSearch className="h-3.5 w-3.5" />
                )}
                Decode &amp; Triage
              </button>
            </div>
          )}
        </div>

        <textarea
          rows={5}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Paste hex dump, ASCII text, or Base64 blob(s) to scan for embedded file signatures..."
          className="w-full rounded border border-border bg-canvas p-3 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
        />

        {errorMsg && (
          <div className="flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wider text-muted">
            Detected Signatures ({detections.length})
          </div>
          {detections.length === 0 ? (
            <div className="rounded border border-border bg-canvas px-3 py-4 text-center text-xs text-muted">
              {input.trim()
                ? 'No known file header signatures matched in input.'
                : 'Paste text above to scan against the offline signature catalog.'}
            </div>
          ) : (
            <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
              {detections.map((hit) => {
                const busy = triagingKey === hit.id;
                const suggestedName = `carved-${hit.sig.id}.${hit.sig.extension}`;
                return (
                  <div
                    key={hit.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-canvas px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-accent">{hit.sig.name}</span>
                        <span className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink">
                          {hit.matchKind}
                        </span>
                        <span className="font-mono text-[11px] text-muted">
                          @ {hit.offsetLabel}
                        </span>
                      </div>
                      <code className="block truncate font-mono text-[11px] text-muted">
                        {hit.snippet}
                      </code>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <CopyButton value={hit.base64Token ?? hit.snippet} label="Copy" />
                      {hit.base64Token && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              handleDownloadBase64(hit.base64Token!, suggestedName)
                            }
                            className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-ink hover:border-accent/50"
                          >
                            <Download className="h-3 w-3" />
                            .{hit.sig.extension}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void handleSendBase64ToTriage(
                                hit.id,
                                hit.base64Token!,
                                suggestedName,
                              )
                            }
                            className="inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/25 disabled:opacity-50"
                          >
                            {busy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <FileSearch className="h-3 w-3" />
                            )}
                            Send to Triage
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-ink">
            Offline Signature Table ({filteredSignatures.length} / {SIGNATURES.length})
          </h3>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <input
              type="text"
              value={tableFilter}
              onChange={(e) => setTableFilter(e.target.value)}
              placeholder="Filter formats, hex, Base64..."
              className="rounded border border-border bg-canvas py-1 pl-8 pr-3 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
            />
          </div>
        </div>

        <div className="max-h-72 overflow-auto rounded border border-border bg-canvas">
          <table className="w-full text-left font-mono text-xs">
            <thead className="sticky top-0 bg-surface">
              <tr className="border-b border-border text-[11px] text-muted">
                <th className="px-3 py-1.5">Format</th>
                <th className="px-3 py-1.5">Ext</th>
                <th className="px-3 py-1.5">Hex Magic</th>
                <th className="px-3 py-1.5">Base64 Prefix / Wildcard</th>
                <th className="px-3 py-1.5">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {filteredSignatures.map((sig) => (
                <tr key={sig.id} className="hover:bg-subtle/40">
                  <td className="px-3 py-1.5 text-ink">{sig.name}</td>
                  <td className="px-3 py-1.5 text-accent">.{sig.extension}</td>
                  <td className="px-3 py-1.5 text-ink">{sig.hexDisplay}</td>
                  <td className="px-3 py-1.5 text-amber-300">
                    {sig.b64WildcardRegex
                      ? `${sig.b64WildcardRegex.replace(/^\^/, '')}${
                          sig.b64Prefixes.length > 0 ? ` (${sig.b64Prefixes.join(', ')})` : ''
                        }`
                      : sig.b64Prefixes.join(', ') || '-'}
                  </td>
                  <td className="px-3 py-1.5 font-sans text-[11px] text-muted">{sig.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
