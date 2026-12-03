import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  FileUp,
  KeyRound,
  Layers,
  Loader2,
  Sparkles,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';
import { OutputActionBar } from '../OutputActionBar';
import { fetchLocalApi, uploadBase64Triage } from '../../lib/apiClient';
import {
  applyByteAdditiveShift,
  applyRepeatingXor,
  atbashTransform,
  attackVigenere,
  breakRepeatingKeyXor,
  bruteAffine,
  bruteCaesar,
  bruteRailFence,
  bruteSingleByteXor,
  cribDragXor,
  estimateVigenereKeyLengths,
  estimateXorKeyLengths,
  parseCipherInput,
  scoreSweepCandidate,
  vigenereDecrypt,
  vigenereEncrypt,
  type CipherInputFormat,
} from '../../lib/classicalCrypto';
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

type ClassicalMode = 'onion' | 'xor' | 'caesar-vig' | 'other-ciphers';
type XorMode = 'single' | 'repeating' | 'crib';

export function OnionClassicalLab({
  activeJob,
  incomingPayload,
  onOpenTriageJob,
  onSendTo,
}: OnionClassicalLabProps) {
  const uid = useId();
  const [mode, setMode] = useState<ClassicalMode>('onion');

  // Onion state
  const [onionInput, setOnionInput] = useState('');
  const [onionFileBytes, setOnionFileBytes] = useState<{ name: string; bytes: Uint8Array } | null>(
    null,
  );
  const [maxDepth, setMaxDepth] = useState(20);
  const [runCipherSweep, setRunCipherSweep] = useState(true);
  const [sweepCrib, setSweepCrib] = useState('flag{');
  const [manualShiftOffset, setManualShiftOffset] = useState(0);
  const [onionRunning, setOnionRunning] = useState(false);
  const [onionError, setOnionError] = useState<string | null>(null);
  const [onionResult, setOnionResult] = useState<OnionResult | null>(null);
  const [expandedSteps, setExpandedSteps] = useState<Record<number, boolean>>({});
  const [triagingPayload, setTriagingPayload] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastAutoDecodeTsRef = useRef<number>(0);

  // XOR state
  const [xorRawInput, setXorRawInput] = useState('');
  const [xorFormat, setXorFormat] = useState<CipherInputFormat>('auto');
  const [xorMode, setXorMode] = useState<XorMode>('single');
  const [showAll256, setShowAll256] = useState(false);
  const [selectedXorKeyLen, setSelectedXorKeyLen] = useState<number>(4);
  const [manualXorKey, setManualXorKey] = useState('');
  const [cribText, setCribText] = useState('flag{');
  const [cribKeyLenHint, setCribKeyLenHint] = useState('');

  // Caesar / Vigenere state
  const [alphaInput, setAlphaInput] = useState('');
  const [showAllRot, setShowAllRot] = useState(false);
  const [vigKey, setVigKey] = useState('');
  const [vigMode, setVigMode] = useState<'decrypt' | 'encrypt'>('decrypt');
  const [vigAutoKeyLen, setVigAutoKeyLen] = useState('');

  // Atbash / Rail / Affine state
  const [classicInput, setClassicInput] = useState('');
  const [railMin, setRailMin] = useState(2);
  const [railMax, setRailMax] = useState(10);

  useEffect(() => {
    if (incomingPayload?.targetTab !== 'crypto') return;
    if (incomingPayload.subTab !== 'onion' && incomingPayload.subTab !== 'encoding') return;

    const shouldAutoRun =
      Boolean(incomingPayload.label?.startsWith('Auto-Decode')) &&
      lastAutoDecodeTsRef.current !== incomingPayload.timestamp;

    if (incomingPayload.payload) {
      setOnionInput(incomingPayload.payload);
      setOnionFileBytes(null);
      setXorRawInput(incomingPayload.payload);
      setAlphaInput(incomingPayload.payload);
      setClassicInput(incomingPayload.payload);
      setMode('onion');
      if (shouldAutoRun) {
        lastAutoDecodeTsRef.current = incomingPayload.timestamp;
        setOnionError(null);
        setOnionRunning(true);
        void unwrapOnion(incomingPayload.payload, {
          maxDepth,
          runCipherSweep,
          customCrib: sweepCrib,
        })
          .then((res) => {
            setOnionResult(res);
            setManualShiftOffset(0);
            const nextExpanded: Record<number, boolean> = {};
            if (res.steps.length > 0) {
              const last = res.steps[res.steps.length - 1];
              if (last) nextExpanded[last.depth] = true;
            }
            setExpandedSteps(nextExpanded);
          })
          .catch((err) => {
            setOnionError(err instanceof Error ? err.message : 'Onion decode failed');
          })
          .finally(() => {
            setOnionRunning(false);
          });
      }
    } else if (incomingPayload.fileRef) {
      const ref = incomingPayload.fileRef;
      setMode('onion');
      if (shouldAutoRun) {
        lastAutoDecodeTsRef.current = incomingPayload.timestamp;
      }
      void fetchLocalApi(ref.downloadUrl)
        .then((res) => res.arrayBuffer())
        .then((buf) => {
          const bytes = new Uint8Array(buf);
          setOnionFileBytes({ name: ref.name, bytes });
          const textSample = new TextDecoder('utf-8', { fatal: false }).decode(
            bytes.subarray(0, 65_536),
          );
          setOnionInput(textSample);
          if (shouldAutoRun) {
            return unwrapOnion(bytes, {
              maxDepth,
              runCipherSweep,
              customCrib: sweepCrib,
            }).then((res) => {
              setOnionResult(res);
              setManualShiftOffset(0);
              const nextExpanded: Record<number, boolean> = {};
              if (res.steps.length > 0) {
                const last = res.steps[res.steps.length - 1];
                if (last) nextExpanded[last.depth] = true;
              }
              setExpandedSteps(nextExpanded);
            });
          }
          return undefined;
        })
        .catch(() => {
          setOnionError('Failed to load routed artifact bytes');
        });
    }
  }, [incomingPayload, maxDepth, runCipherSweep, sweepCrib]);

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
      const res = await unwrapOnion(source, {
        maxDepth,
        runCipherSweep,
        customCrib: sweepCrib,
      });
      setOnionResult(res);
      setManualShiftOffset(0);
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

  function useAsOnionInput(text: string) {
    setOnionFileBytes(null);
    setOnionInput(text);
    setMode('onion');
  }

  function useAsClassicalInput(text: string) {
    if (mode === 'xor') setXorRawInput(text);
    else if (mode === 'caesar-vig') setAlphaInput(text);
    else if (mode === 'other-ciphers') setClassicInput(text);
    else setOnionInput(text);
  }

  const manualShiftPreview = useMemo(() => {
    if (!onionResult) return null;
    const raw = base64ToBytes(onionResult.finalBase64);
    const shifted = applyByteAdditiveShift(raw, manualShiftOffset);
    const text = new TextDecoder('utf-8', { fatal: false }).decode(shifted);
    const stats = scoreSweepCandidate(text, sweepCrib);
    return { text, ...stats };
  }, [onionResult, manualShiftOffset, sweepCrib]);

  // XOR computations
  const parsedXor = useMemo<{ bytes: Uint8Array; error: string | null }>(() => {
    if (!xorRawInput.trim()) return { bytes: new Uint8Array(0), error: null };
    try {
      return { bytes: parseCipherInput(xorRawInput, xorFormat), error: null };
    } catch (err) {
      return {
        bytes: new Uint8Array(0),
        error: err instanceof Error ? err.message : 'Invalid ciphertext format',
      };
    }
  }, [xorRawInput, xorFormat]);

  const singleByteCandidates = useMemo(
    () => bruteSingleByteXor(parsedXor.bytes),
    [parsedXor.bytes],
  );

  const keyLengthEstimates = useMemo(
    () => (parsedXor.bytes.length >= 8 ? estimateXorKeyLengths(parsedXor.bytes, 2, 32) : []),
    [parsedXor.bytes],
  );

  const repeatingXorBreak = useMemo(() => {
    if (parsedXor.bytes.length === 0 || selectedXorKeyLen < 1) return null;
    return breakRepeatingKeyXor(parsedXor.bytes, selectedXorKeyLen);
  }, [parsedXor.bytes, selectedXorKeyLen]);

  const manualXorOut = useMemo(() => {
    if (parsedXor.bytes.length === 0 || !manualXorKey) return '';
    const keyBytes = new TextEncoder().encode(manualXorKey);
    return new TextDecoder('utf-8', { fatal: false }).decode(
      applyRepeatingXor(parsedXor.bytes, keyBytes),
    );
  }, [parsedXor.bytes, manualXorKey]);

  const cribHits = useMemo(() => {
    if (parsedXor.bytes.length === 0 || !cribText) return [];
    const hintNum = Number.parseInt(cribKeyLenHint, 10);
    return cribDragXor(
      parsedXor.bytes,
      cribText,
      Number.isFinite(hintNum) && hintNum > 0 ? hintNum : undefined,
    ).slice(0, 25);
  }, [parsedXor.bytes, cribText, cribKeyLenHint]);

  // Caesar & Vigenere computations
  const caesarResults = useMemo(() => bruteCaesar(alphaInput), [alphaInput]);
  const vigManualOut = useMemo(() => {
    if (!alphaInput || !vigKey.trim()) return '';
    return vigMode === 'decrypt'
      ? vigenereDecrypt(alphaInput, vigKey)
      : vigenereEncrypt(alphaInput, vigKey);
  }, [alphaInput, vigKey, vigMode]);

  const vigIocEstimates = useMemo(
    () => estimateVigenereKeyLengths(alphaInput, 16).slice(0, 8),
    [alphaInput],
  );

  const vigAttackSolutions = useMemo(() => {
    if (!alphaInput.trim()) return [];
    const len = Number.parseInt(vigAutoKeyLen, 10);
    return attackVigenere(
      alphaInput,
      Number.isFinite(len) && len >= 1 ? len : undefined,
    );
  }, [alphaInput, vigAutoKeyLen]);

  // Atbash / Rail / Affine computations
  const atbashOut = useMemo(() => (classicInput ? atbashTransform(classicInput) : ''), [classicInput]);
  const railCandidates = useMemo(
    () => bruteRailFence(classicInput, Math.max(2, railMin), Math.min(20, Math.max(railMin, railMax))),
    [classicInput, railMin, railMax],
  );
  const affineCandidates = useMemo(() => bruteAffine(classicInput).slice(0, 15), [classicInput]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface p-2">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Onion and classical modes">
          {(
            [
              { id: 'onion', label: 'Auto-Unwrap Onion' },
              { id: 'xor', label: 'XOR Brute-Force & Crib' },
              { id: 'caesar-vig', label: 'Caesar & Vigenere' },
              { id: 'other-ciphers', label: 'Atbash / Rail / Affine' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={mode === item.id}
              onClick={() => setMode(item.id)}
              className={`tactical-transition rounded border px-3 py-1.5 text-xs font-medium ${
                mode === item.id
                  ? 'border-accent/60 bg-subtle text-accent'
                  : 'border-transparent text-muted hover:border-border hover:bg-canvas/60 hover:text-ink'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {mode === 'onion' && (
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
                    Recursively decodes Base64, Base64URL, Base32, Base85/ASCII85, Hex (\xNN, 0xNN), Unicode (\uXXXX), HTML entities, URL (%NN), Decimal, Binary, Octal, Zlib, and Gzip entirely in-browser.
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
              <div className="flex flex-wrap items-center gap-4">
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

                <label htmlFor={`${uid}-cipher-sweep`} className="inline-flex items-center gap-1.5 text-xs text-ink">
                  <input
                    id={`${uid}-cipher-sweep`}
                    type="checkbox"
                    checked={runCipherSweep}
                    onChange={(e) => setRunCipherSweep(e.target.checked)}
                    className="accent-accent"
                  />
                  Final Cipher Sweep (ROT / Byte Shift / XOR / Atbash / Reverse)
                </label>

                {runCipherSweep && (
                  <div className="flex items-center gap-1.5">
                    <label htmlFor={`${uid}-sweep-crib`} className="text-xs text-muted">
                      Crib:
                    </label>
                    <input
                      id={`${uid}-sweep-crib`}
                      type="text"
                      value={sweepCrib}
                      onChange={(e) => setSweepCrib(e.target.value)}
                      placeholder="flag{ or CTF{"
                      className="w-28 rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink focus:border-accent/60 focus:outline-none"
                    />
                  </div>
                )}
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

                  <OutputActionBar
                    value={onionResult.finalIsText ? onionResult.finalText : onionResult.finalHexPreview}
                    copyLabel={onionResult.finalIsText ? 'Copy Text' : 'Copy Hex'}
                    label="Onion unwrapped output"
                    showAutoMagic={false}
                    onUseAsInput={() =>
                      useAsOnionInput(
                        onionResult.finalIsText ? onionResult.finalText : onionResult.finalHexPreview,
                      )
                    }
                    onSendToTriage={() =>
                      void sendPayloadToTriage(
                        onionResult.finalBase64,
                        onionResult.finalMagic
                          ? `unwrapped.${onionResult.finalMagic.extension}`
                          : 'unwrapped.txt',
                      )
                    }
                    cyberChefValue={
                      onionResult.finalIsText ? onionResult.finalText : onionResult.finalBase64
                    }
                    onSendTo={onSendTo}
                    extra={
                      <>
                        {onionResult.finalIsText && (
                          <CopyButton value={onionResult.finalHexPreview} label="Copy Hex" />
                        )}
                        <button
                          type="button"
                          disabled={triagingPayload}
                          onClick={() =>
                            downloadBase64Bytes(
                              onionResult.finalBase64,
                              onionResult.finalMagic
                                ? `unwrapped.${onionResult.finalMagic.extension}`
                                : 'unwrapped.bin',
                            )
                          }
                          className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-ink hover:border-accent/50"
                        >
                          <Download className="h-3 w-3" aria-hidden="true" />
                          Save
                        </button>
                      </>
                    }
                  />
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

                            <OutputActionBar
                              compact
                              value={step.isText ? step.textPreview : step.hexPreview}
                              label={`Onion step #${step.depth}`}
                              showAutoMagic={false}
                              onUseAsInput={() =>
                                useAsOnionInput(step.isText ? step.textPreview : step.hexPreview)
                              }
                              onSendToTriage={() =>
                                void sendPayloadToTriage(
                                  step.base64Payload,
                                  step.magic
                                    ? `layer-${step.depth}.${step.magic.extension}`
                                    : `layer-${step.depth}.bin`,
                                )
                              }
                              cyberChefValue={step.isText ? step.textPreview : step.base64Payload}
                              onSendTo={onSendTo}
                            />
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

              {manualShiftPreview && (
                <div className="rounded-lg border border-border bg-surface p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-ink">
                        Manual Byte Additive Shift ({manualShiftOffset > 0 ? `+${manualShiftOffset}` : manualShiftOffset})
                      </h3>
                      <p className="text-[11px] text-muted">
                        Shifts every byte of the final layer mod 256 ({Math.round(manualShiftPreview.printableRatio * 100)}% printable).
                      </p>
                    </div>
                    <OutputActionBar
                      compact
                      value={manualShiftPreview.text}
                      label="Manual byte shift"
                      showAutoMagic={false}
                      onUseAsInput={() => useAsOnionInput(manualShiftPreview.text)}
                      onOpenTriageJob={onOpenTriageJob}
                      triageFilename="shifted-output.txt"
                      onSendTo={onSendTo}
                      extra={
                        <button
                          type="button"
                          onClick={() => setManualShiftOffset(0)}
                          className="rounded border border-border bg-canvas px-2 py-0.5 text-[10px] text-muted hover:text-ink"
                        >
                          Reset (0)
                        </button>
                      }
                    />
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-[11px] text-muted">-128</span>
                    <input
                      aria-label="Manual byte shift offset"
                      type="range"
                      min={-128}
                      max={127}
                      value={manualShiftOffset}
                      onChange={(e) => setManualShiftOffset(Number.parseInt(e.target.value, 10) || 0)}
                      className="flex-1 accent-accent"
                    />
                    <span className="font-mono text-[11px] text-muted">+127</span>
                  </div>
                  <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-canvas p-2.5 font-mono text-xs text-accent">
                    {manualShiftPreview.text || '(empty)'}
                  </pre>
                </div>
              )}

              {onionResult.cipherSweep && onionResult.cipherSweep.length > 0 && (
                <div className="rounded-lg border border-border bg-surface p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-ink">
                      Final Cipher Sweep (Top {onionResult.cipherSweep.length} Ranked Candidates)
                    </h3>
                    <span className="font-mono text-[11px] text-muted">
                      ROT1-25, ROT47, Byte Shift -128..+127, 1-Byte XOR, Atbash, Reversed
                    </span>
                  </div>
                  <div className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
                    {onionResult.cipherSweep.map((cand) => (
                      <div
                        key={cand.id}
                        className={`flex flex-wrap items-center justify-between gap-2 rounded border px-3 py-1.5 font-mono text-xs ${
                          cand.cribHit
                            ? 'border-accent/60 bg-accent/10'
                            : 'border-border bg-canvas'
                        }`}
                      >
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="rounded bg-subtle px-1.5 py-0.5 text-[10px] text-accent">
                            {cand.method}
                          </span>
                          <span className="w-24 text-[11px] text-ink">{cand.param}</span>
                          <span className="w-16 text-[10px] text-muted">
                            {Math.round(cand.printableRatio * 100)}% asc
                          </span>
                          {cand.cribHit && (
                            <span className="rounded bg-accent/20 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                              CRIB
                            </span>
                          )}
                        </div>
                        <code className="min-w-0 flex-1 truncate text-ink">{cand.plaintext}</code>
                        <OutputActionBar
                          compact
                          value={cand.plaintext}
                          label={`${cand.method} candidate`}
                          showAutoMagic={false}
                          onUseAsInput={() => useAsOnionInput(cand.plaintext)}
                          onOpenTriageJob={onOpenTriageJob}
                          triageFilename="cipher-candidate.txt"
                          onSendTo={onSendTo}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {mode === 'xor' && (
        <div className="rounded-lg border border-border bg-surface p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-accent" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-ink">
                Single-Byte, Repeating-Key &amp; Crib-Drag XOR Lab
              </h2>
            </div>

            <div className="flex items-center gap-2">
              <label htmlFor={`${uid}-xor-format`} className="text-xs text-muted">
                Input Format:
              </label>
              <select
                id={`${uid}-xor-format`}
                value={xorFormat}
                onChange={(e) => setXorFormat(e.target.value as CipherInputFormat)}
                className="rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
              >
                <option value="auto">Auto (Hex / Base64 / Dec / Escaped / UTF-8)</option>
                <option value="hex">Hex</option>
                <option value="decimal">Decimal (0..255)</option>
                <option value="octal">Octal</option>
                <option value="binary">Binary (8-bit)</option>
                <option value="escaped">Escaped (\xNN / 0xNN / %NN / \uXXXX)</option>
                <option value="base64">Base64</option>
                <option value="utf8">Raw UTF-8</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor={`${uid}-xor-input`} className="mb-1 block text-[11px] font-medium text-muted">
              XOR Ciphertext ({parsedXor.bytes.length} byte{parsedXor.bytes.length === 1 ? '' : 's'} parsed)
            </label>
            <textarea
              id={`${uid}-xor-input`}
              rows={4}
              value={xorRawInput}
              onChange={(e) => setXorRawInput(e.target.value)}
              placeholder="Paste hex (1c0b0d...), Base64, or raw XOR ciphertext..."
              className="w-full rounded border border-border bg-canvas p-2.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
            />
            {parsedXor.error && (
              <p role="alert" className="mt-1 text-xs text-red-300">
                {parsedXor.error}
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5 border-b border-border pb-3">
            {[
              { id: 'single' as const, label: 'Single-Byte XOR (256 keys)' },
              { id: 'repeating' as const, label: 'Repeating-Key Hamming & Break' },
              { id: 'crib' as const, label: 'Crib-Drag (flag{ / custom)' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setXorMode(tab.id)}
                className={`tactical-transition rounded border px-3 py-1 text-xs font-medium ${
                  xorMode === tab.id
                    ? 'border-accent/60 bg-accent/15 text-accent'
                    : 'border-border bg-canvas text-muted hover:text-ink'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {xorMode === 'single' && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted">
                  Ranked by English character &amp; flag pattern heuristics
                </span>
                <button
                  type="button"
                  onClick={() => setShowAll256((v) => !v)}
                  className="rounded border border-border bg-canvas px-2.5 py-1 text-[11px] text-ink hover:border-accent/50"
                >
                  {showAll256 ? 'Show Top 20' : `Show All ${singleByteCandidates.length}`}
                </button>
              </div>
              {singleByteCandidates.length > 0 && (
                <div className="max-h-96 space-y-1.5 overflow-y-auto pr-1">
                  {(showAll256 ? singleByteCandidates : singleByteCandidates.slice(0, 20)).map(
                    (cand) => (
                      <div
                        key={cand.key}
                        className="flex items-center justify-between gap-3 rounded border border-border bg-canvas px-3 py-1.5 font-mono text-xs"
                      >
                        <span className="w-28 shrink-0 text-accent">
                          {cand.keyHex} ({cand.key} '{cand.keyChar}')
                        </span>
                        <span className="w-16 shrink-0 text-right text-[11px] text-muted">
                          {cand.score.toFixed(1)}
                        </span>
                        <code className="min-w-0 flex-1 truncate text-ink">{cand.plaintext}</code>
                        <OutputActionBar
                          compact
                          value={cand.plaintext}
                          label={`XOR ${cand.keyHex}`}
                          onUseAsInput={() => useAsClassicalInput(cand.plaintext)}
                          onSendToAutoMagic={() => {
                            setOnionInput(cand.plaintext);
                            setMode('onion');
                          }}
                          onOpenTriageJob={onOpenTriageJob}
                          triageFilename="xor-plaintext.txt"
                          onSendTo={onSendTo}
                        />
                      </div>
                    ),
                  )}
                </div>
              )}
            </div>
          )}

          {xorMode === 'repeating' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                <div className="space-y-2 rounded border border-border bg-canvas p-3">
                  <div className="text-xs font-semibold text-ink">
                    Hamming Distance Key-Length Estimates
                  </div>
                  {keyLengthEstimates.length === 0 ? (
                    <p className="text-xs text-muted">
                      Provide at least 8 bytes of ciphertext to estimate repeating key lengths.
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {keyLengthEstimates.slice(0, 12).map((est) => (
                        <button
                          key={est.keyLength}
                          type="button"
                          onClick={() => setSelectedXorKeyLen(est.keyLength)}
                          className={`rounded border px-2 py-1 font-mono text-[11px] ${
                            selectedXorKeyLen === est.keyLength
                              ? 'border-accent/60 bg-accent/15 text-accent'
                              : 'border-border bg-surface text-ink hover:border-accent/40'
                          }`}
                        >
                          len={est.keyLength} ({est.normalizedDistance.toFixed(3)})
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center gap-2 pt-2">
                    <label htmlFor={`${uid}-xor-klen`} className="text-xs text-muted">
                      Key Length:
                    </label>
                    <input
                      id={`${uid}-xor-klen`}
                      type="number"
                      min={1}
                      max={64}
                      value={selectedXorKeyLen}
                      onChange={(e) =>
                        setSelectedXorKeyLen(
                          Math.max(1, Math.min(64, Number.parseInt(e.target.value, 10) || 1)),
                        )
                      }
                      className="w-20 rounded border border-border bg-surface px-2 py-1 font-mono text-xs text-ink"
                    />
                  </div>
                </div>

                <div className="space-y-2 rounded border border-border bg-canvas p-3">
                  <label htmlFor={`${uid}-xor-manual-key`} className="block text-xs font-semibold text-ink">
                    Known Key Decrypt (ASCII Repeating Key)
                  </label>
                  <input
                    id={`${uid}-xor-manual-key`}
                    type="text"
                    value={manualXorKey}
                    onChange={(e) => setManualXorKey(e.target.value)}
                    placeholder="Enter known key string (e.g. ICE)..."
                    className="w-full rounded border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-ink"
                  />
                  {manualXorOut && (
                    <div className="space-y-1">
                      <div className="flex justify-end">
                        <CopyButton value={manualXorOut} label="Copy" />
                      </div>
                      <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-surface p-2 font-mono text-xs text-accent">
                        {manualXorOut}
                      </pre>
                    </div>
                  )}
                </div>
              </div>

              {repeatingXorBreak && (
                <div className="space-y-2 rounded border border-border bg-canvas p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 font-mono">
                      <span className="font-semibold text-ink">
                        Auto-Recovered Key (len {repeatingXorBreak.keyLength}):
                      </span>
                      <span className="rounded bg-accent/15 px-2 py-0.5 text-accent">
                        {repeatingXorBreak.keyAscii}
                      </span>
                      <span className="text-muted">hex: {repeatingXorBreak.keyHex}</span>
                    </div>
                    <OutputActionBar
                      compact
                      value={repeatingXorBreak.plaintext}
                      label="Repeating XOR plaintext"
                      copyLabel="Plaintext"
                      onUseAsInput={() => useAsClassicalInput(repeatingXorBreak.plaintext)}
                      onSendToAutoMagic={() => {
                        setOnionInput(repeatingXorBreak.plaintext);
                        setMode('onion');
                      }}
                      onOpenTriageJob={onOpenTriageJob}
                      triageFilename="repeating-xor.txt"
                      onSendTo={onSendTo}
                      extra={<CopyButton value={repeatingXorBreak.keyAscii} label="Key" />}
                    />
                  </div>
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-surface p-2.5 font-mono text-xs text-ink">
                    {repeatingXorBreak.plaintext}
                  </pre>
                </div>
              )}
            </div>
          )}

          {xorMode === 'crib' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-[200px] flex-1">
                  <label htmlFor={`${uid}-crib`} className="mb-1 block text-xs text-muted">
                    Known Plaintext Crib
                  </label>
                  <input
                    id={`${uid}-crib`}
                    type="text"
                    value={cribText}
                    onChange={(e) => setCribText(e.target.value)}
                    placeholder="flag{ or CTF{ or custom crib..."
                    className="w-full rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink"
                  />
                </div>
                <div className="flex items-center gap-1">
                  {['flag{', 'CTF{', 'http://', '{"'].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setCribText(preset)}
                      className="rounded border border-border bg-canvas px-2 py-1.5 font-mono text-[11px] text-muted hover:text-accent"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <div>
                  <label htmlFor={`${uid}-crib-klen`} className="mb-1 block text-xs text-muted">
                    Key Length Hint (optional)
                  </label>
                  <input
                    id={`${uid}-crib-klen`}
                    type="number"
                    min={1}
                    max={64}
                    value={cribKeyLenHint}
                    onChange={(e) => setCribKeyLenHint(e.target.value)}
                    placeholder="auto"
                    className="w-24 rounded border border-border bg-canvas px-2 py-1.5 font-mono text-xs text-ink"
                  />
                </div>
              </div>

              {cribHits.length > 0 && (
                <div className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
                  {cribHits.map((hit) => (
                    <div
                      key={hit.offset}
                      className="space-y-1 rounded border border-border bg-canvas px-3 py-2 font-mono text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-muted">offset {hit.offset}:</span>
                          <span className="text-accent">key=&quot;{hit.keyFragmentAscii}&quot;</span>
                          <span className="text-[11px] text-muted">({hit.keyFragmentHex})</span>
                          {hit.inferredFullKeyAscii && (
                            <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[11px] text-accent">
                              full key: {hit.inferredFullKeyAscii}
                            </span>
                          )}
                        </div>
                        <OutputActionBar
                          compact
                          value={hit.fullDecryption ?? hit.keyFragmentAscii}
                          label="XOR crib hit"
                          onSendToAutoMagic={() => {
                            setOnionInput(hit.fullDecryption ?? hit.keyFragmentAscii);
                            setMode('onion');
                          }}
                          onSendTo={onSendTo}
                        />
                      </div>
                      {hit.fullDecryption && (
                        <div className="truncate text-[11px] text-ink">{hit.fullDecryption}</div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {mode === 'caesar-vig' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
            <label htmlFor={`${uid}-alpha-input`} className="block text-xs font-semibold text-ink">
              Ciphertext Input (Caesar &amp; Vigenere)
            </label>
            <textarea
              id={`${uid}-alpha-input`}
              rows={4}
              value={alphaInput}
              onChange={(e) => setAlphaInput(e.target.value)}
              placeholder="Paste Caesar or Vigenere ciphertext..."
              className="w-full rounded border border-border bg-canvas p-2.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-border pb-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-ink">
                  Caesar / ROT1-25 Frequency Sweep
                </h3>
                <button
                  type="button"
                  onClick={() => setShowAllRot((v) => !v)}
                  className="rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-ink"
                >
                  {showAllRot ? 'Top 8' : 'Show All 25'}
                </button>
              </div>
              {caesarResults.length > 0 && (
                <div className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
                  {(showAllRot ? caesarResults : caesarResults.slice(0, 8)).map((item) => (
                    <div
                      key={item.shift}
                      className="flex items-center justify-between gap-2 rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs"
                    >
                      <span className="w-16 shrink-0 text-accent">ROT{item.shift}</span>
                      <code className="min-w-0 flex-1 truncate text-ink">{item.plaintext}</code>
                      <OutputActionBar
                        compact
                        value={item.plaintext}
                        label={`ROT${item.shift}`}
                        onUseAsInput={() => useAsClassicalInput(item.plaintext)}
                        onSendToAutoMagic={() => {
                          setOnionInput(item.plaintext);
                          setMode('onion');
                        }}
                        onSendTo={onSendTo}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
              <div className="border-b border-border pb-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-ink">
                  Vigenere Known-Key &amp; IoC Frequency Attack
                </h3>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor={`${uid}-vig-key`} className="sr-only">
                  Vigenere Key
                </label>
                <input
                  id={`${uid}-vig-key`}
                  type="text"
                  value={vigKey}
                  onChange={(e) => setVigKey(e.target.value)}
                  placeholder="Known Vigenere key..."
                  className="min-w-[160px] flex-1 rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink"
                />
                <button
                  type="button"
                  onClick={() => setVigMode('decrypt')}
                  className={`rounded border px-2.5 py-1 text-xs ${
                    vigMode === 'decrypt'
                      ? 'border-accent/60 bg-accent/15 text-accent'
                      : 'border-border bg-canvas text-muted'
                  }`}
                >
                  Decrypt
                </button>
                <button
                  type="button"
                  onClick={() => setVigMode('encrypt')}
                  className={`rounded border px-2.5 py-1 text-xs ${
                    vigMode === 'encrypt'
                      ? 'border-accent/60 bg-accent/15 text-accent'
                      : 'border-border bg-canvas text-muted'
                  }`}
                >
                  Encrypt
                </button>
              </div>

              {vigManualOut && (
                <div className="space-y-1 rounded border border-border bg-canvas p-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                    <span>Manual Key Output</span>
                    <OutputActionBar
                      compact
                      value={vigManualOut}
                      label="Vigenere output"
                      onUseAsInput={() => useAsClassicalInput(vigManualOut)}
                      onSendToAutoMagic={() => {
                        setOnionInput(vigManualOut);
                        setMode('onion');
                      }}
                      onSendTo={onSendTo}
                    />
                  </div>
                  <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-accent">
                    {vigManualOut}
                  </pre>
                </div>
              )}

              {vigIocEstimates.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-muted">
                    <span>IoC Key-Length Estimates (click to pin)</span>
                    {vigAutoKeyLen && (
                      <button
                        type="button"
                        onClick={() => setVigAutoKeyLen('')}
                        className="text-amber-300 hover:underline"
                      >
                        Reset Auto
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {vigIocEstimates.map((est) => (
                      <button
                        key={est.keyLength}
                        type="button"
                        onClick={() => setVigAutoKeyLen(String(est.keyLength))}
                        className={`rounded border px-2 py-0.5 font-mono text-[11px] ${
                          vigAutoKeyLen === String(est.keyLength)
                            ? 'border-accent/60 bg-accent/15 text-accent'
                            : 'border-border bg-canvas text-ink'
                        }`}
                      >
                        L={est.keyLength} (IoC {est.ioc.toFixed(4)})
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {vigAttackSolutions.length > 0 && (
                <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
                  {vigAttackSolutions.map((sol) => (
                    <div
                      key={`${sol.keyLength}-${sol.key}`}
                      className="space-y-1 rounded border border-border bg-canvas p-2 font-mono text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-accent">
                          key=&quot;{sol.key}&quot; (len {sol.keyLength}, IoC {sol.ioc.toFixed(3)})
                        </span>
                        <OutputActionBar
                          compact
                          value={sol.plaintext}
                          label={`Vigenere key ${sol.key}`}
                          onUseAsInput={() => useAsClassicalInput(sol.plaintext)}
                          onSendToAutoMagic={() => {
                            setOnionInput(sol.plaintext);
                            setMode('onion');
                          }}
                          onSendTo={onSendTo}
                        />
                      </div>
                      <div className="truncate text-[11px] text-ink">{sol.plaintext}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {mode === 'other-ciphers' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
            <label htmlFor={`${uid}-classic-input`} className="block text-xs font-semibold text-ink">
              Ciphertext Input (Atbash, Rail Fence &amp; Affine)
            </label>
            <textarea
              id={`${uid}-classic-input`}
              rows={4}
              value={classicInput}
              onChange={(e) => setClassicInput(e.target.value)}
              placeholder="Paste Atbash, Rail Fence, or Affine ciphertext..."
              className="w-full rounded border border-border bg-canvas p-2.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
            />
          </div>

          {atbashOut && (
            <div className="rounded-lg border border-border bg-surface p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-ink">
                  Atbash Transform (A&lt;-&gt;Z)
                </h3>
                <OutputActionBar
                  compact
                  value={atbashOut}
                  label="Atbash output"
                  onUseAsInput={() => useAsClassicalInput(atbashOut)}
                  onSendToAutoMagic={() => {
                    setOnionInput(atbashOut);
                    setMode('onion');
                  }}
                  onSendTo={onSendTo}
                />
              </div>
              <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-canvas p-2.5 font-mono text-xs text-accent">
                {atbashOut}
              </pre>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-ink">
                  Rail Fence Sweep
                </h3>
                <div className="flex items-center gap-2 text-xs text-muted">
                  <label htmlFor={`${uid}-rail-min`}>Rails</label>
                  <input
                    id={`${uid}-rail-min`}
                    type="number"
                    min={2}
                    max={15}
                    value={railMin}
                    onChange={(e) => setRailMin(Math.max(2, Number.parseInt(e.target.value, 10) || 2))}
                    className="w-14 rounded border border-border bg-canvas px-1.5 py-0.5 font-mono text-xs text-ink"
                  />
                  <span>to</span>
                  <label htmlFor={`${uid}-rail-max`} className="sr-only">
                    Max Rails
                  </label>
                  <input
                    id={`${uid}-rail-max`}
                    type="number"
                    min={2}
                    max={20}
                    value={railMax}
                    onChange={(e) => setRailMax(Math.min(20, Number.parseInt(e.target.value, 10) || 10))}
                    className="w-14 rounded border border-border bg-canvas px-1.5 py-0.5 font-mono text-xs text-ink"
                  />
                </div>
              </div>
              {railCandidates.length > 0 && (
                <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                  {railCandidates.map((cand) => (
                    <div
                      key={cand.rails}
                      className="flex items-center justify-between gap-2 rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs"
                    >
                      <span className="w-16 shrink-0 text-accent">{cand.rails} rails</span>
                      <code className="min-w-0 flex-1 truncate text-ink">{cand.plaintext}</code>
                      <OutputActionBar
                        compact
                        value={cand.plaintext}
                        label={`Rail Fence ${cand.rails}`}
                        onUseAsInput={() => useAsClassicalInput(cand.plaintext)}
                        onSendToAutoMagic={() => {
                          setOnionInput(cand.plaintext);
                          setMode('onion');
                        }}
                        onSendTo={onSendTo}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
              <div className="border-b border-border pb-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-ink">
                  Affine Cipher Sweep (Top 15 of 312 Key Pairs)
                </h3>
              </div>
              {affineCandidates.length > 0 && (
                <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                  {affineCandidates.map((cand) => (
                    <div
                      key={`${cand.a}-${cand.b}`}
                      className="flex items-center justify-between gap-2 rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs"
                    >
                      <span className="w-24 shrink-0 text-accent">
                        a={cand.a}, b={cand.b}
                      </span>
                      <code className="min-w-0 flex-1 truncate text-ink">{cand.plaintext}</code>
                      <OutputActionBar
                        compact
                        value={cand.plaintext}
                        label={`Affine a=${cand.a}, b=${cand.b}`}
                        onUseAsInput={() => useAsClassicalInput(cand.plaintext)}
                        onSendToAutoMagic={() => {
                          setOnionInput(cand.plaintext);
                          setMode('onion');
                        }}
                        onSendTo={onSendTo}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
