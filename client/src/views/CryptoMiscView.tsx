import { useEffect, useMemo, useState } from 'react';
import { KeyRound, QrCode, Radar, RotateCw, Table2 } from 'lucide-react';
import { CopyButton } from '../components/CopyButton';
import { CsvGeoCruncherLab } from '../components/crypto/CsvGeoCruncherLab';
import { QrReassemblerLab } from '../components/crypto/QrReassemblerLab';
import { SignatureRadarLab } from '../components/crypto/SignatureRadarLab';
import { decodeBase64Utf8 } from '../lib/encoding';
import type {
  SendToFileRef,
  SendToPayload,
  SendToSubTab,
  TriageJob,
  WorkbenchTabId,
} from '../types/api';

interface CryptoMiscViewProps {
  incomingPayload: SendToPayload | null;
  onOpenTriageJob: (job: TriageJob) => void;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

type CryptoSubTab = 'signatures' | 'qr' | 'csv' | 'encoding';

export const SUB_TABS: { id: CryptoSubTab; label: string; icon: typeof Radar }[] = [
  { id: 'signatures', label: 'Signature Radar', icon: Radar },
  { id: 'qr', label: 'QR Reassembler', icon: QrCode },
  { id: 'csv', label: 'CSV & Geo Cruncher', icon: Table2 },
  { id: 'encoding', label: 'Encoding & XOR', icon: KeyRound },
];

function safeEncodeBase64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = '';
  for (const b of bytes) {
    bin += String.fromCharCode(b);
  }
  return btoa(bin);
}

function hexToUtf8(input: string): string {
  const clean = input.replace(/[^0-9a-fA-F]/g, '');
  if (clean.length === 0 || clean.length % 2 !== 0) {
    return '[invalid hex string]';
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < clean.length; i += 2) {
    bytes[i / 2] = Number.parseInt(clean.slice(i, i + 2), 16);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function utf8ToHex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
}

function rotCaesar(input: string, shift: number): string {
  return input.replace(/[a-zA-Z]/g, (ch) => {
    const base = ch >= 'a' ? 97 : 65;
    return String.fromCharCode(((ch.charCodeAt(0) - base + shift + 26) % 26) + base);
  });
}

function scorePrintableAscii(text: string): number {
  let score = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code >= 32 && code <= 126) || code === 10 || code === 13) {
      score += 1;
    }
    if (/[a-zA-Z0-9_{}]/.test(text[i] ?? '')) {
      score += 1;
    }
  }
  return score;
}

