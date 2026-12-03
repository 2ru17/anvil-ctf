import { FolderOpen, Github, TerminalSquare } from 'lucide-react';
import type { HealthResponse, TriageJob } from '../types/api';

interface StatusBarProps {
  health: HealthResponse | null;
  activeJob: TriageJob | null;
  terminalOpen: boolean;
  terminalMode: 'pty' | 'fallback' | 'connecting' | 'disconnected';
  terminalDiagnostic?: string;
  onToggleTerminal: () => void;
  onReconnectTerminal?: () => void;
}

export function StatusBar({
  health,
  activeJob,
  terminalOpen,
  terminalMode,
  terminalDiagnostic,
  onToggleTerminal,
  onReconnectTerminal,
}: StatusBarProps) {
  const workspacePath = activeJob ? activeJob.workspacePath : health?.workspaceRoot ?? '/tmp/anvil-triage';
  const statusDotClass =
    terminalMode === 'pty' || terminalMode === 'fallback'
      ? 'bg-accent'
      : terminalMode === 'connecting'
        ? 'bg-amber-400'
        : 'bg-red-400';
  const diagnosticText =
    terminalDiagnostic ||
    (terminalMode === 'pty'
      ? 'node-pty interactive shell active.'
      : terminalMode === 'fallback'
        ? 'Safe-exec fallback terminal active.'
        : terminalMode === 'connecting'
          ? 'Terminal connecting or dormant. Click to reconnect.'
          : 'Terminal disconnected. Click to reconnect.');
  const tooltipText = `${diagnosticText} Click to reconnect.`;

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
        <div className="group relative hidden sm:block">
          <button
            type="button"
            onClick={onReconnectTerminal}
            title={tooltipText}
            aria-label={`PTY status: ${terminalMode}. ${tooltipText}`}
            className="tactical-transition flex items-center gap-1.5 rounded border border-transparent px-1.5 py-0.5 font-mono text-[11px] hover:border-border hover:bg-subtle hover:text-ink"
          >
            <span className={`h-1.5 w-1.5 rounded-full ${statusDotClass}`} />
            <span>PTY: {terminalMode === 'pty' ? 'node-pty' : terminalMode}</span>
          </button>
          <div
            role="tooltip"
            className="pointer-events-none invisible absolute bottom-full right-0 z-50 mb-1.5 w-64 rounded border border-border bg-surface p-2 text-[11px] leading-snug text-ink shadow-lg opacity-0 transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
          >
            <div className="font-mono text-accent">
              PTY: {terminalMode === 'pty' ? 'node-pty' : terminalMode}
            </div>
            <div className="mt-0.5 text-muted">{diagnosticText}</div>
            <div className="mt-1 font-mono text-[10px] text-ink/80">Click to reconnect</div>
          </div>
        </div>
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
