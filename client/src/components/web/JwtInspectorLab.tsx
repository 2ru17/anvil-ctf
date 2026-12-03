import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Key,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { OutputActionBar } from '../OutputActionBar';
import { fetchJobWordlist, fetchMiniWordlist } from '../../lib/apiClient';
import { crackJwtHmac, type JwtCrackResult } from '../../lib/jwtCracker';
import type {
  SendToFileRef,
  SendToSubTab,
  TriageJob,
  TriageJobSummary,
  WorkbenchTabId,
} from '../../types/api';

interface JwtInspectorLabProps {
  incomingJwt?: string;
  activeJob: TriageJob | null;
  jobs: TriageJobSummary[];
  onOpenTriageJob?: (job: TriageJob) => void;
  onSendTo?: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

interface JwtAuditFinding {
  severity: 'high' | 'medium' | 'info';
  title: string;
  detail: string;
}

function decodeJwtSegment(segment: string): {
  jsonText: string;
  obj: Record<string, unknown> | null;
} {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const jsonText = new TextDecoder().decode(
      Uint8Array.from(atob(padded), (c) => c.charCodeAt(0)),
    );
    const parsed = JSON.parse(jsonText) as unknown;
    const obj =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    return { jsonText: JSON.stringify(parsed, null, 2), obj };
  } catch {
    return { jsonText: '[Unable to decode JSON segment]', obj: null };
  }
}

function formatUnixTimestamp(val: unknown): { label: string; epochMs: number } | null {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  const epochMs = val * 1000;
  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) return null;
  return {
    label: date.toISOString(),
    epochMs,
  };
}

