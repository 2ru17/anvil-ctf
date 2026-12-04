import { useMemo, useState } from 'react';
import { Loader2, Plus, Search, Wrench } from 'lucide-react';
import {
  COMMAND_CATALOG,
  COMMAND_CATEGORIES,
  type CatalogCommand,
  type CommandCategoryId,
} from '../../lib/commandCatalog';
import type { CmdBuilderHelpResponse, HealthResponse } from '../../types/api';

interface CommandPalettePanelProps {
  health: HealthResponse | null;
  helpCache: Record<string, CmdBuilderHelpResponse>;
  customLookupLoading: boolean;
  customLookupResult: CmdBuilderHelpResponse | null;
  customLookupError: string | null;
  onAddCommand: (command: string, asPipe?: boolean) => void;
  onLookupCustomBinary: (binary: string, addToPipeline: boolean) => void;
}

const VALID_BINARY_RE = /^[a-zA-Z0-9._+-]{1,48}$/;

export function CommandPalettePanel({
  health,
  helpCache,
  customLookupLoading,
  customLookupResult,
  customLookupError,
  onAddCommand,
  onLookupCustomBinary,
}: CommandPalettePanelProps) {
  const [category, setCategory] = useState<'all' | CommandCategoryId>('all');
  const [search, setSearch] = useState('');
  const [customBinary, setCustomBinary] = useState('');
  const [localValidationError, setLocalValidationError] = useState<string | null>(null);

  const installedToolMap = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const tool of health?.tools ?? []) {
      map.set(tool.binary, tool.installed);
      map.set(tool.name, tool.installed);
    }
    return map;
  }, [health]);

  const filteredCommands = useMemo(() => {
    const q = search.trim().toLowerCase();
    return COMMAND_CATALOG.filter((cmd) => {
      if (category !== 'all' && cmd.category !== category) return false;
      if (!q) return true;
      const haystack = [
        cmd.name,
        cmd.summary,
        ...cmd.examples,
        ...cmd.flags.map((f) => `${f.flag} ${f.long ?? ''} ${f.description}`),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [category, search]);

  function handleCustomSubmit(addToPipeline: boolean) {
    const trimmed = customBinary.trim();
    if (!trimmed) {
      setLocalValidationError('Enter a binary name first.');
      return;
    }
    if (!VALID_BINARY_RE.test(trimmed) || trimmed === '.' || trimmed === '..' || trimmed.startsWith('-')) {
      setLocalValidationError('Binary name must match [a-zA-Z0-9._+-] without spaces, slashes, or leading dashes.');
      return;
    }
    setLocalValidationError(null);
    onLookupCustomBinary(trimmed, addToPipeline);
  }

  function getAvailabilityState(cmd: CatalogCommand): 'installed' | 'missing' | 'unknown' {
    const cached = helpCache[cmd.name];
    if (cached) return cached.installed ? 'installed' : 'missing';
    const healthKnown = installedToolMap.get(cmd.name);
    if (healthKnown === true) return 'installed';
    if (healthKnown === false) return 'missing';
    return 'unknown';
  }

  return (
    <section
      aria-label="Command palette and local binary lookup"
      className="rounded-lg border border-border bg-surface p-3 space-y-3"
    >
      {/* Category Filters + Search */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Command category">
          <button
            type="button"
            aria-pressed={category === 'all'}
            onClick={() => setCategory('all')}
            className={`tactical-transition rounded-full border px-2.5 py-0.5 text-xs ${
              category === 'all'
                ? 'border-accent/60 bg-accent/15 font-semibold text-accent'
                : 'border-border bg-canvas text-muted hover:text-ink'
            }`}
          >
            All ({COMMAND_CATALOG.length})
          </button>
          {COMMAND_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              aria-pressed={category === cat.id}
              onClick={() => setCategory(cat.id)}
              className={`tactical-transition rounded-full border px-2.5 py-0.5 text-xs ${
                category === cat.id
                  ? 'border-accent/60 bg-accent/15 font-semibold text-accent'
                  : 'border-border bg-canvas text-muted hover:text-ink'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 rounded border border-border bg-canvas px-2.5 py-1 focus-within:border-accent/60">
          <label htmlFor="cmd-palette-filter" className="sr-only">
            Filter commands
          </label>
          <Search className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
          <input
            id="cmd-palette-filter"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search commands, tasks, or flags..."
            className="w-48 bg-transparent text-xs text-ink placeholder:text-muted focus:outline-none sm:w-56"
          />
        </div>
      </div>

      {/* Custom Local Binary Lookup */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleCustomSubmit(true);
        }}
        className="flex flex-wrap items-center gap-2 rounded border border-border bg-canvas/70 px-2.5 py-2"
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
          <Wrench className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          <label htmlFor="custom-binary-lookup">Any Local Binary</label>
        </div>
        <input
          id="custom-binary-lookup"
          type="text"
          value={customBinary}
          onChange={(e) => {
            setCustomBinary(e.target.value);
            if (localValidationError) setLocalValidationError(null);
          }}
          placeholder="Type any installed binary (e.g. nmap, hydra, gdb, jq)"
          className="min-w-[200px] flex-1 rounded border border-border bg-surface px-2.5 py-1 font-mono text-xs text-ink placeholder:text-muted focus:border-accent/60 focus:outline-none"
        />
        <button
          type="button"
          disabled={customLookupLoading}
          onClick={() => handleCustomSubmit(false)}
          className="tactical-transition rounded border border-border bg-surface px-2.5 py-1 text-xs text-ink hover:border-accent/50 hover:text-accent disabled:opacity-50"
        >
          Inspect --help
        </button>
        <button
          type="submit"
          disabled={customLookupLoading}
          className="tactical-transition inline-flex items-center gap-1 rounded border border-accent/50 bg-accent/15 px-2.5 py-1 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
        >
          {customLookupLoading && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
          <span>Add to Pipeline</span>
        </button>

        {(localValidationError || customLookupError) && (
          <span role="alert" className="text-xs text-red-300">
            {localValidationError ?? customLookupError}
          </span>
        )}

        {!localValidationError && !customLookupError && customLookupResult && (
          <span className="font-mono text-[11px] text-muted">
            {customLookupResult.installed ? (
              <span className="text-accent">
                {customLookupResult.binary}: {customLookupResult.flags.length} flags loaded
              </span>
            ) : (
              <span className="text-amber-300">
                {customLookupResult.binary}: not installed
              </span>
            )}
          </span>
        )}
      </form>

      {/* Command Grid */}
      {filteredCommands.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted">
          No catalog commands match your search. Use Any Local Binary above to probe any installed tool.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filteredCommands.map((cmd) => {
            const avail = getAvailabilityState(cmd);
            return (
              <div
                key={cmd.name}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(
                    'application/x-anvil-cmd',
                    JSON.stringify({ kind: 'command', command: cmd.name }),
                  );
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                className="tactical-transition group flex items-start justify-between gap-2 rounded-md border border-border bg-canvas p-2.5 hover:border-accent/50 hover:bg-subtle/60"
              >
                <button
                  type="button"
                  onClick={() => onAddCommand(cmd.name, false)}
                  title={`Click to add ${cmd.name} or drag onto a stage`}
                  className="min-w-0 flex-1 text-left focus:outline-none"
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        avail === 'installed'
                          ? 'bg-accent'
                          : avail === 'missing'
                            ? 'bg-amber-400'
                            : 'bg-border'
                      }`}
                      title={
                        avail === 'installed'
                          ? 'Installed locally'
                          : avail === 'missing'
                            ? 'Not installed locally'
                            : 'Click to probe --help'
                      }
                    />
                    <span className="font-mono text-xs font-semibold text-accent">
                      {cmd.name}
                    </span>
                    <span className="rounded bg-surface px-1 py-0.2 font-mono text-[10px] text-muted">
                      {cmd.flags.length}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-muted group-hover:text-ink">
                    {cmd.summary}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => onAddCommand(cmd.name, true)}
                  title={`Pipe into ${cmd.name} (| ${cmd.name})`}
                  aria-label={`Append pipe stage ${cmd.name}`}
                  className="tactical-transition shrink-0 rounded border border-border bg-surface px-1.5 py-1 font-mono text-[10px] text-muted hover:border-accent/60 hover:text-accent"
                >
                  <Plus className="inline h-3 w-3" aria-hidden="true" /> |
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
