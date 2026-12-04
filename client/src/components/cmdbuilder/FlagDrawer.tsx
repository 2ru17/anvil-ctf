import { useMemo, useState } from 'react';
import { Code2, Loader2, RefreshCw, Search, Terminal } from 'lucide-react';
import { CopyButton } from '../CopyButton';
import type { CuratedFlagDef } from '../../lib/commandCatalog';
import type { CmdBuilderHelpResponse } from '../../types/api';

interface FlagDrawerProps {
  focusedCommand: string;
  flags: CuratedFlagDef[];
  helpResult: CmdBuilderHelpResponse | null;
  loading: boolean;
  error: string | null;
  onAddFlag: (flag: CuratedFlagDef) => void;
  onRefreshHelp: () => void;
}

export function FlagDrawer({
  focusedCommand,
  flags,
  helpResult,
  loading,
  error,
  onAddFlag,
  onRefreshHelp,
}: FlagDrawerProps) {
  const [filter, setFilter] = useState('');
  const [showRaw, setShowRaw] = useState(false);
  const [previewFlag, setPreviewFlag] = useState<CuratedFlagDef | null>(null);

  const filteredFlags = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return flags;
    return flags.filter((item) =>
      [item.flag, item.short, item.long, item.argHint, item.description, item.section]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q),
    );
  }, [flags, filter]);

  const hasCurated = flags.some((f) => f.source === 'curated');
  const hasLive = Boolean(helpResult?.installed && helpResult.flags.length > 0);

  return (
    <section
      aria-label="Live command flags drawer"
      className="rounded-lg border border-border bg-surface p-3 space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
        <div className="flex flex-wrap items-center gap-2">
          <Terminal className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-ink">
            Flag Drawer
          </h2>
          {focusedCommand ? (
            <span className="rounded border border-accent/40 bg-accent/15 px-2 py-0.5 font-mono text-xs font-semibold text-accent">
              {focusedCommand}
            </span>
          ) : (
            <span className="rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-muted">
              Select or type a command
            </span>
          )}

          {loading && (
            <span className="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-muted">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              <span>Probing --help</span>
            </span>
          )}

          {!loading && helpResult && !helpResult.installed && (
            <span className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] text-amber-300">
              not installed
            </span>
          )}

          {!loading && focusedCommand && (hasCurated || hasLive) && (
            <span className="rounded border border-border bg-canvas px-2 py-0.5 text-[10px] text-muted">
              {hasCurated && hasLive
                ? `Curated + Live (${helpResult?.sourceFlag ?? '--help'})`
                : hasLive
                  ? `Live (${helpResult?.sourceFlag ?? '--help'})`
                  : 'Curated offline'}
              {` · ${flags.length} flags`}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <label htmlFor="cmd-flag-search" className="sr-only">
            Filter command flags
          </label>
          <div className="flex items-center gap-1.5 rounded border border-border bg-canvas px-2 py-1 focus-within:border-accent/60">
            <Search className="h-3 w-3 text-muted" aria-hidden="true" />
            <input
              id="cmd-flag-search"
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter flags or args..."
              className="w-40 bg-transparent text-xs text-ink placeholder:text-muted focus:outline-none sm:w-48"
            />
          </div>

          <button
            type="button"
            aria-pressed={showRaw}
            disabled={!focusedCommand}
            onClick={() => setShowRaw((prev) => !prev)}
            className={`tactical-transition inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium disabled:opacity-40 ${
              showRaw
                ? 'border-accent/60 bg-accent/15 text-accent'
                : 'border-border bg-canvas text-muted hover:text-ink'
            }`}
          >
            <Code2 className="h-3 w-3" aria-hidden="true" />
            <span>Raw --help</span>
          </button>

          <button
            type="button"
            disabled={!focusedCommand || loading}
            onClick={onRefreshHelp}
            title="Re-query live --help output from local binary"
            className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-1 text-[11px] text-muted hover:text-ink disabled:opacity-40"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 text-xs text-red-300">
          {error}
        </div>
      )}

      {!focusedCommand ? (
        <p className="py-3 text-center text-xs text-muted">
          Click a command in the bottom palette or type a command in the pipeline bar to inspect its flags.
        </p>
      ) : showRaw ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
            <span>
              {helpResult?.installed
                ? `Output from ${focusedCommand} ${helpResult.sourceFlag ?? '--help'}${helpResult.truncated ? ' (truncated)' : ''}`
                : 'No live --help text available (binary not installed or returned empty output).'}
            </span>
            {helpResult?.rawHelp && <CopyButton value={helpResult.rawHelp} label="Raw Help" />}
          </div>
          <pre className="max-h-44 overflow-auto rounded border border-border bg-canvas p-2.5 font-mono text-[11px] leading-relaxed text-ink">
            {helpResult?.rawHelp || 'No raw --help output captured.'}
          </pre>
        </div>
      ) : (
        <>
          {filteredFlags.length === 0 ? (
            <p className="py-2 text-center text-xs text-muted">
              {flags.length === 0
                ? `No parsed flags for ${focusedCommand}. Check Raw --help or type flags directly in the pipeline bar.`
                : 'No flags match the current filter.'}
            </p>
          ) : (
            <div className="max-h-40 overflow-y-auto pr-1">
              <div className="flex flex-wrap gap-1.5">
                {filteredFlags.map((flagDef, idx) => (
                  <button
                    key={`${flagDef.flag}-${flagDef.long ?? ''}-${idx}`}
                    type="button"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(
                        'application/x-anvil-cmd',
                        JSON.stringify({ kind: 'flag', flag: flagDef }),
                      );
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onClick={() => onAddFlag(flagDef)}
                    onMouseEnter={() => setPreviewFlag(flagDef)}
                    onFocus={() => setPreviewFlag(flagDef)}
                    title={
                      flagDef.example
                        ? `${flagDef.description} | Example: ${flagDef.example}`
                        : flagDef.description
                    }
                    className="tactical-transition group inline-flex max-w-full items-center gap-1.5 rounded border border-border bg-canvas px-2 py-1 text-left hover:border-accent/60 hover:bg-subtle focus:border-accent focus:outline-none"
                  >
                    <span className="shrink-0 font-mono text-xs font-semibold text-accent">
                      {flagDef.flag}
                    </span>
                    {flagDef.long && flagDef.long !== flagDef.flag && (
                      <span className="hidden shrink-0 font-mono text-[10px] text-muted sm:inline">
                        {flagDef.long}
                      </span>
                    )}
                    {flagDef.argHint && (
                      <span className="shrink-0 rounded border border-border bg-subtle px-1 py-0.2 font-mono text-[10px] text-amber-300">
                        {flagDef.argHint}
                      </span>
                    )}
                    <span className="max-w-[220px] truncate text-[11px] text-muted group-hover:text-ink">
                      {flagDef.description}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex min-h-[24px] flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-1.5 text-[11px] text-muted">
            {previewFlag ? (
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="font-mono font-semibold text-accent">{previewFlag.flag}</span>
                {previewFlag.long && previewFlag.long !== previewFlag.flag && (
                  <span className="font-mono text-ink/80">{previewFlag.long}</span>
                )}
                <span className="text-ink">{previewFlag.description}</span>
                {previewFlag.example && (
                  <code className="rounded bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-accent">
                    {previewFlag.example}
                  </code>
                )}
              </div>
            ) : (
              <span>
                Click or drag a flag chip into the active pipeline stage.
              </span>
            )}
          </div>
        </>
      )}
    </section>
  );
}
