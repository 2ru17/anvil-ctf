import { useCallback, useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { FolderSync, RefreshCw, TerminalSquare, Trash2, X } from 'lucide-react';
import {
  bootstrapSession,
  execFallbackTerminalCommand,
  getSessionToken,
  runKnowledgeRecipe,
} from '../lib/apiClient';

export interface KnowledgeRunRequest {
  jobId: string;
  recipe: string;
  text: string;
}

interface TerminalDrawerProps {
  open: boolean;
  onClose: () => void;
  activeJobId: string | null;
  activeJobWorkspace: string | null;
  chdirRequest?: { jobId: string; seq: number } | null;
  commandRequest?: { command: string; seq: number } | null;
  knowledgeRun: KnowledgeRunRequest | null;
  onKnowledgeRunFinished: () => void;
  onModeChange: (mode: 'pty' | 'fallback' | 'connecting' | 'disconnected') => void;
  reconnectRequest?: number;
  onDiagnosticChange?: (msg: string) => void;
}

interface WsReadyPayload {
  type: 'ready' | 'output' | 'exit' | 'cwd' | 'pong';
  mode?: 'pty' | 'fallback';
  cwd?: string;
  shell?: string;
  reason?: string;
  data?: string;
  exitCode?: number;
}

export function TerminalDrawer({
  open,
  onClose,
  activeJobId,
  activeJobWorkspace,
  chdirRequest,
  commandRequest,
  knowledgeRun,
  onKnowledgeRunFinished,
  onModeChange,
  reconnectRequest = 0,
  onDiagnosticChange,
}: TerminalDrawerProps) {
  const [activated, setActivated] = useState(false);
  const [heightPx, setHeightPx] = useState(280);
  const [mode, setMode] = useState<'pty' | 'fallback' | 'connecting' | 'disconnected'>('connecting');
  const [currentCwd, setCurrentCwd] = useState<string>('/tmp/anvil-triage');
  const [reconnectTick, setReconnectTick] = useState(0);

  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const modeRef = useRef(mode);
  const cwdRef = useRef(currentCwd);
  const activeJobIdRef = useRef(activeJobId);
  const activeJobWorkspaceRef = useRef(activeJobWorkspace);
  const fallbackBufferRef = useRef('');
  const fallbackHistoryRef = useRef<string[]>([]);
  const fallbackHistoryIdxRef = useRef<number>(-1);
  const fallbackRunningRef = useRef(false);
  const lastHandledCommandSeqRef = useRef<number>(0);
  const pendingCommandRef = useRef<string | null>(null);

  modeRef.current = mode;
  cwdRef.current = currentCwd;
  activeJobIdRef.current = activeJobId;
  activeJobWorkspaceRef.current = activeJobWorkspace;

  useEffect(() => {
    if (!open) return;
    setActivated(true);
    const opener = document.activeElement;
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!reconnectRequest) return;
    setActivated(true);
    setReconnectTick((n) => n + 1);
  }, [reconnectRequest]);

  const deliverTerminalCommand = useCallback((cmd: string) => {
    const term = termRef.current;
    const ws = wsRef.current;
    if (modeRef.current === 'pty' && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'input', data: cmd }));
      term?.focus();
      return true;
    }
    if (modeRef.current === 'fallback' && term) {
      while (fallbackBufferRef.current.length > 0) {
        fallbackBufferRef.current = fallbackBufferRef.current.slice(0, -1);
        term.write('\b \b');
      }
      fallbackBufferRef.current = cmd;
      term.write(cmd);
      term.focus();
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    if (!commandRequest || commandRequest.seq === lastHandledCommandSeqRef.current) return;
    lastHandledCommandSeqRef.current = commandRequest.seq;
    setActivated(true);
    if (!deliverTerminalCommand(commandRequest.command)) {
      pendingCommandRef.current = commandRequest.command;
    }
  }, [commandRequest, deliverTerminalCommand]);

  const updateMode = useCallback(
    (nextMode: 'pty' | 'fallback' | 'connecting' | 'disconnected', diagnostic?: string) => {
      setMode(nextMode);
      onModeChange(nextMode);
      if (diagnostic !== undefined) {
        onDiagnosticChange?.(diagnostic);
      }
    },
    [onModeChange, onDiagnosticChange],
  );

  const writeFallbackPrompt = useCallback((term: Terminal, cwdLabel: string) => {
    const shortCwd = cwdLabel.replace(/^\/tmp\/anvil-triage(?:-\d+)?\/?/, 'triage/');
    term.write(`\r\n\x1b[32manvil\x1b[0m:\x1b[36m${shortCwd || 'triage'}\x1b[0m$ `);
  }, []);

  const runFallbackCommand = useCallback(
    async (term: Terminal, rawCmd: string) => {
      const cmd = rawCmd.trim();
      if (!cmd) {
        writeFallbackPrompt(term, cwdRef.current);
        return;
      }

      if (cmd === 'clear') {
        term.clear();
        writeFallbackPrompt(term, cwdRef.current);
        return;
      }

      fallbackHistoryRef.current.unshift(cmd);
      if (fallbackHistoryRef.current.length > 50) {
        fallbackHistoryRef.current.pop();
      }
      fallbackHistoryIdxRef.current = -1;
      fallbackRunningRef.current = true;

      try {
        const res = await execFallbackTerminalCommand(cmd, activeJobIdRef.current);
        setCurrentCwd(res.cwd);
        if (res.stdout) {
          term.write(`\r\n${res.stdout.replace(/\r?\n/g, '\r\n')}`);
        }
        if (res.stderr) {
          term.write(`\r\n\x1b[33m${res.stderr.replace(/\r?\n/g, '\r\n')}\x1b[0m`);
        }
        writeFallbackPrompt(term, res.cwd);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        term.write(`\r\n\x1b[31mError: ${msg}\x1b[0m`);
        writeFallbackPrompt(term, cwdRef.current);
      } finally {
        fallbackRunningRef.current = false;
      }
    },
    [writeFallbackPrompt],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!activated || !container) return;

    const term = new Terminal({
      cursorBlink: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      fontSize: 13,
      fontFamily:
        'JetBrains Mono, Fira Code, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      theme: {
        background: '#0D1117',
        foreground: '#E6EDF3',
        cursor: '#4ADE80',
        cursorAccent: '#0D1117',
        selectionBackground: '#2B3442',
        black: '#0D1117',
        green: '#4ADE80',
        brightGreen: '#86EFAC',
        cyan: '#38BDF8',
        yellow: '#FBBF24',
        red: '#F87171',
      },
      convertEol: false,
      scrollback: 3000,
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.attachCustomKeyEventHandler((event) => {
      if (event.key === 'Tab' && event.shiftKey) {
        if (event.type === 'keydown') {
          event.preventDefault();
          closeButtonRef.current?.focus();
        }
        return false;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') return false;
      return !(event.ctrlKey && event.code === 'Backquote');
    });
    term.open(container);
    fitAddon.fit();

    termRef.current = term;
    fitRef.current = fitAddon;

    const dataDisposable = term.onData((data) => {
      if (modeRef.current === 'pty') {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data }));
        }
        return;
      }

      if (modeRef.current !== 'fallback' || fallbackRunningRef.current) {
        return;
      }

      if (data === '\r') {
        const cmd = fallbackBufferRef.current;
        fallbackBufferRef.current = '';
        void runFallbackCommand(term, cmd);
      } else if (data === '\u007f' || data === '\b') {
        if (fallbackBufferRef.current.length > 0) {
          fallbackBufferRef.current = fallbackBufferRef.current.slice(0, -1);
          term.write('\b \b');
        }
      } else if (data === '\u0003') {
        fallbackBufferRef.current = '';
        term.write('^C');
        writeFallbackPrompt(term, cwdRef.current);
      } else if (data === '\x1b[A') {
        const nextIdx = Math.min(
          fallbackHistoryRef.current.length - 1,
          fallbackHistoryIdxRef.current + 1,
        );
        const entry = fallbackHistoryRef.current[nextIdx];
        if (entry !== undefined) {
          while (fallbackBufferRef.current.length > 0) {
            fallbackBufferRef.current = fallbackBufferRef.current.slice(0, -1);
            term.write('\b \b');
          }
          fallbackHistoryIdxRef.current = nextIdx;
          fallbackBufferRef.current = entry;
          term.write(entry);
        }
      } else if (data >= ' ') {
        fallbackBufferRef.current += data;
        term.write(data);
      }
    });

    const resizeObserver = new ResizeObserver(() => {
      if (!fitRef.current || !termRef.current) return;
      try {
        fitRef.current.fit();
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN && modeRef.current === 'pty') {
          ws.send(
            JSON.stringify({
              type: 'resize',
              cols: termRef.current.cols,
              rows: termRef.current.rows,
            }),
          );
        }
      } catch {
        // ignore resize before visible mount
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      dataDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [activated, runFallbackCommand, writeFallbackPrompt]);

  useEffect(() => {
    if (!activated || !knowledgeRun || !termRef.current) return;
    const term = termRef.current;
    // Tool output is evidence. Remove terminal controls before displaying it in xterm.
    function plainOutput(value: string) {
      return value.replace(/[^\P{Cc}\t\n]/gu, '').replaceAll('\n', '\r\n');
    }
    term.writeln(`\r\n[Knowledge Hub · ${knowledgeRun.jobId}] ${knowledgeRun.text}`);
    void runKnowledgeRecipe(knowledgeRun.recipe, knowledgeRun.jobId).then((result) => {
      for (const output of [result.stdout, result.stderr]) {
        if (output) term.writeln(plainOutput(output));
      }
      term.writeln(`[${result.status.replace('_', ' ')}${result.truncated ? ', output truncated' : ''}]`);
    }).catch((error: unknown) => {
      term.writeln(`[Knowledge command failed] ${plainOutput(error instanceof Error ? error.message : String(error))}`);
    }).finally(() => {
      if (modeRef.current === 'fallback' && !fallbackRunningRef.current && !fallbackBufferRef.current) {
        writeFallbackPrompt(term, cwdRef.current);
      }
      onKnowledgeRunFinished();
    });
  }, [activated, knowledgeRun, onKnowledgeRunFinished, writeFallbackPrompt]);

  useEffect(() => {
    if (!activated) return;
    let cancelled = false;
    let socket: WebSocket | null = null;
    let stallTimer: number | null = window.setTimeout(() => {
      if (!cancelled && modeRef.current === 'connecting') {
        onDiagnosticChange?.('WebSocket handshake stalled (>5s). Click to reconnect.');
      }
    }, 5000);

    const clearStallTimer = () => {
      if (stallTimer !== null) {
        window.clearTimeout(stallTimer);
        stallTimer = null;
      }
    };

    async function connect() {
      updateMode('connecting', 'Establishing terminal WebSocket session...');
      const token =
        reconnectTick > 0
          ? (await bootstrapSession(true)).sessionToken
          : await getSessionToken();
      if (cancelled) return;

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const params = new URLSearchParams();
      if (activeJobIdRef.current) {
        params.set('jobId', activeJobIdRef.current);
      }

      const wsUrl = `${proto}//${window.location.host}/ws/terminal?${params.toString()}`;
      socket = new WebSocket(wsUrl, ['anvil-terminal', token]);
      wsRef.current = socket;

      socket.onmessage = (event) => {
        const term = termRef.current;
        if (!term) return;

        let msg: WsReadyPayload;
        try {
          msg = JSON.parse(String(event.data)) as WsReadyPayload;
        } catch {
          return;
        }

        if (msg.type === 'ready') {
          clearStallTimer();
          const readyMode = msg.mode === 'pty' ? 'pty' : 'fallback';
          updateMode(
            readyMode,
            readyMode === 'pty'
              ? 'node-pty interactive shell active.'
              : msg.reason
                ? `Safe-exec fallback active: ${msg.reason}`
                : 'Safe-exec fallback active.',
          );
          if (msg.cwd) {
            setCurrentCwd(msg.cwd);
          }

          if (readyMode === 'pty') {
            fitRef.current?.fit();
            socket?.send(
              JSON.stringify({
                type: 'resize',
                cols: term.cols,
                rows: term.rows,
              }),
            );
          } else {
            term.writeln(
              '\x1b[33m[safe-exec fallback mode]\x1b[0m node-pty unavailable; whitelisted read-only/triage tools active.',
            );
            if (msg.reason) {
              term.writeln(`\x1b[90mReason: ${msg.reason}\x1b[0m`);
            }
            term.writeln('Type "help" for available commands.');
            writeFallbackPrompt(term, msg.cwd ?? '/tmp/anvil-triage');
          }
          if (pendingCommandRef.current) {
            const cmd = pendingCommandRef.current;
            pendingCommandRef.current = null;
            window.setTimeout(() => {
              deliverTerminalCommand(cmd);
            }, 80);
          }
          return;
        }

        if (msg.type === 'output' && typeof msg.data === 'string') {
          term.write(msg.data);
          return;
        }

        if (msg.type === 'cwd' && msg.cwd) {
          setCurrentCwd(msg.cwd);
          return;
        }

        if (msg.type === 'exit') {
          clearStallTimer();
          term.writeln(`\r\n\x1b[33m[shell exited (${msg.exitCode ?? 0}) - click Reconnect]\x1b[0m`);
          updateMode('disconnected', `Shell exited (${msg.exitCode ?? 0}). Click to reconnect.`);
        }
      };

      socket.onclose = () => {
        clearStallTimer();
        if (!cancelled && wsRef.current === socket) {
          updateMode('disconnected', 'Terminal WebSocket disconnected. Click to reconnect.');
        }
      };

      socket.onerror = () => {
        clearStallTimer();
        if (!cancelled) {
          updateMode('disconnected', 'Terminal WebSocket connection error. Click to reconnect.');
        }
      };
    }

    void connect().catch(() => {
      clearStallTimer();
      if (!cancelled) {
        updateMode('disconnected', 'Failed to establish terminal session. Click to reconnect.');
      }
    });

    return () => {
      cancelled = true;
      clearStallTimer();
      if (socket) {
        socket.close();
      }
      if (wsRef.current === socket) {
        wsRef.current = null;
      }
    };
  }, [activated, reconnectTick, updateMode, onDiagnosticChange, writeFallbackPrompt]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      fitRef.current?.fit();
      termRef.current?.focus();
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN && termRef.current && modeRef.current === 'pty') {
        ws.send(
          JSON.stringify({
            type: 'resize',
            cols: termRef.current.cols,
            rows: termRef.current.rows,
          }),
        );
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [open, heightPx, activated]);

  useEffect(() => {
    if (!chdirRequest) return;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'chdir', jobId: chdirRequest.jobId }));
    } else {
      setCurrentCwd(activeJobWorkspaceRef.current ?? `/tmp/anvil-triage/${chdirRequest.jobId}`);
    }
    const timer = window.setTimeout(() => {
      fitRef.current?.fit();
      termRef.current?.focus();
    }, 100);
    return () => window.clearTimeout(timer);
  }, [chdirRequest]);

  function handleSyncJobDir() {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'chdir', jobId: activeJobId }));
    } else if (activeJobWorkspace) {
      setCurrentCwd(activeJobWorkspace);
    }
    termRef.current?.focus();
  }

  function handleDragResize(startEvent: React.MouseEvent) {
    startEvent.preventDefault();
    const startY = startEvent.clientY;
    const startHeight = heightPx;
    const maxHeight = Math.max(240, Math.floor(window.innerHeight * 0.78));

    function onMove(moveEvent: MouseEvent) {
      const delta = startY - moveEvent.clientY;
      setHeightPx(Math.min(maxHeight, Math.max(180, startHeight + delta)));
    }

    function onUp() {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    }

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  return (
    <section
      aria-label="Interactive triage terminal drawer"
      style={{ height: open ? `${heightPx}px` : '0px' }}
      className={`tactical-transition relative flex max-h-[70dvh] shrink-0 flex-col overflow-hidden border-border bg-canvas ${
        open ? 'border-t' : 'invisible border-t-0'
      }`}
    >
      <div
        onMouseDown={handleDragResize}
        title="Drag to resize terminal"
        className="shrink-0 h-1.5 w-full cursor-ns-resize bg-border/50 hover:bg-accent/60"
      />

      <div className="flex h-8 shrink-0 items-center justify-between border-b border-border bg-surface px-3">
        <div className="flex min-w-0 items-center gap-2.5 text-xs">
          <TerminalSquare className="h-3.5 w-3.5 text-accent" />
          <span className="font-semibold text-ink">Triage Shell</span>
          <span
            className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
              mode === 'pty'
                ? 'bg-accent/15 text-accent'
                : mode === 'fallback'
                  ? 'bg-amber-500/15 text-amber-300'
                  : 'bg-subtle text-muted'
            }`}
          >
            {mode === 'pty'
              ? 'node-pty'
              : mode === 'fallback'
                ? 'safe-exec fallback'
                : mode}
          </span>
          <span className="hidden truncate font-mono text-[11px] text-muted md:inline">
            {currentCwd}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleSyncJobDir}
            aria-label="Sync job directory"
            title="Change shell directory to active triage job folder"
            className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-ink hover:border-accent/50 hover:text-accent"
          >
            <FolderSync className="h-3 w-3" />
            <span className="hidden sm:inline">Sync Job Dir</span>
          </button>

          <button
            type="button"
            aria-label="Clear terminal"
            onClick={() => termRef.current?.clear()}
            className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-muted hover:text-ink"
          >
            <Trash2 className="h-3 w-3" />
            <span className="hidden sm:inline">Clear</span>
          </button>

          <button
            type="button"
            aria-label="Reconnect terminal"
            onClick={() => setReconnectTick((n) => n + 1)}
            className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-muted hover:text-ink"
          >
            <RefreshCw className="h-3 w-3" />
            <span className="hidden sm:inline">Reconnect</span>
          </button>

          <button
            type="button"
            ref={closeButtonRef}
            onClick={onClose}
            aria-label="Close terminal drawer"
            className="rounded p-1 text-muted hover:bg-subtle hover:text-ink"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className="min-h-0 w-full flex-1 px-2 py-1"
      />
    </section>
  );
}
