import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  FileCode2,
  Search,
  Shield,
  TerminalSquare,
} from 'lucide-react';
import type { HealthResponse, TriageJob, TriageJobSummary } from '../types/api';

interface TopBarProps {
  health: HealthResponse | null;
  healthLoading: boolean;
  onRefreshHealth: () => void;
  activeJob: TriageJob | null;
  jobs: TriageJobSummary[];
  onSelectJob: (jobId: string) => void;
  onOpenSearch?: () => void;
  terminalOpen: boolean;
  onToggleTerminal: () => void;
}

export function TopBar({
  activeJob,
  jobs,
  onSelectJob,
  onOpenSearch,
  terminalOpen,
  onToggleTerminal,
}: TopBarProps) {
  const [jobsOpen, setJobsOpen] = useState(false);
  const jobsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      const target = e.target as Node;
      if (jobsRef.current && !jobsRef.current.contains(target)) {
        setJobsOpen(false);
      }
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      for (const ref of [jobsRef]) {
        if (ref.current?.contains(document.activeElement)) {
          ref.current.querySelector('button')?.focus();
        }
      }
      setJobsOpen(false);
    }
    document.addEventListener('keydown', handleEscape);
    document.addEventListener('mousedown', handleOutsideClick);
    return () => {
      document.removeEventListener('keydown', handleEscape);
      document.removeEventListener('mousedown', handleOutsideClick);
    };
  }, []);


  return (
    <header className="relative z-30 flex h-12 shrink-0 items-center justify-between border-b border-border bg-surface px-2 sm:px-4">
      <div className="flex min-w-0 items-center gap-1.5 lg:gap-3">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded border border-accent/40 bg-accent/10 text-accent">
            <Shield className="h-4 w-4" />
          </div>
          <div className="leading-tight">
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-bold tracking-tight text-ink">anvil-ctf</span>
              <span className="hidden lg:inline rounded border border-border bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-accent">
                127.0.0.1
              </span>
            </div>
          </div>
        </div>

        <div className="hidden md:block h-5 w-px bg-border" />

        <div ref={jobsRef} className="min-w-0 lg:relative">
          <button
            type="button"
            aria-label="Select triage job"
            aria-expanded={jobsOpen}
            onClick={() => setJobsOpen((prev) => !prev)}
            className="tactical-transition flex items-center gap-2 rounded border border-border bg-canvas px-2.5 py-1 text-xs hover:border-accent/50"
          >
            <FileCode2 className="h-3.5 w-3.5 text-accent" />
            <span className="hidden lg:inline text-muted">Job:</span>
            {activeJob ? (
              <span className="hidden lg:inline max-w-[140px] xl:max-w-[200px] truncate font-mono text-ink">
                {activeJob.identity.sanitizedName}{' '}
                <span className="text-muted">({activeJob.jobId.slice(0, 8)})</span>
              </span>
            ) : (
              <span className="hidden lg:inline font-mono text-muted">none selected</span>
            )}
            <ChevronDown className="h-3.5 w-3.5 text-muted" />
          </button>

          {jobsOpen && (
            <div className="absolute left-2 top-full mt-1.5 max-w-[calc(100vw-1rem)] w-80 lg:left-0 rounded-md border border-border bg-surface p-1.5 shadow-2xl">
              <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted">
                Active Triage Jobs ({jobs.length})
              </div>
              {jobs.length === 0 ? (
                <div className="px-2 py-3 text-xs text-muted">
                  No triage jobs yet. Upload a file in the Triage tab.
                </div>
              ) : (
                <div className="max-h-64 space-y-0.5 overflow-y-auto">
                  {jobs.map((job) => {
                    const selected = activeJob?.jobId === job.jobId;
                    return (
                      <button
                        key={job.jobId}
                        type="button"
                        onClick={() => {
                          onSelectJob(job.jobId);
                          setJobsOpen(false);
                        }}
                        className={`tactical-transition flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs ${
                          selected
                            ? 'bg-subtle text-accent'
                            : 'text-ink hover:bg-subtle/70'
                        }`}
                      >
                        <div className="min-w-0 pr-2">
                          <div className="truncate font-mono font-medium">{job.filename}</div>
                          <div className="truncate text-[11px] text-muted">
                            {job.jobId.slice(0, 8)} | {job.detectedMime}
                          </div>
                        </div>
                        {job.flagCount > 0 && (
                          <span className="shrink-0 rounded bg-accent/20 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                            {job.flagCount} flag
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label="Search workbenches"
          hidden={!onOpenSearch}
          style={!onOpenSearch ? { display: 'none' } : undefined}
          onClick={onOpenSearch}
          className="tactical-transition flex items-center gap-2 rounded border border-border bg-canvas px-2.5 py-1 text-xs text-muted hover:border-accent/50 hover:text-ink"
        >
          <Search className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Search</span>
          <kbd className="hidden lg:inline rounded border border-border bg-surface px-1 py-0.5 font-mono text-[10px] text-muted">
            Ctrl+K
          </kbd>
        </button>

        <button
          type="button"
          aria-label="Toggle terminal"
          aria-expanded={terminalOpen}
          onClick={onToggleTerminal}
          className={`tactical-transition flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium ${
            terminalOpen
              ? 'border-accent/60 bg-accent/15 text-accent'
              : 'border-border bg-canvas text-ink hover:border-accent/50'
          }`}
        >
          <TerminalSquare className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Terminal</span>
          <kbd className="hidden lg:inline rounded border border-border bg-surface px-1 py-0.5 font-mono text-[10px] text-muted">
            Ctrl+`
          </kbd>
        </button>
      </div>
    </header>
  );
}
