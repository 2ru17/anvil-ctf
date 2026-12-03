import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Hash, Loader2, Play, ShieldAlert, Square } from 'lucide-react';
import { OutputActionBar } from '../OutputActionBar';
import {
  fetchJobWordlist,
  fetchMiniWordlist,
  runBackendHashCrack,
} from '../../lib/apiClient';
import {
  crackHashesClientSide,
  identifyHashes,
  type ClientCrackHit,
} from '../../lib/hashTools';
import type {
  HashCrackResponse,
  HealthResponse,
  SendToFileRef,
  SendToPayload,
  SendToSubTab,
  TriageJob,
  WorkbenchTabId,
} from '../../types/api';

interface HashCrackerLabProps {
  activeJob: TriageJob | null;
  health: HealthResponse | null;
  incomingPayload: SendToPayload | null;
  onOpenTriageJob?: (job: TriageJob) => void;
  onSendTo?: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

export function HashCrackerLab({
  activeJob,
  health,
  incomingPayload,
  onOpenTriageJob,
  onSendTo,
}: HashCrackerLabProps) {
  const uid = useId();
  const [hashInput, setHashInput] = useState('');
  const [customWordsRaw, setCustomWordsRaw] = useState('');
  const [useJobWordlist, setUseJobWordlist] = useState(true);
  const [includeMini, setIncludeMini] = useState(true);
  const [includeMutations, setIncludeMutations] = useState(true);

  const [crackingClient, setCrackingClient] = useState(false);
  const [progress, setProgress] = useState<{ tested: number; total: number } | null>(null);
  const [clientHits, setClientHits] = useState<ClientCrackHit[]>([]);
  const [clientSummary, setClientSummary] = useState<string | null>(null);

  const [backendEngine, setBackendEngine] = useState<'auto' | 'john' | 'hashcat'>('auto');
  const [backendFormat, setBackendFormat] = useState('auto');
  const [backendRunning, setBackendRunning] = useState(false);
  const [backendResult, setBackendResult] = useState<HashCrackResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (incomingPayload?.targetTab === 'crypto' && incomingPayload.subTab === 'hashes') {
      if (incomingPayload.payload) {
        setHashInput(incomingPayload.payload);
      }
    }
  }, [incomingPayload]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const identified = useMemo(() => identifyHashes(hashInput), [hashInput]);

  const johnTool = health?.tools.find((t) => t.name === 'john');
  const hashcatTool = health?.tools.find((t) => t.name === 'hashcat');

  async function buildCandidateList(): Promise<string[]> {
    const custom = customWordsRaw
      .split(/\r?\n/)
      .map((w) => w.trim())
      .filter(Boolean);
    const seen = new Set<string>();
    const list: string[] = [];
    const push = (w: string) => {
      if (!w || seen.has(w)) return;
      seen.add(w);
      list.push(w);
    };

    for (const w of custom) push(w);

    if (activeJob && useJobWordlist) {
      const wl = await fetchJobWordlist(activeJob.jobId, {
        includeMini,
        includePermutations: true,
        maxCandidates: 15_000,
      });
      for (const w of wl.candidates) push(w);
    } else if (includeMini) {
      const mini = await fetchMiniWordlist();
      for (const w of mini.candidates) push(w);
    }

    return list;
  }

