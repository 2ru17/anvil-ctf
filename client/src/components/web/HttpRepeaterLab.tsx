import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Binary,
  Globe,
  History,
  Loader2,
  Plus,
  Send,
  Terminal,
  Trash2,
} from 'lucide-react';
import { CopyButton } from '../CopyButton';
import { sendWebRepeaterRequest } from '../../lib/apiClient';
import { formatBytes } from '../../lib/clipboard';
import type {
  HttpRepeaterHeader,
  HttpRepeaterResponse,
  SendToFileRef,
  SendToSubTab,
  WorkbenchTabId,
} from '../../types/api';

interface HttpRepeaterLabProps {
  incomingUrl?: string;
  onSendTo: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

interface RequestHistoryEntry {
  id: string;
  method: string;
  url: string;
  status: number;
  durationMs: number;
  headers: HttpRepeaterHeader[];
  cookies: string;
  body: string;
  followRedirects: boolean;
  timeoutMs: number;
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;

function statusBadgeStyle(status: number): string {
  if (status >= 200 && status < 300) {
    return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300';
  }
  if (status >= 300 && status < 400) {
    return 'border-sky-500/40 bg-sky-500/15 text-sky-300';
  }
  if (status >= 400 && status < 500) {
    return 'border-amber-500/40 bg-amber-500/15 text-amber-300';
  }
  return 'border-red-500/40 bg-red-500/15 text-red-300';
}

export function HttpRepeaterLab({ incomingUrl, onSendTo }: HttpRepeaterLabProps) {
  const [method, setMethod] = useState<string>('GET');
  const [url, setUrl] = useState<string>('http://127.0.0.1:8080/');
  const [headers, setHeaders] = useState<HttpRepeaterHeader[]>([
    { key: 'Accept', value: '*/*', enabled: true },
  ]);
  const [cookies, setCookies] = useState('');
  const [body, setBody] = useState('');
  const [followRedirects, setFollowRedirects] = useState(true);
  const [timeoutMs, setTimeoutMs] = useState(10_000);

  const [sending, setSending] = useState(false);
  const [reqError, setReqError] = useState<string | null>(null);
  const [response, setResponse] = useState<HttpRepeaterResponse | null>(null);
  const [respTab, setRespTab] = useState<'body' | 'headers' | 'cookies'>('body');
  const [prettyJson, setPrettyJson] = useState(true);
  const [history, setHistory] = useState<RequestHistoryEntry[]>([]);

  useEffect(() => {
    if (incomingUrl && /^https?:\/\//i.test(incomingUrl.trim())) {
      setUrl(incomingUrl.trim());
    }
  }, [incomingUrl]);

  function addHeaderRow(key = '', value = '') {
    setHeaders((prev) => [...prev, { key, value, enabled: true }]);
  }

  function applyContentTypePreset(mime: string) {
    setHeaders((prev) => {
      const idx = prev.findIndex((h) => h.key.toLowerCase() === 'content-type');
      if (idx !== -1) {
        return prev.map((h, i) => (i === idx ? { ...h, value: mime, enabled: true } : h));
      }
      return [...prev, { key: 'Content-Type', value: mime, enabled: true }];
    });
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    setReqError(null);
    setSending(true);
    try {
      const res = await sendWebRepeaterRequest({
        method,
        url,
        headers,
        cookies,
        body,
        followRedirects,
        timeoutMs,
      });
      setResponse(res);
      setRespTab('body');

      setHistory((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          method,
          url,
          status: res.status,
          durationMs: res.durationMs,
          headers: headers.map((h) => ({ ...h })),
          cookies,
          body,
          followRedirects,
          timeoutMs,
        },
        ...prev.slice(0, 14),
      ]);
    } catch (err) {
      setReqError(err instanceof Error ? err.message : 'HTTP request failed');
    } finally {
      setSending(false);
    }
  }

