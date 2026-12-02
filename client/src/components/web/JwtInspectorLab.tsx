import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Key,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';

interface JwtInspectorLabProps {
  incomingJwt?: string;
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

export function JwtInspectorLab({ incomingJwt }: JwtInspectorLabProps) {
  const [jwtToken, setJwtToken] = useState('');
  const [hsSecret, setHsSecret] = useState('');
  const [verifyState, setVerifyState] = useState<
    'idle' | 'valid' | 'invalid' | 'unsupported'
  >('idle');

  useEffect(() => {
    if (incomingJwt && !/^https?:\/\//i.test(incomingJwt.trim())) {
      setJwtToken(incomingJwt.trim());
      setVerifyState('idle');
    }
  }, [incomingJwt]);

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

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
          <div className="flex items-center gap-2">
            <Key className="h-4 w-4 text-accent" />
            <div>
              <h2 className="text-sm font-semibold text-ink">
                Read-Only JWT Decoder &amp; Claim Auditor
              </h2>
              <p className="text-xs text-muted">
                Inspect header/payload claims, review defensive security posture checks, and verify a known HS256 secret locally.
              </p>
            </div>
          </div>
        </div>

        <textarea
          rows={3}
          value={jwtToken}
          onChange={(e) => {
            setJwtToken(e.target.value);
            setVerifyState('idle');
          }}
          placeholder="Paste JWT token (header.payload.signature)..."
          className="w-full rounded border border-border bg-canvas p-2.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
        />

        {parsed && (
          <>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <div className="rounded border border-border bg-canvas p-3">
                <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-muted">
                  <span>Decoded Header</span>
                  <CopyButton value={parsed.headerJson} label="Header" />
                </div>
                <pre className="overflow-auto font-mono text-xs text-ink">
                  {parsed.headerJson}
                </pre>
              </div>
              <div className="rounded border border-border bg-canvas p-3">
                <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-muted">
                  <span>Decoded Payload</span>
                  <CopyButton value={parsed.payloadJson} label="Payload" />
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
                    <Clock className="h-3 w-3 text-accent" />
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
              <input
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
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Valid HS256 signature
                </span>
              )}
              {verifyState === 'invalid' && (
                <span className="inline-flex items-center gap-1 rounded bg-red-500/15 px-2 py-1 font-mono text-xs text-red-300">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  Signature mismatch
                </span>
              )}
              {verifyState === 'unsupported' && (
                <span className="rounded bg-amber-500/15 px-2 py-1 font-mono text-xs text-amber-300">
                  Only HS256 WebCrypto verification is supported in-browser
                </span>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