export function JwtInspectorLab({
  incomingJwt,
  activeJob,
  jobs,
  onOpenTriageJob,
  onSendTo,
}: JwtInspectorLabProps) {
  const uid = useId();
  const [jwtToken, setJwtToken] = useState('');
  const [hsSecret, setHsSecret] = useState('');
  const [verifyState, setVerifyState] = useState<
    'idle' | 'valid' | 'invalid' | 'unsupported'
  >('idle');

  // Wordlist HS256 cracker state
  const [useJobWordlist, setUseJobWordlist] = useState(true);
  const [includeMini, setIncludeMini] = useState(true);
  const [seedJobId, setSeedJobId] = useState('');
  const [customSecretsRaw, setCustomSecretsRaw] = useState('');
  const [cracking, setCracking] = useState(false);
  const [crackProgress, setCrackProgress] = useState<{ tested: number; total: number } | null>(
    null,
  );
  const [crackResult, setCrackResult] = useState<JwtCrackResult | null>(null);
  const [crackError, setCrackError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (incomingJwt && !/^https?:\/\//i.test(incomingJwt.trim())) {
      setJwtToken(incomingJwt.trim());
      setVerifyState('idle');
      setCrackResult(null);
    }
  }, [incomingJwt]);

  useEffect(() => {
    if (activeJob && !seedJobId) {
      setSeedJobId(activeJob.jobId);
    } else if (!seedJobId && jobs[0]) {
      setSeedJobId(jobs[0].jobId);
    }
  }, [activeJob, jobs, seedJobId]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const parsed = useMemo(() => {
    const parts = jwtToken.trim().split('.');
    if (parts.length !== 3) return null;
    const header = decodeJwtSegment(parts[0] ?? '');
    const payload = decodeJwtSegment(parts[1] ?? '');
    return {
      headerRaw: parts[0] ?? '',
      payloadRaw: parts[1] ?? '',
      signatureRaw: parts[2] ?? '',
      headerJson: header.jsonText,
      payloadJson: payload.jsonText,
      headerObj: header.obj,
      payloadObj: payload.obj,
    };
  }, [jwtToken]);

  const auditFindings = useMemo<JwtAuditFinding[]>(() => {
    if (!parsed) return [];
    const findings: JwtAuditFinding[] = [];
    const header = parsed.headerObj;
    const payload = parsed.payloadObj;

    if (!header) {
      findings.push({
        severity: 'high',
        title: 'Malformed JWT Header',
        detail: 'Header segment could not be decoded into a valid JSON object.',
      });
      return findings;
    }

    const alg = typeof header.alg === 'string' ? header.alg : '';
    if (!alg) {
      findings.push({
        severity: 'high',
        title: 'Missing "alg" Header Claim',
        detail: 'Tokens without an explicit algorithm must be rejected by the verifier.',
      });
    } else if (alg.toLowerCase() === 'none') {
      findings.push({
        severity: 'high',
        title: 'Unsecured "alg: none" Token',
        detail:
          'Server verification must explicitly reject "none" and pin an expected cryptographic algorithm.',
      });
    } else if (['RS256', 'RS384', 'RS512', 'ES256', 'PS256'].includes(alg.toUpperCase())) {
      findings.push({
        severity: 'info',
        title: `Asymmetric Algorithm (${alg})`,
        detail:
          'Ensure the verifying service strictly pins asymmetric algorithms so symmetric HMAC keys cannot be substituted.',
      });
    }

    const riskyHeaders = ['kid', 'jku', 'x5u', 'x5c'].filter(
      (k) => header[k] !== undefined,
    );
    if (riskyHeaders.length > 0) {
      findings.push({
        severity: 'medium',
        title: `Key-Lookup Header Present (${riskyHeaders.join(', ')})`,
        detail:
          'Verify that key identifier and remote JWK/X.509 parameters are strictly allowlisted and never resolved dynamically from untrusted paths or URLs.',
      });
    }

    if (!parsed.signatureRaw) {
      findings.push({
        severity: 'high',
        title: 'Empty Signature Segment',
        detail: 'Token carries no signature bytes; reject unless explicitly expected.',
      });
    }

    if (payload) {
      const exp = formatUnixTimestamp(payload.exp);
      const now = Date.now();
      if (!exp) {
        findings.push({
          severity: 'medium',
          title: 'Missing "exp" Expiration Claim',
          detail:
            'Without an expiration timestamp, compromised tokens remain valid until keys rotate or tokens are revoked.',
        });
      } else if (exp.epochMs < now) {
        findings.push({
          severity: 'info',
          title: `Token Expired (${exp.label})`,
          detail: 'Verify that resource servers enforce "exp" with minimal clock skew.',
        });
      }

      if (!payload.iss && !payload.aud) {
        findings.push({
          severity: 'info',
          title: 'Missing "iss" / "aud" Scoping Claims',
          detail:
            'Validating issuer and audience prevents cross-service token replay across endpoints.',
        });
      }
    }

    return findings;
  }, [parsed]);

  const timestamps = useMemo(() => {
    if (!parsed?.payloadObj) return [];
    const entries: { claim: string; label: string; expired?: boolean }[] = [];
    const exp = formatUnixTimestamp(parsed.payloadObj.exp);
    const iat = formatUnixTimestamp(parsed.payloadObj.iat);
    const nbf = formatUnixTimestamp(parsed.payloadObj.nbf);
    if (iat) entries.push({ claim: 'iat', label: iat.label });
    if (nbf) entries.push({ claim: 'nbf', label: nbf.label });
    if (exp) entries.push({ claim: 'exp', label: exp.label, expired: exp.epochMs < Date.now() });
    return entries;
  }, [parsed]);

  async function verifySingleHs256Secret() {
    if (!parsed || !hsSecret) return;
    try {
      const alg = typeof parsed.headerObj?.alg === 'string' ? parsed.headerObj.alg : '';
      if (alg !== 'HS256') {
        setVerifyState('unsupported');
        return;
      }

      const enc = new TextEncoder();
      const key = await crypto.subtle.importKey(
        'raw',
        enc.encode(hsSecret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      );
      const signingInput = enc.encode(`${parsed.headerRaw}.${parsed.payloadRaw}`);
      const sigBuffer = await crypto.subtle.sign('HMAC', key, signingInput);
      const sigBytes = new Uint8Array(sigBuffer);
      let bin = '';
      for (const b of sigBytes) bin += String.fromCharCode(b);
      const computedB64Url = btoa(bin)
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
      setVerifyState(computedB64Url === parsed.signatureRaw ? 'valid' : 'invalid');
    } catch {
      setVerifyState('invalid');
    }
  }

  async function handleWordlistCrack() {
    if (!jwtToken.trim()) return;
    setCrackError(null);
    setCrackResult(null);
    setCracking(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const customList = customSecretsRaw
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);

      let serverCandidates: string[] = [];
      const effectiveJob = seedJobId || activeJob?.jobId || '';
      if (useJobWordlist && effectiveJob) {
        const wl = await fetchJobWordlist(effectiveJob, {
          includeMini,
          includePermutations: true,
          maxCandidates: 10_000,
        });
        serverCandidates = wl.candidates;
      } else if (includeMini) {
        const mini = await fetchMiniWordlist();
        serverCandidates = mini.candidates;
      }

      const seen = new Set<string>();
      const merged: string[] = [];
      for (const word of [...customList, ...serverCandidates]) {
        if (!word || seen.has(word)) continue;
        seen.add(word);
        merged.push(word);
      }

      if (merged.length === 0) {
        setCrackError('No candidate secrets available. Enable the mini wordlist or enter custom candidates.');
        return;
      }

      setCrackProgress({ tested: 0, total: merged.length });
      const res = await crackJwtHmac(jwtToken, merged, {
        batchSize: 100,
        signal: controller.signal,
        onProgress: (tested, total) => setCrackProgress({ tested, total }),
      });

      setCrackResult(res);
      if (res.error) {
        setCrackError(res.error);
      } else if (res.found && res.secret !== null) {
        setHsSecret(res.secret);
        setVerifyState('valid');
      }
    } catch (err) {
      setCrackError(err instanceof Error ? err.message : 'JWT wordlist sweep failed');
    } finally {
      abortRef.current = null;
      setCracking(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
          <div className="flex items-center gap-2">
            <Key className="h-4 w-4 text-accent" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-ink">
                Read-Only JWT Decoder &amp; HS256 Wordlist Cracker
              </h2>
              <p className="text-xs text-muted">
                Inspect header/payload claims, review security posture checks, verify a known secret, or sweep HMAC secrets locally with WebCrypto.
              </p>
            </div>
          </div>
        </div>

        <div>
          <label htmlFor={`${uid}-jwt-input`} className="sr-only">
            JWT token input
          </label>
          <textarea
            id={`${uid}-jwt-input`}
            rows={3}
            value={jwtToken}
            onChange={(e) => {
              setJwtToken(e.target.value);
              setVerifyState('idle');
              setCrackResult(null);
            }}
            placeholder="Paste JWT token (header.payload.signature)..."
            className="w-full rounded border border-border bg-canvas p-2.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
          />
        </div>

        {parsed && (
          <>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <div className="rounded border border-border bg-canvas p-3">
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-muted">
                  <span>Decoded Header</span>
                  <OutputActionBar
                    compact
                    value={parsed.headerJson}
                    label="JWT Header"
                    copyLabel="Header"
                    onSendTo={onSendTo}
                  />
                </div>
                <pre className="overflow-auto font-mono text-xs text-ink">
                  {parsed.headerJson}
                </pre>
              </div>
              <div className="rounded border border-border bg-canvas p-3">
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-muted">
                  <span>Decoded Payload</span>
                  <OutputActionBar
                    compact
                    value={parsed.payloadJson}
                    label="JWT Payload"
                    copyLabel="Payload"
                    onOpenTriageJob={onOpenTriageJob}
                    triageFilename="jwt-payload.json"
                    onSendTo={onSendTo}
                  />
                </div>
                <pre className="overflow-auto font-mono text-xs text-accent">
                  {parsed.payloadJson}
                </pre>
              </div>
            </div>

            {timestamps.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {timestamps.map((ts) => (
                  <div
                    key={ts.claim}
                    className="inline-flex items-center gap-1.5 rounded border border-border bg-canvas px-2.5 py-1 font-mono text-[11px]"
                  >
                    <Clock className="h-3 w-3 text-accent" aria-hidden="true" />
                    <span className="text-muted">{ts.claim}:</span>
                    <span className="text-ink">{ts.label}</span>
                    {ts.expired !== undefined && (
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] ${
                          ts.expired
                            ? 'bg-amber-500/15 text-amber-300'
                            : 'bg-accent/15 text-accent'
                        }`}
                      >
                        {ts.expired ? 'expired' : 'active'}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}

            {auditFindings.length > 0 && (
              <div className="space-y-2 rounded border border-border bg-canvas p-3">
                <div className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Defensive Claim &amp; Header Audit ({auditFindings.length})
                </div>
                <div className="space-y-1.5">
                  {auditFindings.map((item, idx) => (
                    <div
                      key={idx}
                      className={`flex items-start gap-2 rounded border px-3 py-2 text-xs ${
                        item.severity === 'high'
                          ? 'border-red-500/40 bg-red-500/10 text-red-200'
                          : item.severity === 'medium'
                            ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                            : 'border-border bg-surface text-ink'
                      }`}
                    >
                      <AlertTriangle
                        className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                          item.severity === 'high'
                            ? 'text-red-400'
                            : item.severity === 'medium'
                              ? 'text-amber-400'
                              : 'text-accent'
                        }`}
                        aria-hidden="true"
                      />
                      <div>
                        <div className="font-semibold">{item.title}</div>
                        <p className="mt-0.5 text-[11px] opacity-90">{item.detail}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <label htmlFor={`${uid}-hs-secret`} className="sr-only">
                Known HS256 secret
              </label>
              <input
                id={`${uid}-hs-secret`}
                type="text"
                value={hsSecret}
                onChange={(e) => {
                  setHsSecret(e.target.value);
                  setVerifyState('idle');
                }}
                placeholder="Known HS256 secret to verify..."
                className="min-w-[240px] flex-1 rounded border border-border bg-canvas px-3 py-1.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void verifySingleHs256Secret()}
                className="tactical-transition rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25"
              >
                Verify HS256 Signature
              </button>

              {verifyState === 'valid' && (
                <span className="inline-flex items-center gap-1 rounded bg-accent/15 px-2 py-1 font-mono text-xs text-accent">
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  Valid HS256 signature
                </span>
              )}
              {verifyState === 'invalid' && (
                <span className="inline-flex items-center gap-1 rounded bg-red-500/15 px-2 py-1 font-mono text-xs text-red-300">
                  <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  Signature mismatch
                </span>
              )}
              {verifyState === 'unsupported' && (
                <span className="rounded bg-amber-500/15 px-2 py-1 font-mono text-xs text-amber-300">
                  Only HS256 WebCrypto single-secret verification is supported here
                </span>
              )}
            </div>

            {/* Client-Side HS256 Wordlist Cracker */}
            <div className="space-y-3 rounded border border-border bg-canvas/80 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2">
                <div>
                  <h3 className="text-xs font-semibold text-ink">
                    Offline HMAC Wordlist Cracker (WebCrypto)
                  </h3>
                  <p className="text-[11px] text-muted">
                    Sweeps job-seeded metadata/strings tokens plus the bundled CTF mini wordlist in-browser.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {cracking ? (
                    <button
                      type="button"
                      onClick={() => abortRef.current?.abort()}
                      className="inline-flex items-center gap-1 rounded border border-red-500/50 bg-red-500/15 px-3 py-1 text-xs font-semibold text-red-300"
                    >
                      <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      Stop
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleWordlistCrack()}
                      className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1 text-xs font-semibold text-accent hover:bg-accent/25"
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      Crack Secret
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-xs">
                <label htmlFor={`${uid}-jwt-job-wl`} className="inline-flex items-center gap-2 text-ink">
                  <input
                    id={`${uid}-jwt-job-wl`}
                    type="checkbox"
                    checked={useJobWordlist}
                    onChange={(e) => setUseJobWordlist(e.target.checked)}
                    className="accent-accent"
                  />
                  Use Job-Seeded Wordlist
                </label>

                <label htmlFor={`${uid}-jwt-mini-wl`} className="inline-flex items-center gap-2 text-muted">
                  <input
                    id={`${uid}-jwt-mini-wl`}
                    type="checkbox"
                    checked={includeMini}
                    onChange={(e) => setIncludeMini(e.target.checked)}
                    className="accent-accent"
                  />
                  Include Bundled Mini Wordlist (~7.5k)
                </label>

                {useJobWordlist && jobs.length > 0 && (
                  <div className="flex items-center gap-1.5 text-muted">
                    <label htmlFor={`${uid}-jwt-job-select`}>Seed Job:</label>
                    <select
                      id={`${uid}-jwt-job-select`}
                      value={seedJobId}
                      onChange={(e) => setSeedJobId(e.target.value)}
                      className="max-w-[200px] rounded border border-border bg-surface px-2 py-0.5 font-mono text-[11px] text-ink"
                    >
                      {jobs.map((j) => (
                        <option key={j.jobId} value={j.jobId}>
                          {j.filename} ({j.jobId.slice(0, 8)})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div>
                <label htmlFor={`${uid}-jwt-custom`} className="mb-1 block text-[11px] text-muted">
                  Extra Custom Candidate Secrets (optional, one per line)
                </label>
                <textarea
                  id={`${uid}-jwt-custom`}
                  rows={2}
                  value={customSecretsRaw}
                  onChange={(e) => setCustomSecretsRaw(e.target.value)}
                  placeholder="Custom candidate secrets..."
                  className="w-full rounded border border-border bg-surface p-2 font-mono text-xs text-ink placeholder:text-muted"
                />
              </div>

              {crackProgress && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-2 font-mono text-[11px] text-muted"
                >
                  {cracking && <Loader2 className="h-3 w-3 animate-spin text-accent" aria-hidden="true" />}
                  <span>
                    Tested {crackProgress.tested} / {crackProgress.total} candidate secrets
                  </span>
                </div>
              )}

              {crackError && (
                <div
                  role="alert"
                  className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300"
                >
                  {crackError}
                </div>
              )}

              {crackResult && !crackError && (
                crackResult.found && crackResult.secret !== null ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-accent/50 bg-accent/15 px-3 py-2 text-xs text-accent">
                    <span>
                      Cracked {crackResult.alg} secret in {crackResult.durationMs}ms ({crackResult.testedCount} tested):{' '}
                      <strong className="font-mono">{crackResult.secret}</strong>
                    </span>
                    <OutputActionBar
                      compact
                      value={crackResult.secret}
                      label="JWT Secret"
                      copyLabel="Copy Secret"
                      onSendTo={onSendTo}
                    />
                  </div>
                ) : (
                  <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    {crackResult.aborted ? 'Stopped' : 'Exhausted'} after {crackResult.testedCount}/{crackResult.totalCount} candidates ({crackResult.durationMs}ms); no match found.
                  </div>
                )
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
