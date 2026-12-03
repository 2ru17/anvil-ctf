import { fetchLocalApi } from '../lib/apiClient';
import { useEffect, useState } from 'react';
import { Binary, ExternalLink, Loader2, RefreshCw, Terminal, X } from 'lucide-react';
import { CopyButton } from '../components/CopyButton';
import { ensureCyberChefDarkTheme } from '../lib/cyberchefTheme';
import { bytesToBase64, utf8ToBase64 } from '../lib/encoding';
import type { SendToPayload } from '../types/api';

interface CyberChefViewProps {
  searchOpen: boolean;
  shortcutsOpen?: boolean;
  onShortcut: (event: KeyboardEvent) => void;
  installed: boolean;
  onRefreshHealth: () => void;
  healthLoading: boolean;
  incomingPayload: SendToPayload | null;
}

const MAX_CYBERCHEF_FILE_BYTES = 2 * 1024 * 1024;

export function CyberChefView({
  installed,
  searchOpen,
  shortcutsOpen = false,
  onShortcut,
  onRefreshHealth,
  healthLoading,
  incomingPayload,
}: CyberChefViewProps) {
  const [iframeSrc, setIframeSrc] = useState(() => {
    ensureCyberChefDarkTheme();
    return '/cyberchef/CyberChef.html';
  });
  const [iframeKey, setIframeKey] = useState(0);
  const [loadedLabel, setLoadedLabel] = useState<string | null>(null);
  const [loadedTextPreview, setLoadedTextPreview] = useState<string>('');
  const [loadingFile, setLoadingFile] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!incomingPayload || incomingPayload.targetTab !== 'cyberchef') return;
    let cancelled = false;
    setLoadError(null);

    if (incomingPayload.payload) {
      try {
        const b64 = utf8ToBase64(incomingPayload.payload);
        setIframeSrc(`/cyberchef/CyberChef.html#input=${encodeURIComponent(b64)}`);
        setIframeKey((k) => k + 1);
        setLoadedLabel(incomingPayload.label ?? 'Text input');
        setLoadedTextPreview(incomingPayload.payload);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Failed to encode payload for CyberChef');
      }
      return;
    }

    if (incomingPayload.fileRef) {
      const ref = incomingPayload.fileRef;
      setLoadingFile(true);
      void (async () => {
        try {
          const res = await fetchLocalApi(ref.downloadUrl);
          if (!res.ok) {
            throw new Error(`Failed to load file (${res.status})`);
          }
          const buf = await res.arrayBuffer();
          if (cancelled) return;
          const fullBytes = new Uint8Array(buf);
          const clipped = fullBytes.length > MAX_CYBERCHEF_FILE_BYTES;
          const slice = clipped ? fullBytes.subarray(0, MAX_CYBERCHEF_FILE_BYTES) : fullBytes;
          const b64 = bytesToBase64(slice);
          setIframeSrc(`/cyberchef/CyberChef.html#input=${encodeURIComponent(b64)}`);
          setIframeKey((k) => k + 1);
          setLoadedLabel(
            `${ref.name}${clipped ? ' (first 2 MB)' : ''}`,
          );
          setLoadedTextPreview(b64);
        } catch (err) {
          if (!cancelled) {
            setLoadError(err instanceof Error ? err.message : 'Failed to load artifact into CyberChef');
          }
        } finally {
          if (!cancelled) {
            setLoadingFile(false);
          }
        }
      })();
    }

    return () => {
      cancelled = true;
    };
  }, [incomingPayload]);

  function handleClearLoaded() {
    setIframeSrc('/cyberchef/CyberChef.html');
    setIframeKey((k) => k + 1);
    setLoadedLabel(null);
    setLoadedTextPreview('');
    setLoadError(null);
  }

  if (!installed) {
    return (
      <div className="flex h-full min-h-[360px] items-center justify-center">
        <div className="min-w-0 w-full max-w-lg [overflow-wrap:anywhere] rounded-lg border border-border bg-surface p-3 sm:p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded border border-amber-500/40 bg-amber-500/10 text-amber-300">
              <Binary className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-sm font-semibold text-ink">Offline CyberChef Not Installed</h1>
              <p className="text-xs text-muted">
                Expected standalone bundle at <code className="font-mono text-ink">client/public/cyberchef/CyberChef.html</code>.
              </p>
            </div>
          </div>

          <p className="text-xs leading-relaxed text-muted">
            Run the provisioning script from the <code className="font-mono text-ink">anvil-ctf/</code> directory to install Kali/Ubuntu triage binaries and unpack the latest standalone CyberChef release locally:
          </p>

          <div className="flex items-center justify-between gap-2 rounded border border-border bg-canvas px-3 py-2">
            <div className="flex items-center gap-2 font-mono text-xs text-accent">
              <Terminal className="h-3.5 w-3.5 shrink-0" />
              <code>./scripts/setup-vm.sh</code>
            </div>
            <CopyButton value="./scripts/setup-vm.sh" label="Copy" />
          </div>

          <div className="flex items-center justify-between gap-2 rounded border border-border bg-canvas px-3 py-2">
            <div className="flex items-center gap-2 font-mono text-xs text-ink">
              <Terminal className="h-3.5 w-3.5 shrink-0 text-muted" />
              <code>./scripts/setup-vm.sh --cyberchef-only</code>
            </div>
            <CopyButton value="./scripts/setup-vm.sh --cyberchef-only" label="Copy" />
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="button"
              disabled={healthLoading}
              onClick={onRefreshHealth}
              className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${healthLoading ? 'animate-spin' : ''}`} />
              Re-check Installation
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-[540px] flex-col overflow-hidden rounded-lg border border-border bg-surface">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border px-3 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <Binary className="h-3.5 w-3.5 shrink-0 text-accent" />
          <span className="font-semibold text-ink">CyberChef (Offline Local Bundle)</span>
          {loadingFile && (
            <span className="inline-flex items-center gap-1 rounded bg-subtle px-2 py-0.5 font-mono text-[11px] text-muted">
              <Loader2 className="h-3 w-3 animate-spin text-accent" />
              Loading file...
            </span>
          )}
          {loadedLabel && !loadingFile && (
            <span className="inline-flex items-center gap-1.5 truncate rounded border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[11px] text-accent">
              <span className="truncate">Loaded: {loadedLabel}</span>
              <button
                type="button"
                onClick={handleClearLoaded}
                title="Clear loaded CyberChef input"
                className="hover:text-ink"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          )}
          {loadError && (
            <span className="truncate rounded bg-red-500/15 px-2 py-0.5 font-mono text-[11px] text-red-300">
              {loadError}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {loadedTextPreview && <CopyButton value={loadedTextPreview} label="Copy Input" />}
          <a
            href={iframeSrc}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-muted hover:border-accent/50 hover:text-ink"
          >
            <ExternalLink className="h-3 w-3" />
            Open Standalone
          </a>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-x-auto overflow-y-hidden">
        <iframe
          key={iframeKey}
          style={{ visibility: searchOpen || shortcutsOpen ? 'hidden' : undefined }}
          onLoad={event => {
            const doc = event.currentTarget.contentDocument;
            if (!doc) return;
            // Shortcuts inside the embedded document do not bubble to the parent.
            doc.addEventListener('keydown', onShortcut, true);
            if (!doc.getElementById('anvil-cyberchef-fit')) {
              const styleEl = doc.createElement('style');
              styleEl.id = 'anvil-cyberchef-fit';
              styleEl.textContent = `
                html, body { max-width: 100%; overflow-x: hidden; }
                #IO .title, #output .title, #input .title {
                  height: auto !important;
                  min-height: 36px;
                  display: flex;
                  flex-wrap: wrap;
                  align-items: center;
                  justify-content: space-between;
                  gap: 4px;
                }
                #IO .title .btn-toolbar {
                  display: flex;
                  flex-wrap: wrap;
                  gap: 2px;
                  margin-left: auto;
                }
                #bake-info { max-width: 100%; }
              `;
              doc.head?.appendChild(styleEl);
            }
          }}
          src={iframeSrc}
          title="Offline CyberChef"
          className="block h-full w-full min-w-[960px] border-0 bg-canvas"
        />
      </div>
    </div>
  );
}