  const formattedBody = useMemo(() => {
    if (!response?.body) return '';
    if (!prettyJson || response.isBinary) return response.body;
    const trimmed = response.body.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        return response.body;
      }
    }
    return response.body;
  }, [response, prettyJson]);

  const curlCommand = useMemo(() => {
    const esc = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
    const parts = ['curl', '-i', '-X', method];
    if (followRedirects) parts.push('-L');
    for (const h of headers) {
      if (h.enabled && h.key.trim()) {
        parts.push('-H', esc(`${h.key.trim()}: ${h.value}`));
      }
    }
    if (cookies.trim()) {
      parts.push('-b', esc(cookies.trim()));
    }
    if (body.trim() && method !== 'GET' && method !== 'HEAD') {
      parts.push('--data-raw', esc(body));
    }
    parts.push('--', esc(url.trim()));
    return parts.join(' ');
  }, [method, followRedirects, headers, cookies, body, url]);

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-accent" />
            <div>
              <h2 className="text-sm font-semibold text-ink">Local HTTP Repeater</h2>
              <p className="text-xs text-muted">
                Send custom HTTP requests through the local Node backend to inspect raw headers, Set-Cookie, and responses without browser CORS restrictions.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="inline-flex items-center gap-1.5 text-muted">
              <input
                type="checkbox"
                checked={followRedirects}
                onChange={(e) => setFollowRedirects(e.target.checked)}
                className="accent-accent"
              />
              Follow Redirects
            </label>
            <label className="flex items-center gap-1.5 text-muted">
              Timeout:
              <select
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Number(e.target.value))}
                className="rounded border border-border bg-canvas px-2 py-1 font-mono text-xs text-ink"
              >
                <option value={3000}>3s</option>
                <option value={5000}>5s</option>
                <option value={10000}>10s</option>
                <option value={15000}>15s</option>
              </select>
            </label>
          </div>
        </div>

        <form onSubmit={(e) => void handleSend(e)} className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value)}
              className="rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-xs font-semibold text-accent focus:border-accent/60 focus:outline-none"
            >
              {METHODS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="http://127.0.0.1:8080/api/..."
              className="min-w-[260px] flex-1 rounded border border-border bg-canvas px-3 py-1.5 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
            />
            <button
              type="submit"
              disabled={sending}
              className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3.5 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
            >
              {sending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              {sending ? 'Sending...' : 'Send Request'}
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div className="space-y-2 rounded border border-border bg-canvas p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-muted">Request Headers</span>
                <button
                  type="button"
                  onClick={() => addHeaderRow()}
                  className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-ink hover:border-accent/50"
                >
                  <Plus className="h-3 w-3" />
                  Add Header
                </button>
              </div>
              <div className="max-h-40 space-y-1.5 overflow-y-auto">
                {headers.map((hdr, idx) => (
                  <div key={idx} className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={hdr.enabled}
                      onChange={(e) =>
                        setHeaders((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, enabled: e.target.checked } : item,
                          ),
                        )
                      }
                      className="accent-accent"
                    />
                    <input
                      type="text"
                      value={hdr.key}
                      onChange={(e) =>
                        setHeaders((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, key: e.target.value } : item,
                          ),
                        )
                      }
                      placeholder="Header Name"
                      className="w-40 rounded border border-border bg-surface px-2 py-1 font-mono text-xs text-ink placeholder:text-muted focus:outline-none"
                    />
                    <input
                      type="text"
                      value={hdr.value}
                      onChange={(e) =>
                        setHeaders((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, value: e.target.value } : item,
                          ),
                        )
                      }
                      placeholder="Value"
                      className="min-w-0 flex-1 rounded border border-border bg-surface px-2 py-1 font-mono text-xs text-ink placeholder:text-muted focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setHeaders((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="p-1 text-muted hover:text-red-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="pt-1">
                <label className="mb-1 block text-[11px] font-medium text-muted">
                  Cookies (optional)
                </label>
                <input
                  type="text"
                  value={cookies}
                  onChange={(e) => setCookies(e.target.value)}
                  placeholder="session=abc123; theme=dark"
                  className="w-full rounded border border-border bg-surface px-2.5 py-1 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-2 rounded border border-border bg-canvas p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-muted">Request Body</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => applyContentTypePreset('application/json')}
                    className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted hover:text-ink"
                  >
                    JSON
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      applyContentTypePreset('application/x-www-form-urlencoded')
                    }
                    className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted hover:text-ink"
                  >
                    Form
                  </button>
                </div>
              </div>
              <details className="text-xs">
                <summary className="cursor-pointer text-muted">Offline payload examples</summary>
                <div className="mt-2 space-y-2">
                  {['{"message":"hello"}', 'message=hello', 'hello'].map(example => (
                    <div key={example} className="flex items-center justify-between gap-2">
                      <code>{example}</code>
                      <CopyButton value={example} label="Copy" />
                    </div>
                  ))}
                </div>
              </details>
              <textarea
                rows={6}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                disabled={method === 'GET' || method === 'HEAD'}
                placeholder={
                  method === 'GET' || method === 'HEAD'
                    ? 'Request body disabled for GET/HEAD'
                    : '{"key":"value"}'
                }
                className="w-full rounded border border-border bg-surface p-2 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none disabled:opacity-50"
              />
            </div>
          </div>
        </form>

        <div className="flex items-center justify-between gap-2 rounded border border-border bg-canvas px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2 font-mono text-[11px] text-muted">
            <Terminal className="h-3.5 w-3.5 shrink-0 text-accent" />
            <code className="truncate">{curlCommand}</code>
          </div>
          <CopyButton value={curlCommand} label="curl" />
        </div>

        {reqError && (
          <div className="flex items-center gap-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{reqError}</span>
          </div>
        )}
      </div>

      {response && (
        <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`rounded border px-2 py-0.5 font-mono font-semibold tabular-nums ${statusBadgeStyle(
                  response.status,
                )}`}
              >
                {response.status === 0
                  ? 'NETWORK ERROR'
                  : `${response.status} ${response.statusText}`}
              </span>
              <span className="font-mono tabular-nums text-muted">
                {response.durationMs}ms
              </span>
              <span className="font-mono tabular-nums text-muted">
                {formatBytes(response.sizeBytes)}
              </span>
              {response.redirected && (
                <span className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                  redirected
                </span>
              )}
              {response.truncated && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                  truncated at 2 MB
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {(['body', 'headers', 'cookies'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setRespTab(t)}
                  className={`rounded border px-2.5 py-1 font-mono text-xs capitalize ${
                    respTab === t
                      ? 'border-accent/60 bg-subtle text-accent'
                      : 'border-border bg-canvas text-muted hover:text-ink'
                  }`}
                >
                  {t === 'headers'
                    ? `Headers (${response.headers.length})`
                    : t === 'cookies'
                      ? `Set-Cookie (${response.setCookies.length})`
                      : 'Body'}
                </button>
              ))}
            </div>
          </div>

          {response.error && (
            <div className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {response.error}
            </div>
          )}

          {respTab === 'body' && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="truncate font-mono text-[11px] text-muted">
                  URL: <span className="text-ink">{response.url}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {!response.isBinary && (
                    <button
                      type="button"
                      onClick={() => setPrettyJson((p) => !p)}
                      className={`rounded border px-2 py-0.5 font-mono text-[11px] ${
                        prettyJson
                          ? 'border-accent/50 bg-accent/15 text-accent'
                          : 'border-border bg-canvas text-muted'
                      }`}
                    >
                      Pretty JSON
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onSendTo('cyberchef', formattedBody, 'HTTP Response')}
                    className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-muted hover:text-ink"
                  >
                    <Binary className="h-3 w-3" />
                    CyberChef
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onSendTo('crypto', formattedBody, 'HTTP Response', {
                        subTab: 'signatures',
                      })
                    }
                    className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-muted hover:text-ink"
                  >
                    <Send className="h-3 w-3" />
                    Crypto
                  </button>
                  <CopyButton value={formattedBody} label="Copy" />
                </div>
              </div>
              <pre className="max-h-96 overflow-auto rounded border border-border bg-canvas p-3 font-mono text-xs leading-relaxed text-ink">
                {formattedBody || '(empty response body)'}
              </pre>
            </div>
          )}

          {respTab === 'headers' && (
            <div className="max-h-80 overflow-auto rounded border border-border bg-canvas">
              <table className="w-full text-left font-mono text-xs">
                <tbody className="divide-y divide-border/50">
                  {response.headers.map((hdr, idx) => (
                    <tr key={`${hdr.name}-${idx}`} className="hover:bg-subtle/40">
                      <td className="px-3 py-1.5 font-semibold text-accent">{hdr.name}</td>
                      <td className="break-all px-3 py-1.5 text-ink">{hdr.value}</td>
                      <td className="px-3 py-1.5 text-right">
                        <CopyButton value={`${hdr.name}: ${hdr.value}`} label="Copy" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {respTab === 'cookies' && (
            <div className="space-y-1.5">
              {response.setCookies.length === 0 ? (
                <p className="py-4 text-center text-xs text-muted">
                  No Set-Cookie headers returned.
                </p>
              ) : (
                response.setCookies.map((cookie, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2 rounded border border-border bg-canvas px-3 py-1.5 font-mono text-xs text-ink"
                  >
                    <code className="break-all">{cookie}</code>
                    <CopyButton value={cookie} label="Copy" />
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {history.length > 0 && (
        <div className="rounded-lg border border-border bg-surface p-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted">
            <History className="h-3.5 w-3.5 text-accent" />
            Recent Repeater History ({history.length})
          </div>
          <div className="max-h-40 space-y-1 overflow-y-auto">
            {history.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setMethod(item.method);
                  setUrl(item.url);
                  setHeaders(item.headers);
                  setCookies(item.cookies);
                  setBody(item.body);
                  setFollowRedirects(item.followRedirects);
                  setTimeoutMs(item.timeoutMs);
                }}
                className="flex w-full items-center justify-between gap-2 rounded border border-border/70 bg-canvas px-3 py-1.5 text-left font-mono text-xs hover:border-accent/50"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="font-semibold text-accent">{item.method}</span>
                  <span className="truncate text-ink">{item.url}</span>
                </div>
                <span className="shrink-0 tabular-nums text-[11px] text-muted">
                  {item.status || 'ERR'} ({item.durationMs}ms)
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