  async function handleClientCrack() {
    if (identified.length === 0) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setErrorMsg(null);
    setClientHits([]);
    setClientSummary(null);
    setCrackingClient(true);
    setProgress(null);

    try {
      const candidates = await buildCandidateList();
      if (candidates.length === 0) {
        setErrorMsg('Provide custom words or enable the mini/job wordlist.');
        return;
      }

      const res = await crackHashesClientSide({
        hashes: identified,
        candidates,
        includeMutations,
        onProgress: (tested, total) => setProgress({ tested, total }),
        signal: controller.signal,
      });
      setClientHits(res.hits);
      setClientSummary(
        `Tested ${res.testedCandidates} candidate(s) in ${res.durationMs}ms${res.cancelled ? ' (cancelled)' : ''}; matched ${res.hits.length} hash(es).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Client hash cracking failed');
    } finally {
      setCrackingClient(false);
    }
  }

  async function handleBackendCrack() {
    const target = identified[0];
    if (!target) return;
    setErrorMsg(null);
    setBackendRunning(true);
    setBackendResult(null);
    try {
      const custom = customWordsRaw
        .split(/\r?\n/)
        .map((w) => w.trim())
        .filter(Boolean)
        .slice(0, 500);

      const res = await runBackendHashCrack({
        hash: target.raw,
        format: backendFormat,
        engine: backendEngine,
        jobId: useJobWordlist && activeJob ? activeJob.jobId : undefined,
        includeMini,
        customWords: custom,
      });
      setBackendResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Backend hash crack failed');
    } finally {
      setBackendRunning(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Hash className="h-4 w-4 text-accent" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-ink">
                Offline Hash Identifier &amp; Wordlist Cracker
              </h2>
              <p className="text-xs text-muted">
                Detects MD5, SHA-1, SHA-256, SHA-512, NTLM, bcrypt, and Linux $1$/$5$/$6$/$y$ hashes. Runs fast in-browser cracking (MD5/SHA-1/SHA-256/NTLM) or delegates to local john / hashcat.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 font-mono text-[10px]">
            <span
              className={`rounded border px-2 py-0.5 ${
                johnTool?.installed
                  ? 'border-accent/40 bg-accent/10 text-accent'
                  : 'border-border bg-canvas text-amber-300'
              }`}
            >
              john: {johnTool?.installed ? 'ready' : 'not installed'}
            </span>
            <span
              className={`rounded border px-2 py-0.5 ${
                hashcatTool?.installed
                  ? 'border-accent/40 bg-accent/10 text-accent'
                  : 'border-border bg-canvas text-amber-300'
              }`}
            >
              hashcat: {hashcatTool?.installed ? 'ready' : 'not installed'}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label htmlFor={`${uid}-hashes`} className="text-xs font-semibold text-ink">
                Hashes (one per line)
              </label>
              {activeJob && activeJob.indicators.hashes.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setHashInput(activeJob.indicators.hashes.map((h) => h.hash).join('\n'))
                  }
                  className="rounded border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[10px] text-accent hover:bg-accent/20"
                >
                  Load {activeJob.indicators.hashes.length} Job Hash(es)
                </button>
              )}
            </div>
            <textarea
              id={`${uid}-hashes`}
              rows={5}
              value={hashInput}
              onChange={(e) => setHashInput(e.target.value)}
              placeholder="Paste MD5, SHA-1, SHA-256, SHA-512, NTLM, LM:NT, bcrypt ($2b$...), or Linux crypt ($6$...) hashes..."
              className="w-full rounded border border-border bg-canvas p-2.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
            />
          </div>

          <div className="space-y-2">
            <label htmlFor={`${uid}-custom-words`} className="block text-xs font-semibold text-ink">
              Custom Wordlist Additions (one per line)
            </label>
            <textarea
              id={`${uid}-custom-words`}
              rows={5}
              value={customWordsRaw}
              onChange={(e) => setCustomWordsRaw(e.target.value)}
              placeholder="Optional extra candidate words..."
              className="w-full rounded border border-border bg-canvas p-2.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
            />
          </div>
        </div>

        {identified.length > 0 && (
          <div className="space-y-1.5 rounded border border-border bg-canvas p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
              Identified Format ({identified.length})
            </div>
            <div className="max-h-36 space-y-1 overflow-y-auto">
              {identified.map((item) => (
                <div
                  key={item.raw}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/70 bg-surface px-2.5 py-1 font-mono text-xs"
                >
                  <code className="max-w-md truncate text-ink">{item.raw}</code>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.formats.map((fmt) => (
                      <span
                        key={fmt}
                        className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] text-accent"
                      >
                        {fmt}
                      </span>
                    ))}
                    <span className="text-[10px] text-muted">
                      {item.clientCrackable ? 'in-browser + CLI' : 'CLI (john/hashcat)'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-4 text-xs">
          <label htmlFor={`${uid}-wl-mini`} className="inline-flex items-center gap-1.5 text-ink">
            <input
              id={`${uid}-wl-mini`}
              type="checkbox"
              checked={includeMini}
              onChange={(e) => setIncludeMini(e.target.checked)}
              className="accent-accent"
            />
            Bundled CTF Wordlist
          </label>
          <label htmlFor={`${uid}-wl-job`} className="inline-flex items-center gap-1.5 text-ink">
            <input
              id={`${uid}-wl-job`}
              type="checkbox"
              checked={useJobWordlist}
              onChange={(e) => setUseJobWordlist(e.target.checked)}
              disabled={!activeJob}
              className="accent-accent"
            />
            Active Job Seeded Tokens {activeJob ? `(${activeJob.identity.sanitizedName})` : '(none)'}
          </label>
          <label htmlFor={`${uid}-wl-mut`} className="inline-flex items-center gap-1.5 text-muted">
            <input
              id={`${uid}-wl-mut`}
              type="checkbox"
              checked={includeMutations}
              onChange={(e) => setIncludeMutations(e.target.checked)}
              className="accent-accent"
            />
            Quick Suffix Mutations (123 / !)
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
          <div className="flex flex-wrap items-center gap-2">
            {!crackingClient ? (
              <button
                type="button"
                disabled={identified.length === 0}
                onClick={() => void handleClientCrack()}
                className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                Crack In-Browser (MD5 / SHA-1 / SHA-256 / NTLM)
              </button>
            ) : (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex items-center gap-1.5 rounded border border-red-500/50 bg-red-500/15 px-3 py-1.5 text-xs font-semibold text-red-300"
              >
                <Square className="h-3.5 w-3.5" />
                Stop ({progress ? `${progress.tested}/${progress.total}` : 'starting'})
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Backend cracker engine"
              value={backendEngine}
              onChange={(e) => setBackendEngine(e.target.value as 'auto' | 'john' | 'hashcat')}
              className="rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
            >
              <option value="auto">Auto (john / hashcat)</option>
              <option value="john">John the Ripper</option>
              <option value="hashcat">Hashcat</option>
            </select>
            <select
              aria-label="Backend hash format"
              value={backendFormat}
              onChange={(e) => setBackendFormat(e.target.value)}
              className="rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
            >
              <option value="auto">Format: Auto</option>
              <option value="raw-md5">raw-md5</option>
              <option value="raw-sha1">raw-sha1</option>
              <option value="raw-sha256">raw-sha256</option>
              <option value="raw-sha512">raw-sha512</option>
              <option value="nt">NTLM (nt)</option>
              <option value="bcrypt">bcrypt</option>
              <option value="md5crypt">Linux $1$ (md5crypt)</option>
              <option value="sha256crypt">Linux $5$ (sha256crypt)</option>
              <option value="sha512crypt">Linux $6$ (sha512crypt)</option>
              <option value="yescrypt">Linux $y$ (yescrypt)</option>
            </select>
            <button
              type="button"
              disabled={backendRunning || identified.length === 0}
              onClick={() => void handleBackendCrack()}
              className="tactical-transition inline-flex items-center gap-1.5 rounded border border-border bg-canvas px-3 py-1.5 text-xs font-medium text-ink hover:border-accent/50 disabled:opacity-50"
            >
              {backendRunning && <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />}
              Run Local CLI Cracker (First Hash)
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {clientSummary && (
          <div className="space-y-2 border-t border-border pt-3">
            <div className="font-mono text-xs text-muted">{clientSummary}</div>
            {clientHits.length > 0 && (
              <div className="space-y-1.5">
                {clientHits.map((hit) => (
                  <div
                    key={`${hit.hash}-${hit.format}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-accent/50 bg-accent/10 px-3 py-2 font-mono text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-accent" />
                      <span className="rounded bg-canvas px-1.5 py-0.5 text-[10px] text-accent">
                        {hit.format}
                      </span>
                      <span className="text-ink">{hit.plaintext}</span>
                      <span className="truncate text-[11px] text-muted">({hit.hash})</span>
                    </div>
                    <OutputActionBar
                      compact
                      value={hit.plaintext}
                      label="Cracked hash plaintext"
                      copyLabel="Copy Plaintext"
                      onOpenTriageJob={onOpenTriageJob}
                      triageFilename="cracked-plaintext.txt"
                      onSendTo={onSendTo}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {backendResult && (
          <div className="space-y-2 border-t border-border pt-3">
            {!backendResult.installed ? (
              <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                {backendResult.log}
              </div>
            ) : backendResult.cracked && backendResult.plaintext !== null ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-accent/50 bg-accent/15 px-3 py-2 font-mono text-xs text-accent">
                <span>
                  Cracked via {backendResult.engine} ({backendResult.formatUsed}) in {backendResult.durationMs}ms:{' '}
                  <strong className="text-ink">{backendResult.plaintext}</strong>
                </span>
                <OutputActionBar
                  compact
                  value={backendResult.plaintext}
                  label="Cracked hash plaintext"
                  copyLabel="Copy Plaintext"
                  onOpenTriageJob={onOpenTriageJob}
                  triageFilename="cracked-plaintext.txt"
                  onSendTo={onSendTo}
                />
              </div>
            ) : (
              <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                {backendResult.engine} tested {backendResult.wordlistSize} candidate(s) in {backendResult.durationMs}ms; no match found.
              </div>
            )}
            <pre className="max-h-40 overflow-auto rounded border border-border bg-canvas p-2.5 font-mono text-[11px] text-muted">
              {backendResult.log}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
