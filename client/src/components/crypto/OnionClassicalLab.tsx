import { useEffect, useId, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  FileUp,
  Layers,
  Loader2,
  Send,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';
import { fetchLocalApi, uploadBase64Triage } from '../../lib/apiClient';
import { base64ToBytes } from '../../lib/encoding';
import { unwrapOnion, type OnionResult } from '../../lib/onionDecoder';
import type {
  SendToFileRef,
  SendToPayload,
  SendToSubTab,
  TriageJob,
  WorkbenchTabId,
} from '../../types/api';

interface OnionClassicalLabProps {
  activeJob: TriageJob | null;
  incomingPayload: SendToPayload | null;
  onOpenTriageJob: (job: TriageJob) => void;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

export function OnionClassicalLab({
  activeJob,
  incomingPayload,
  onOpenTriageJob,
  onSendTo,
}: OnionClassicalLabProps) {
  const uid = useId();
  const [onionInput, setOnionInput] = useState('');
  const [onionFileBytes, setOnionFileBytes] = useState<{ name: string; bytes: Uint8Array } | null>(
    null,
  );
  const [maxDepth, setMaxDepth] = useState(20);
  const [onionRunning, setOnionRunning] = useState(false);
  const [onionError, setOnionError] = useState<string | null>(null);
  const [onionResult, setOnionResult] = useState<OnionResult | null>(null);
  const [expandedSteps, setExpandedSteps] = useState<Record<number, boolean>>({});
  const [triagingPayload, setTriagingPayload] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (incomingPayload?.targetTab !== 'crypto') return;
    if (incomingPayload.subTab !== 'onion' && incomingPayload.subTab !== 'encoding') return;

    if (incomingPayload.payload) {
      setOnionInput(incomingPayload.payload);
      setOnionFileBytes(null);
    } else if (incomingPayload.fileRef) {
      const ref = incomingPayload.fileRef;
      void fetchLocalApi(ref.downloadUrl)
        .then((res) => res.arrayBuffer())
        .then((buf) => {
          const bytes = new Uint8Array(buf);
          setOnionFileBytes({ name: ref.name, bytes });
          const textSample = new TextDecoder('utf-8', { fatal: false }).decode(
            bytes.subarray(0, 65_536),
          );
          setOnionInput(textSample);
        })
        .catch(() => {
          setOnionError('Failed to load routed artifact bytes');
        });
    }
  }, [incomingPayload]);

  async function runOnionUnwrap(overrideBytes?: Uint8Array) {
    setOnionError(null);
    setOnionRunning(true);
    try {
      const source = overrideBytes ?? onionFileBytes?.bytes ?? onionInput;
      if (
        (typeof source === 'string' && !source.trim()) ||
        (source instanceof Uint8Array && source.length === 0)
      ) {
        setOnionError('Paste encoded text or upload a file to unwrap.');
        setOnionResult(null);
        return;
      }
      const res = await unwrapOnion(source, { maxDepth });
      setOnionResult(res);
      const nextExpanded: Record<number, boolean> = {};
      if (res.steps.length > 0) {
        const last = res.steps[res.steps.length - 1];
        if (last) nextExpanded[last.depth] = true;
      }
      setExpandedSteps(nextExpanded);
    } catch (err) {
      setOnionError(err instanceof Error ? err.message : 'Onion decode failed');
    } finally {
      setOnionRunning(false);
    }
  }

  async function handleOnionFileUpload(file: File | undefined) {
    if (!file) return;
    setOnionError(null);
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    setOnionFileBytes({ name: file.name, bytes });
    setOnionInput(`[Loaded binary/text file: ${file.name} (${bytes.length} bytes)]`);
    await runOnionUnwrap(bytes);
  }

  async function handleLoadActiveJobBytes() {
    if (!activeJob) return;
    setOnionError(null);
    try {
      const encodedSegments = activeJob.inputRelativePath
        .split('/')
        .map(encodeURIComponent)
        .join('/');
      const url = `/api/triage/${encodeURIComponent(activeJob.jobId)}/files/${encodedSegments}`;
      const res = await fetchLocalApi(url);
      if (!res.ok) throw new Error('Failed to fetch active job bytes');
      const bytes = new Uint8Array(await res.arrayBuffer());
      setOnionFileBytes({ name: activeJob.identity.sanitizedName, bytes });
      setOnionInput(
        `[Loaded job artifact: ${activeJob.identity.sanitizedName} (${bytes.length} bytes)]`,
      );
      await runOnionUnwrap(bytes);
    } catch (err) {
      setOnionError(err instanceof Error ? err.message : 'Failed to load active job');
    }
  }

  async function sendPayloadToTriage(base64Payload: string, defaultName: string) {
    setTriagingPayload(true);
    setOnionError(null);
    try {
      const job = await uploadBase64Triage(defaultName, base64Payload);
      onOpenTriageJob(job);
    } catch (err) {
      setOnionError(err instanceof Error ? err.message : 'Send to Triage failed');
    } finally {
      setTriagingPayload(false);
    }
  }

  function downloadBase64Bytes(base64Payload: string, filename: string) {
    const bytes = base64ToBytes(base64Payload);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }


  return (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-accent" aria-hidden="true" />
                <div>
                  <h2 className="text-sm font-semibold text-ink">
                    Recursive Auto-Unwrap Onion Decoder
                  </h2>
                  <p className="text-xs text-muted">
                    Recursively decodes Base64, Base64URL, Base32, Base85/ASCII85, Hex, URL-encoding, Binary, Octal, Zlib/Deflate, and Gzip entirely in-browser.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  onChange={(e) => {
                    void handleOnionFileUpload(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="tactical-transition inline-flex items-center gap-1.5 rounded border border-border bg-canvas px-2.5 py-1 text-xs text-ink hover:border-accent/50"
                >
                  <FileUp className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  Load File Bytes
                </button>
                {activeJob && (
                  <button
                    type="button"
                    onClick={() => void handleLoadActiveJobBytes()}
                    className="tactical-transition inline-flex items-center gap-1.5 rounded border border-border bg-canvas px-2.5 py-1 text-xs text-ink hover:border-accent/50"
                  >
                    Load Active Job
                  </button>
                )}
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label htmlFor={`${uid}-onion-input`} className="text-[11px] font-medium text-muted">
                  Encoded Text or Loaded File Payload
                </label>
                {onionFileBytes && (
                  <button
                    type="button"
                    onClick={() => {
                      setOnionFileBytes(null);
                      setOnionInput('');
                    }}
                    className="text-[11px] text-amber-300 hover:underline"
                  >
                    Clear Loaded File ({onionFileBytes.name})
                  </button>
                )}
              </div>
              <textarea
                id={`${uid}-onion-input`}
                rows={5}
                value={onionInput}
                onChange={(e) => {
                  setOnionInput(e.target.value);
                  if (onionFileBytes) setOnionFileBytes(null);
                }}
                placeholder="Paste multi-layer encoded payload (Base64 / Hex / Base32 / Base85 / URL / Binary / Octal) or load binary gzip/zlib bytes..."
                className="w-full rounded border border-border bg-canvas p-2.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <label htmlFor={`${uid}-max-depth`} className="text-xs text-muted">
                  Max Depth:
                </label>
                <input
                  id={`${uid}-max-depth`}
                  type="number"
                  min={1}
                  max={50}
                  value={maxDepth}
                  onChange={(e) =>
                    setMaxDepth(Math.min(50, Math.max(1, Number.parseInt(e.target.value, 10) || 20)))
                  }
                  className="w-20 rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink focus:border-accent/60 focus:outline-none"
                />
              </div>

              <button
                type="button"
                disabled={onionRunning}
                onClick={() => void runOnionUnwrap()}
                className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3.5 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
              >
                {onionRunning ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {onionRunning ? 'Unwrapping...' : 'Auto-Unwrap Layers'}
              </button>
            </div>

            {onionError && (
              <div
                role="alert"
                className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300"
              >
                {onionError}
              </div>
            )}
          </div>

          {onionResult && (
            <div className="space-y-4">
              <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-ink">
                      Final Unwrapped Output ({onionResult.steps.length} layer
                      {onionResult.steps.length === 1 ? '' : 's'})
                    </h3>
                    <span className="rounded border border-border bg-canvas px-2 py-0.5 font-mono text-[10px] text-muted">
                      stop: {onionResult.stoppedReason}
                    </span>
                    <span className="rounded border border-border bg-canvas px-2 py-0.5 font-mono text-[10px] text-ink">
                      {onionResult.finalBytesLength} bytes
                    </span>
                    {onionResult.finalMagic && (
                      <span className="rounded border border-accent/50 bg-accent/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-accent">
                        Magic: {onionResult.finalMagic.name} (.{onionResult.finalMagic.extension})
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {onionResult.finalIsText && (
                      <CopyButton value={onionResult.finalText} label="Copy Text" />
                    )}
                    <CopyButton value={onionResult.finalHexPreview} label="Copy Hex" />
                    <button
                      type="button"
                      disabled={triagingPayload}
                      onClick={() =>
                        void sendPayloadToTriage(
                          onionResult.finalBase64,
                          onionResult.finalMagic
                            ? `unwrapped.${onionResult.finalMagic.extension}`
                            : 'unwrapped.txt',
                        )
                      }
                      className="tactical-transition inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2.5 py-1 text-[11px] font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                    >
                      <Send className="h-3 w-3" aria-hidden="true" />
                      Send to Triage
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onSendTo(
                          'cyberchef',
                          onionResult.finalIsText ? onionResult.finalText : onionResult.finalBase64,
                          'Onion unwrapped output',
                        )
                      }
                      className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-1 text-[11px] text-muted hover:text-ink"
                    >
                      <Binary className="h-3 w-3" aria-hidden="true" />
                      CyberChef
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadBase64Bytes(
                          onionResult.finalBase64,
                          onionResult.finalMagic
                            ? `unwrapped.${onionResult.finalMagic.extension}`
                            : 'unwrapped.bin',
                        )
                      }
                      className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-1 text-[11px] text-ink hover:border-accent/50"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      Save
                    </button>
                  </div>
                </div>

                {onionResult.finalIsText ? (
                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-canvas p-3 font-mono text-xs text-accent">
                    {onionResult.finalText || '(empty output)'}
                  </pre>
                ) : (
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-muted">
                      Binary output detected. Hex preview (first 128 bytes):
                    </div>
                    <pre className="overflow-x-auto rounded border border-border bg-canvas p-3 font-mono text-xs text-ink">
                      {onionResult.finalHexPreview}
                    </pre>
                  </div>
                )}
              </div>

              {onionResult.steps.length > 0 && (
                <div className="rounded-lg border border-border bg-surface p-4 space-y-2.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                    Transform Chain ({onionResult.steps.length} step
                    {onionResult.steps.length === 1 ? '' : 's'})
                  </h3>
                  <div className="space-y-2">
                    {onionResult.steps.map((step) => {
                      const isOpen = Boolean(expandedSteps[step.depth]);
                      const panelId = `${uid}-step-${step.depth}`;
                      return (
                        <div
                          key={step.depth}
                          className="rounded border border-border bg-canvas"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                            <button
                              type="button"
                              aria-expanded={isOpen}
                              aria-controls={panelId}
                              onClick={() =>
                                setExpandedSteps((prev) => ({
                                  ...prev,
                                  [step.depth]: !isOpen,
                                }))
                              }
                              className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs"
                            >
                              {isOpen ? (
                                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                              )}
                              <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[10px] text-accent">
                                #{step.depth}
                              </span>
                              <span className="font-semibold text-ink">{step.encoding}</span>
                              <span className="font-mono text-[11px] text-muted">
                                {step.inputBytes}B -&gt; {step.outputBytes}B
                              </span>
                              {step.magic && (
                                <span className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                                  {step.magic.name}
                                </span>
                              )}
                            </button>

                            <div className="flex shrink-0 items-center gap-1.5">
                              <CopyButton
                                value={step.isText ? step.textPreview : step.hexPreview}
                                label="Copy"
                              />
                              <button
                                type="button"
                                disabled={triagingPayload}
                                onClick={() =>
                                  void sendPayloadToTriage(
                                    step.base64Payload,
                                    step.magic
                                      ? `layer-${step.depth}.${step.magic.extension}`
                                      : `layer-${step.depth}.bin`,
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-[10px] text-muted hover:border-accent/50 hover:text-accent"
                              >
                                <Send className="h-2.5 w-2.5" aria-hidden="true" />
                                Triage
                              </button>
                            </div>
                          </div>

                          {isOpen && (
                            <div id={panelId} className="border-t border-border/70 p-3">
                              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-ink">
                                {step.isText ? step.textPreview : step.hexPreview}
                              </pre>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
  );
}
