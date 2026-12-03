import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Code2,
  Cpu,
  Loader2,
  PackageOpen,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';
import { OutputActionBar } from '../OutputActionBar';
import { SubTabEmptyState } from '../SubTabEmptyState';
import { fetchLocalApi, inspectBinaryFile, unpackUpxBinary } from '../../lib/apiClient';
import { deobfuscateScript, type ScriptLanguage } from '../../lib/scriptDeobfuscator';
import type {
  BinaryInspectResponse,
  SendToFileRef,
  SendToPayload,
  SendToSubTab,
  TriageJob,
  TriageJobSummary,
  WorkbenchTabId,
} from '../../types/api';

interface BinaryScriptLabProps {
  activeJob: TriageJob | null;
  jobs: TriageJobSummary[];
  incomingPayload?: SendToPayload | null;
  incomingFileRef?: SendToFileRef;
  onOpenTriageJob: (job: TriageJob) => void;
  onJumpToTriage?: () => void;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

export function BinaryScriptLab({
  activeJob,
  jobs,
  incomingPayload,
  incomingFileRef,
  onOpenTriageJob,
  onJumpToTriage,
  onSendTo,
}: BinaryScriptLabProps) {
  const [mode, setMode] = useState<'binary' | 'script'>('binary');
  const [selectedJobId, setSelectedJobId] = useState('');
  const [relativePathOverride, setRelativePathOverride] = useState<string | undefined>(undefined);
  const [targetName, setTargetName] = useState('');
  const [loading, setLoading] = useState(false);
  const [unpacking, setUnpacking] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [binData, setBinData] = useState<BinaryInspectResponse | null>(null);

  // Script deobfuscator state
  const [scriptLang, setScriptLang] = useState<ScriptLanguage>('auto');
  const [scriptInput, setScriptInput] = useState('');

  const effectiveJobId = selectedJobId || activeJob?.jobId || '';

  const runInspect = useCallback(async (jobId: string, relPath?: string) => {
    if (!jobId) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await inspectBinaryFile(jobId, relPath);
      setBinData(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Binary inspection failed');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (incomingFileRef) {
      setSelectedJobId(incomingFileRef.jobId);
      setRelativePathOverride(incomingFileRef.relativePath);
      setTargetName(incomingFileRef.name);
      if (/\.(js|ps1|psm1|vbs|txt)$/i.test(incomingFileRef.name)) {
        setMode('script');
        void fetchLocalApi(incomingFileRef.downloadUrl)
          .then((r) => r.text())
          .then((t) => setScriptInput(t.slice(0, 128_000)))
          .catch(() => undefined);
      } else {
        setMode('binary');
        void runInspect(incomingFileRef.jobId, incomingFileRef.relativePath);
      }
      return;
    }
    if (incomingPayload?.targetTab === 'forensics' && incomingPayload.subTab === 'binary' && incomingPayload.payload && !incomingFileRef) {
      setMode('script');
      setScriptInput(incomingPayload.payload);
      return;
    }
    if (activeJob && activeJob.identity.domainTags.includes('binary')) {
      setSelectedJobId(activeJob.jobId);
      setRelativePathOverride(undefined);
      setTargetName(activeJob.identity.sanitizedName);
      setMode('binary');
      void runInspect(activeJob.jobId, activeJob.inputRelativePath);
    } else if (activeJob && !selectedJobId) {
      setSelectedJobId(activeJob.jobId);
      setRelativePathOverride(undefined);
      setTargetName(activeJob.identity.sanitizedName);
    }
  }, [incomingFileRef, incomingPayload, activeJob, selectedJobId, runInspect]);

  async function handleUnpackUpx() {
    if (!effectiveJobId) return;
    setUnpacking(true);
    setErrorMsg(null);
    try {
      const res = await unpackUpxBinary(effectiveJobId, relativePathOverride);
      if (!res.installed) {
        setErrorMsg(res.error || 'upx is not installed on this host.');
        return;
      }
      if (res.job) onOpenTriageJob(res.job);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'UPX unpack failed');
    } finally {
      setUnpacking(false);
    }
  }

  const deobfuscated = deobfuscateScript(scriptInput, scriptLang);

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-accent" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-ink">
                Binary &amp; Script Triage (Reversing-Lite)
              </h2>
              <p className="text-xs text-muted">
                Static ELF/PE headers, sections, symbols, UPX unpacker, safe <code className="font-mono text-ink">.pyc</code> bytecode disassembly, and client-side PowerShell/JS deobfuscation.
              </p>
            </div>
          </div>

