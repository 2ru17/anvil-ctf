import { FolderOpen, Github, TerminalSquare } from 'lucide-react';
import type { HealthResponse, TriageJob } from '../types/api';

interface StatusBarProps {
  health: HealthResponse | null;
  activeJob: TriageJob | null;
  terminalOpen: boolean;
  terminalMode: 'pty' | 'fallback' | 'connecting' | 'disconnected';
  onToggleTerminal: () => void;
}

export function StatusBar({
  health,
  activeJob,
  terminalOpen,
  terminalMode,
  onToggleTerminal,
}: StatusBarProps) {
  const workspacePath = activeJob ? activeJob.workspacePath : health?.workspaceRoot ?? '/tmp/anvil-triage';

  return (
    <footer className="flex h-7 shrink-0 items-center justify-between border-t border-border bg-surface px-3 text-[11px] text-muted">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex items-center gap-1.5 font-mono">
          <span className="h-2 w-2 rounded-full bg-accent" />
          <span className="text-ink">offline-ready</span>
        </span>
        <span className="hidden items-center gap-1 truncate font-mono sm:flex">
          <FolderOpen className="h-3 w-3 text-muted" />
          <span className="truncate">{workspacePath}</span>
        </span>
      </div>

      <div className="flex items-center gap-3">
        <span className="hidden font-mono sm:inline">
          PTY: {terminalMode === 'pty' ? 'node-pty' : terminalMode}
        </span>
        <button
          type="button"
          onClick={onToggleTerminal}
          className={`tactical-transition flex items-center gap-1.5 rounded px-2 py-0.5 font-mono text-[11px] ${
            terminalOpen
              ? 'bg-accent/15 text-accent'
              : 'text-ink hover:bg-subtle hover:text-accent'
          }`}
        >
          <TerminalSquare className="h-3 w-3" />
          <span>{terminalOpen ? 'Hide Terminal (Ctrl+`)' : 'Open Terminal (Ctrl+`)'}</span>
        </button>
        <a href="https://github.com/2ru17" target="_blank" rel="noopener noreferrer"
          aria-label="2ru17 on GitHub" title="2ru17 on GitHub"
          className="inline-flex h-6 w-6 items-center justify-center rounded hover:text-ink">
          <Github className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      </div>
    </footer>
  );
}