export function CryptoMiscView({
  incomingPayload,
  onOpenTriageJob,
  onSendTo,
}: CryptoMiscViewProps) {
  const [subTab, setSubTab] = useState<CryptoSubTab>('signatures');
  const [input, setInput] = useState('');
  const [mode, setMode] = useState<
    'b64-dec' | 'b64-enc' | 'hex-dec' | 'hex-enc' | 'url-dec' | 'rot13'
  >('b64-dec');
  const [xorHexInput, setXorHexInput] = useState('');

  useEffect(() => {
    if (incomingPayload?.targetTab !== 'crypto') return;
    if (
      incomingPayload.subTab === 'signatures' ||
      incomingPayload.subTab === 'qr' ||
      incomingPayload.subTab === 'csv' ||
      incomingPayload.subTab === 'encoding'
    ) {
      setSubTab(incomingPayload.subTab);
    }
    if (incomingPayload.payload) {
      setInput(incomingPayload.payload);
      setXorHexInput(incomingPayload.payload);
    }
  }, [incomingPayload]);

  const transformed = useMemo(() => {
    if (!input) return '';
    switch (mode) {
      case 'b64-dec':
        return decodeBase64Utf8(input);
      case 'b64-enc':
        return safeEncodeBase64(input);
      case 'hex-dec':
        return hexToUtf8(input);
      case 'hex-enc':
        return utf8ToHex(input);
      case 'url-dec':
        try {
          return decodeURIComponent(input);
        } catch {
          return '[invalid URL encoding]';
        }
      case 'rot13':
        return rotCaesar(input, 13);
    }
  }, [input, mode]);

  const topXorCandidates = useMemo(() => {
    const clean = xorHexInput.replace(/[^0-9a-fA-F]/g, '');
    if (clean.length < 4 || clean.length % 2 !== 0) return [];
    const bytes: number[] = [];
    for (let i = 0; i < Math.min(clean.length, 512); i += 2) {
      bytes.push(Number.parseInt(clean.slice(i, i + 2), 16));
    }
    const candidates: { key: number; text: string; score: number }[] = [];
    for (let key = 1; key <= 255; key += 1) {
      const text = bytes.map((b) => String.fromCharCode(b ^ key)).join('');
      candidates.push({ key, text, score: scorePrintableAscii(text) });
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates.slice(0, 6);
  }, [xorHexInput]);

  const routedFileRef =
    incomingPayload?.targetTab === 'crypto' ? incomingPayload.fileRef : undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-surface p-2">
        {SUB_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`tactical-transition inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium ${
                active
                  ? 'border-accent/60 bg-subtle text-accent'
                  : 'border-transparent text-muted hover:border-border hover:bg-canvas/60 hover:text-ink'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {subTab === 'signatures' && (
        <SignatureRadarLab
          incomingPayload={incomingPayload}
          onOpenTriageJob={onOpenTriageJob}
        />
      )}

      {subTab === 'qr' && (
        <QrReassemblerLab
          incomingFileRef={incomingPayload?.subTab === 'qr' ? routedFileRef : undefined}
          onSendTo={onSendTo}
        />
      )}

      {subTab === 'csv' && (
        <CsvGeoCruncherLab
          incomingFileRef={incomingPayload?.subTab === 'csv' ? routedFileRef : undefined}
        />
      )}

      {subTab === 'encoding' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-accent" />
                <h2 className="text-sm font-semibold text-ink">Crypto &amp; Encoding Bench</h2>
              </div>
              {incomingPayload?.targetTab === 'crypto' && incomingPayload.label && (
                <span className="rounded bg-accent/15 px-2 py-0.5 font-mono text-[11px] text-accent">
                  Loaded: {incomingPayload.label}
                </span>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'b64-dec', label: 'Base64 Decode' },
                { id: 'b64-enc', label: 'Base64 Encode' },
                { id: 'hex-dec', label: 'Hex -> UTF-8' },
                { id: 'hex-enc', label: 'UTF-8 -> Hex' },
                { id: 'url-dec', label: 'URL Decode' },
                { id: 'rot13', label: 'ROT13' },
              ].map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => setMode(btn.id as typeof mode)}
                  className={`tactical-transition rounded border px-2.5 py-1 font-mono text-xs ${
                    mode === btn.id
                      ? 'border-accent/60 bg-accent/15 text-accent'
                      : 'border-border bg-canvas text-muted hover:text-ink'
                  }`}
                >
                  {btn.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-muted">Input</label>
                <textarea
                  rows={7}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Paste Base64, hex, URL-encoded payload, or ciphertext..."
                  className="w-full rounded border border-border bg-canvas p-2.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-[11px] font-medium text-muted">Output</label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setInput(transformed)}
                      className="inline-flex items-center gap-1 rounded border border-border bg-subtle px-2 py-0.5 text-[11px] text-muted hover:text-ink"
                    >
                      <RotateCw className="h-3 w-3" />
                      Use as Input
                    </button>
                    <CopyButton value={transformed} label="Output" />
                  </div>
                </div>
                <textarea
                  rows={7}
                  readOnly
                  value={transformed}
                  className="w-full rounded border border-border bg-canvas p-2.5 font-mono text-xs text-accent focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
            <div className="border-b border-border pb-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-ink">
                Single-Byte XOR Hex Scorer (Top Printable Matches)
              </h3>
            </div>

            <input
              type="text"
              value={xorHexInput}
              onChange={(e) => setXorHexInput(e.target.value)}
              placeholder="Paste hex ciphertext (e.g. 1c0b0d091b...)"
              className="w-full rounded border border-border bg-canvas px-3 py-2 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
            />

            {topXorCandidates.length > 0 && (
              <div className="space-y-1.5">
                {topXorCandidates.map((cand) => (
                  <div
                    key={cand.key}
                    className="flex items-center justify-between gap-3 rounded border border-border bg-canvas px-3 py-1.5 font-mono text-xs"
                  >
                    <span className="shrink-0 text-accent">
                      0x{cand.key.toString(16).padStart(2, '0')} ({cand.key})
                    </span>
                    <code className="truncate text-ink">{cand.text}</code>
                    <CopyButton value={cand.text} label="Copy" />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
