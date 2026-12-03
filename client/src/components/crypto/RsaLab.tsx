import { useId, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Loader2,
  Play,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';
import { runRsaAttack, uploadBase64Triage } from '../../lib/apiClient';
import { utf8ToBase64 } from '../../lib/encoding';
import type {
  HealthResponse,
  RsaAttackMode,
  RsaAttackResponse,
  SendToFileRef,
  SendToSubTab,
  TriageJob,
  WorkbenchTabId,
} from '../../types/api';

interface RsaLabProps {
  health: HealthResponse | null;
  onOpenTriageJob: (job: TriageJob) => void;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

const RSA_PRESETS: {
  id: string;
  label: string;
  n: string;
  e: string;
  c: string;
  e2?: string;
  c2?: string;
}[] = [
  {
    id: 'low-e',
    label: 'e=3 Cube Root',
    n: '179769313486231590772930519078902473361797697894230657273430081157732675805500963132708477322407536021120113879871393357658789768814416622492847430639474124377767893424865485276302219601246094119453082952085005768838150682342462881473913110540827237163350510684586298239947245938479716304835356329624224137215',
    e: '3',
    // "flag{rsa}" ^ 3
    c: '2953447110440062666920737743832763113517488342450535432840861453',
  },
  {
    id: 'fermat',
    label: 'Fermat Close Primes',
    // p = 1000000007, q = 1000000009, m = 1718378615 ("flag" = 0x666c6167)
    n: '1000000016000000063',
    e: '65537',
    c: '53724964207312491',
  },
  {
    id: 'common-mod',
    label: 'Common Modulus',
    n: '3233',
    e: '17',
    c: '2790',
    e2: '23',
    c2: '1320',
  },
];

export function RsaLab({ health, onOpenTriageJob, onSendTo }: RsaLabProps) {
  const uid = useId();
  const [n, setN] = useState('');
  const [e, setE] = useState('65537');
  const [c, setC] = useState('');
  const [p, setP] = useState('');
  const [q, setQ] = useState('');
  const [dp, setDp] = useState('');
  const [e2, setE2] = useState('');
  const [c2, setC2] = useState('');
  const [attack, setAttack] = useState<RsaAttackMode>('auto');
  const [timeoutSec, setTimeoutSec] = useState(8);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<RsaAttackResponse | null>(null);

  const pythonTool = health?.tools.find((t) => t.name === 'python3');
  const pythonMissing = pythonTool ? !pythonTool.installed : false;

  async function handleRun(ev: React.FormEvent) {
    ev.preventDefault();
    setErrorMsg(null);
    setRunning(true);
    try {
      const res = await runRsaAttack({
        n: n.trim() || undefined,
        e: e.trim(),
        c: c.trim(),
        p: p.trim() || undefined,
        q: q.trim() || undefined,
        dp: dp.trim() || undefined,
        e2: e2.trim() || undefined,
        c2: c2.trim() || undefined,
        attack,
        timeoutMs: timeoutSec * 1000,
      });
      setResult(res);
      if (res.error && !res.solved) {
        setErrorMsg(res.error);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'RSA solver request failed');
    } finally {
      setRunning(false);
    }
  }

  async function handleSendPlaintextToTriage() {
    if (!result?.plaintext) return;
    try {
      const job = await uploadBase64Triage(
        'rsa-decrypted.txt',
        utf8ToBase64(result.plaintext.utf8Preview),
      );
      onOpenTriageJob(job);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to send plaintext to triage');
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-accent" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-ink">Offline RSA Quick-Attack Lab</h2>
              <p className="text-xs text-muted">
                Executes pure-Python RSA attacks via bounded <code className="font-mono text-ink">execFile</code> (direct p/q/dp, low e, Wiener, Fermat, trial division, Pollard rho, common modulus).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {RSA_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setN(preset.n);
                  setE(preset.e);
                  setC(preset.c);
                  setE2(preset.e2 ?? '');
                  setC2(preset.c2 ?? '');
                  setP('');
                  setQ('');
                  setDp('');
                  setAttack('auto');
                  setErrorMsg(null);
                }}
                className="rounded border border-border bg-canvas px-2 py-1 font-mono text-[11px] text-muted hover:border-accent/50 hover:text-accent"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {pythonMissing && (
          <div
            role="status"
            className="flex items-center gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
          >
            <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
            <span>
              <code className="font-mono">python3</code> is not installed on this host. Install Python 3 to run RSA attacks.
            </span>
          </div>
        )}

        <form onSubmit={(ev) => void handleRun(ev)} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div>
              <label htmlFor={`${uid}-n`} className="mb-1 block text-xs font-medium text-muted">
                Modulus n (decimal or 0x hex; optional if p and q supplied)
              </label>
              <textarea
                id={`${uid}-n`}
                rows={3}
                value={n}
                onChange={(ev) => setN(ev.target.value)}
                placeholder="Decimal or 0x hex modulus n..."
                className="w-full rounded border border-border bg-canvas p-2 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor={`${uid}-c`} className="mb-1 block text-xs font-medium text-muted">
                Ciphertext c (decimal or 0x hex)
              </label>
              <textarea
                id={`${uid}-c`}
                rows={3}
                value={c}
                onChange={(ev) => setC(ev.target.value)}
                placeholder="Decimal or 0x hex ciphertext c..."
                required
                className="w-full rounded border border-border bg-canvas p-2 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label htmlFor={`${uid}-e`} className="mb-1 block text-xs font-medium text-muted">
                Exponent e
              </label>
              <input
                id={`${uid}-e`}
                type="text"
                value={e}
                onChange={(ev) => setE(ev.target.value)}
                required
                className="w-full rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent/60 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor={`${uid}-p`} className="mb-1 block text-xs font-medium text-muted">
                Optional p
              </label>
              <input
                id={`${uid}-p`}
                type="text"
                value={p}
                onChange={(ev) => setP(ev.target.value)}
                placeholder="Optional prime p"
                className="w-full rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor={`${uid}-q`} className="mb-1 block text-xs font-medium text-muted">
                Optional q
              </label>
              <input
                id={`${uid}-q`}
                type="text"
                value={q}
                onChange={(ev) => setQ(ev.target.value)}
                placeholder="Optional prime q"
                className="w-full rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor={`${uid}-dp`} className="mb-1 block text-xs font-medium text-muted">
                Optional dp (CRT leak)
              </label>
              <input
                id={`${uid}-dp`}
                type="text"
                value={dp}
                onChange={(ev) => setDp(ev.target.value)}
                placeholder="Optional d mod (p-1)"
                className="w-full rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label htmlFor={`${uid}-e2`} className="mb-1 block text-xs font-medium text-muted">
                Common Modulus e2
              </label>
              <input
                id={`${uid}-e2`}
                type="text"
                value={e2}
                onChange={(ev) => setE2(ev.target.value)}
                placeholder="Second exponent e2"
                className="w-full rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor={`${uid}-c2`} className="mb-1 block text-xs font-medium text-muted">
                Common Modulus c2
              </label>
              <input
                id={`${uid}-c2`}
                type="text"
                value={c2}
                onChange={(ev) => setC2(ev.target.value)}
                placeholder="Second ciphertext c2"
                className="w-full rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor={`${uid}-attack`} className="mb-1 block text-xs font-medium text-muted">
                Attack Strategy
              </label>
              <select
                id={`${uid}-attack`}
                value={attack}
                onChange={(ev) => setAttack(ev.target.value as RsaAttackMode)}
                className="w-full rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink"
              >
                <option value="auto">Auto Suite (All Relevant)</option>
                <option value="direct">Direct (p, q, dp)</option>
                <option value="common_modulus">Common Modulus</option>
                <option value="low_e">Low Public Exponent (e-th root)</option>
                <option value="wiener">Wiener Continued Fraction</option>
                <option value="trial_division">Small-Prime Trial Division</option>
                <option value="fermat">Fermat Factorization</option>
                <option value="pollard_rho">Pollard Rho (Brent)</option>
              </select>
            </div>
            <div>
              <label htmlFor={`${uid}-timeout`} className="mb-1 block text-xs font-medium text-muted">
                Timeout Cap (seconds)
              </label>
              <input
                id={`${uid}-timeout`}
                type="number"
                min={2}
                max={14}
                value={timeoutSec}
                onChange={(ev) =>
                  setTimeoutSec(Math.min(14, Math.max(2, Number.parseInt(ev.target.value, 10) || 8)))
                }
                className="w-full rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink"
              />
            </div>
          </div>

          <div className="flex items-center justify-end pt-1">
            <button
              type="submit"
              disabled={running || pythonMissing}
              className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-4 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
            >
              {running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {running ? 'Running Attack Suite...' : 'Run RSA Attack'}
            </button>
          </div>
        </form>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}
      </div>

      {result && (
        <div className="space-y-4">
          {!result.installed ? (
            <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              {result.error || 'python3 is not installed on this host.'}
            </div>
          ) : result.solved && result.plaintext ? (
            <div className="rounded-lg border border-accent/50 bg-surface p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-accent" aria-hidden="true" />
                  <span className="text-xs font-semibold text-accent">
                    Recovered Plaintext via {result.attackUsed}
                  </span>
                  {result.modulusBits && (
                    <span className="rounded border border-border bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-muted">
                      {result.modulusBits}-bit modulus
                    </span>
                  )}
                  <span className="rounded border border-border bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-muted">
                    {result.durationMs}ms | {result.usedPycryptodome ? 'pycryptodome' : 'stdlib'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <CopyButton value={result.plaintext.utf8Preview} label="Copy UTF-8" />
                  <button
                    type="button"
                    onClick={() =>
                      onSendTo('crypto', result.plaintext?.utf8Preview ?? '', 'RSA plaintext', {
                        subTab: 'onion',
                      })
                    }
                    className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-1 text-[11px] text-ink hover:border-accent/50"
                  >
                    <Send className="h-3 w-3" aria-hidden="true" />
                    Onion Decoder
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSendPlaintextToTriage()}
                    className="inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2.5 py-1 text-[11px] font-semibold text-accent hover:bg-accent/25"
                  >
                    <Send className="h-3 w-3" aria-hidden="true" />
                    Send to Triage
                  </button>
                </div>
              </div>

              {result.detail && (
                <p className="font-mono text-xs text-muted">{result.detail}</p>
              )}

              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                <div className="rounded border border-border bg-canvas p-3 space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-muted">
                    <span>UTF-8 Preview</span>
                    <CopyButton value={result.plaintext.utf8Preview} label="Copy" />
                  </div>
                  <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-accent">
                    {result.plaintext.utf8Preview}
                  </pre>
                </div>
                <div className="rounded border border-border bg-canvas p-3 space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-muted">
                    <span>ASCII Printable Preview</span>
                    <CopyButton value={result.plaintext.asciiPreview} label="Copy" />
                  </div>
                  <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-ink">
                    {result.plaintext.asciiPreview}
                  </pre>
                </div>
              </div>

              <div className="space-y-1.5 font-mono text-xs">
                <div className="flex items-center justify-between gap-2 rounded border border-border bg-canvas px-3 py-1.5">
                  <span className="shrink-0 text-muted">Hex</span>
                  <code className="min-w-0 flex-1 truncate text-ink">{result.plaintext.mHex}</code>
                  <CopyButton value={result.plaintext.mHex} label="Hex" />
                </div>
                <div className="flex items-center justify-between gap-2 rounded border border-border bg-canvas px-3 py-1.5">
                  <span className="shrink-0 text-muted">Integer m</span>
                  <code className="min-w-0 flex-1 truncate text-ink">
                    {result.plaintext.mDecimal}
                  </code>
                  <CopyButton value={result.plaintext.mDecimal} label="Int" />
                </div>
              </div>

              {result.recoveredFactors && (
                <div className="space-y-1.5 rounded border border-border bg-canvas p-3 font-mono text-xs">
                  <div className="text-[11px] font-semibold uppercase text-muted">
                    Recovered Key Components
                  </div>
                  {(['p', 'q', 'd'] as const).map((field) => {
                    const val = result.recoveredFactors?.[field];
                    if (!val) return null;
                    return (
                      <div key={field} className="flex items-center justify-between gap-2">
                        <span className="w-6 shrink-0 text-accent">{field} =</span>
                        <code className="min-w-0 flex-1 truncate text-ink">{val}</code>
                        <CopyButton value={val} label={field.toUpperCase()} />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-lg border border-amber-500/40 bg-surface p-4 text-xs text-amber-200">
              No attack succeeded within {result.durationMs}ms. Review the attempt log below.
            </div>
          )}

          {result.attempts.length > 0 && (
            <div className="rounded-lg border border-border bg-surface p-4 space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                Attack Attempt Log ({result.attempts.length})
              </h3>
              <div className="overflow-x-auto rounded border border-border bg-canvas">
                <table className="w-full text-left font-mono text-xs">
                  <thead>
                    <tr className="border-b border-border bg-surface text-[11px] text-muted">
                      <th className="px-3 py-1.5">Attack</th>
                      <th className="px-3 py-1.5">Status</th>
                      <th className="px-3 py-1.5">Time</th>
                      <th className="px-3 py-1.5">Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {result.attempts.map((att, idx) => (
                      <tr key={`${att.attack}-${idx}`}>
                        <td className="px-3 py-1.5 text-ink">{att.attack}</td>
                        <td className="px-3 py-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] ${
                              att.success
                                ? 'bg-accent/15 text-accent'
                                : 'bg-subtle text-muted'
                            }`}
                          >
                            {att.success ? 'solved' : 'no hit'}
                          </span>
                        </td>
                        <td className="px-3 py-1.5 tabular-nums text-muted">
                          {att.durationMs}ms
                        </td>
                        <td className="px-3 py-1.5 text-muted">{att.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