          <div className="flex rounded border border-border bg-canvas p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setMode('binary')}
              className={`rounded px-2.5 py-1 font-medium ${
                mode === 'binary' ? 'bg-accent/15 text-accent' : 'text-muted'
              }`}
            >
              ELF / PE / .pyc
            </button>
            <button
              type="button"
              onClick={() => setMode('script')}
              className={`rounded px-2.5 py-1 font-medium ${
                mode === 'script' ? 'bg-accent/15 text-accent' : 'text-muted'
              }`}
            >
              JS / PowerShell Helper
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {mode === 'binary' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {jobs.length > 0 && (
                  <select
                    aria-label="Target job for binary inspection"
                    value={effectiveJobId}
                    onChange={(e) => {
                      const chosen = jobs.find((j) => j.jobId === e.target.value);
                      setSelectedJobId(e.target.value);
                      setRelativePathOverride(undefined);
                      setTargetName(chosen?.filename ?? '');
                      setBinData(null);
                    }}
                    className="max-w-[260px] rounded border border-border bg-canvas px-2.5 py-1 font-mono text-xs text-ink"
                  >
                    {jobs.map((j) => (
                      <option key={j.jobId} value={j.jobId}>
                        {j.filename} ({j.jobId.slice(0, 8)})
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  disabled={!effectiveJobId || loading}
                  onClick={() => void runInspect(effectiveJobId, relativePathOverride)}
                  className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                >
                  {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  Inspect Binary
                </button>
              </div>

              {binData?.upxDetected && (
                <button
                  type="button"
                  disabled={unpacking || !binData.tools.upx}
                  onClick={() => void handleUnpackUpx()}
                  className="inline-flex items-center gap-1.5 rounded border border-amber-500/60 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                >
                  {unpacking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PackageOpen className="h-3.5 w-3.5" />}
                  {binData.tools.upx ? 'Unpack UPX to New Job' : 'UPX Detected (upx not installed)'}
                </button>
              )}
            </div>

            {!effectiveJobId && (
              <SubTabEmptyState
                title="No Binary or Bytecode Selected"
                description="Upload an ELF, PE/EXE, or .pyc file in Triage, or load an active job."
                activeJob={activeJob}
                onLoadActiveJob={
                  activeJob
                    ? () => {
                        setSelectedJobId(activeJob.jobId);
                        setRelativePathOverride(undefined);
                        setTargetName(activeJob.identity.sanitizedName);
                        void runInspect(activeJob.jobId, activeJob.inputRelativePath);
                      }
                    : undefined
                }
                onJumpToTriage={onJumpToTriage}
              />
            )}

            {binData && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-canvas px-3 py-2 font-mono text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-ink">{targetName || binData.relativePath}</span>
                    <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] uppercase text-accent">
                      {binData.kind}
                    </span>
                    {binData.upxDetected && (
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-200">
                        UPX signature
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    {Object.entries(binData.tools).map(([tool, installed]) => (
                      <span
                        key={tool}
                        className={`rounded border px-1.5 py-0.5 ${
                          installed
                            ? 'border-accent/40 bg-accent/10 text-accent'
                            : 'border-border bg-surface text-amber-300'
                        }`}
                      >
                        {tool}: {installed ? 'ok' : 'missing'}
                      </span>
                    ))}
                  </div>
                </div>

                {binData.kind === 'pyc' && binData.pyc && (
                  <div className="space-y-3">
                    {binData.pyc.error && (
                      <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                        {binData.pyc.error}
                      </div>
                    )}
                    {binData.pyc.header && (
                      <div className="rounded border border-border bg-canvas p-3 font-mono text-xs">
                        <div className="mb-1 text-muted">Bytecode Header (Static Parse Only)</div>
                        <div className="text-ink">
                          Version: <span className="text-accent">{binData.pyc.header.versionGuess}</span> | Host Python:{' '}
                          {binData.pyc.header.hostPython} | Mode: {binData.pyc.header.mode ?? 'unknown'}
                          {binData.pyc.header.mtime ? ` | Timestamp: ${binData.pyc.header.mtime}` : ''}
                        </div>
                      </div>
                    )}
                    {binData.pyc.constants && binData.pyc.constants.length > 0 && (
                      <div className="rounded border border-border bg-canvas p-3 space-y-1.5">
                        <div className="flex items-center justify-between text-xs font-semibold text-ink">
                          <span>Constants ({binData.pyc.constants.length})</span>
                          <CopyButton value={binData.pyc.constants.join('\n')} label="Copy" />
                        </div>
                        <pre className="max-h-40 overflow-auto font-mono text-[11px] text-accent">
                          {binData.pyc.constants.join('\n')}
                        </pre>
                      </div>
                    )}
                    {binData.pyc.disassembly && (
                      <div className="rounded border border-border bg-canvas p-3 space-y-1.5">
                        <div className="flex items-center justify-between text-xs font-semibold text-ink">
                          <span>dis.dis() Output</span>
                          <CopyButton value={binData.pyc.disassembly} label="Copy" />
                        </div>
                        <pre className="max-h-96 overflow-auto font-mono text-[11px] text-ink">
                          {binData.pyc.disassembly}
                        </pre>
                      </div>
                    )}
                  </div>
                )}

                {binData.kind !== 'pyc' && (
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <div className="rounded border border-border bg-canvas p-3 space-y-1.5">
                      <div className="flex items-center justify-between text-xs font-semibold text-ink">
                        <span>Headers</span>
                        {binData.headers && <CopyButton value={binData.headers} label="Copy" />}
                      </div>
                      <pre className="max-h-60 overflow-auto font-mono text-[11px] text-ink">
                        {binData.headers || '(no header output)'}
                      </pre>
                    </div>
                    <div className="rounded border border-border bg-canvas p-3 space-y-1.5">
                      <div className="flex items-center justify-between text-xs font-semibold text-ink">
                        <span>Sections</span>
                        {binData.sections && <CopyButton value={binData.sections} label="Copy" />}
                      </div>
                      <pre className="max-h-60 overflow-auto font-mono text-[11px] text-ink">
                        {binData.sections || '(no section output)'}
                      </pre>
                    </div>
                    <div className="rounded border border-border bg-canvas p-3 space-y-1.5">
                      <div className="flex items-center justify-between text-xs font-semibold text-ink">
                        <span>Symbols (readelf / nm)</span>
                        {binData.symbols && <CopyButton value={binData.symbols} label="Copy" />}
                      </div>
                      <pre className="max-h-64 overflow-auto font-mono text-[11px] text-ink">
                        {binData.symbols || '(no symbols)'}
                      </pre>
                    </div>
                    <div className="rounded border border-border bg-canvas p-3 space-y-1.5">
                      <div className="flex items-center justify-between text-xs font-semibold text-ink">
                        <span>Imports / Program Headers (objdump -p)</span>
                        {binData.imports && <CopyButton value={binData.imports} label="Copy" />}
                      </div>
                      <pre className="max-h-64 overflow-auto font-mono text-[11px] text-ink">
                        {binData.imports || '(no import/header output)'}
                      </pre>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {mode === 'script' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <Code2 className="h-4 w-4 text-accent" />
                <span className="text-muted">Mode:</span>
                <select
                  aria-label="Script language mode"
                  value={scriptLang}
                  onChange={(e) => setScriptLang(e.target.value as ScriptLanguage)}
                  className="rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
                >
                  <option value="auto">Auto (PowerShell / JS)</option>
                  <option value="powershell">PowerShell (-enc / [char] / backticks)</option>
                  <option value="javascript">JavaScript (\xNN / fromCharCode / atob)</option>
                </select>
              </div>
              {activeJob && (
                <button
                  type="button"
                  onClick={() => {
                    const encoded = activeJob.inputRelativePath
                      .split('/')
                      .map(encodeURIComponent)
                      .join('/');
                    void fetchLocalApi(`/api/triage/${encodeURIComponent(activeJob.jobId)}/files/${encoded}`)
                      .then((r) => r.text())
                      .then((t) => setScriptInput(t.slice(0, 128_000)))
                      .catch(() => undefined);
                  }}
                  className="rounded border border-border bg-canvas px-2.5 py-1 text-xs text-ink hover:border-accent/50"
                >
                  Load Active Job Text
                </button>
              )}
            </div>

            <textarea
              aria-label="Obfuscated script input"
              rows={5}
              value={scriptInput}
              onChange={(e) => setScriptInput(e.target.value)}
              placeholder="Paste obfuscated PowerShell (-enc JAB..., [char]102, backticks) or JavaScript (\x66\x6c..., String.fromCharCode(...), atob(...))..."
              className="w-full rounded border border-border bg-canvas p-2.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
            />

            {deobfuscated.output && (
              <div className="space-y-3 rounded border border-border bg-canvas p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Sparkles className="h-3.5 w-3.5 text-accent" />
                    <span className="font-semibold text-ink">
                      Detected: {deobfuscated.languageDetected}
                    </span>
                    {deobfuscated.transforms.map((t) => (
                      <span key={t} className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                        {t}
                      </span>
                    ))}
                  </div>
                  <OutputActionBar
                    compact
                    value={deobfuscated.output}
                    label="Deobfuscated script"
                    onUseAsInput={() => setScriptInput(deobfuscated.output)}
                    useAsInputLabel="Use Output as Input"
                    onOpenTriageJob={onOpenTriageJob}
                    triageFilename="deobfuscated-script.txt"
                    onSendTo={onSendTo}
                  />
                </div>

                {deobfuscated.extractedHits.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 border-t border-border/70 pt-2 font-mono text-[11px]">
                    {deobfuscated.extractedHits.map((hit) => (
                      <span key={hit} className="rounded bg-accent/15 px-2 py-0.5 text-accent">
                        {hit}
                      </span>
                    ))}
                  </div>
                )}

                <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-surface p-2.5 font-mono text-xs text-ink">
                  {deobfuscated.output}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
