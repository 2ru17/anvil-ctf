import { existsSync } from 'node:fs';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import {
  isAllowedHost,
  isAllowedOrigin,
  isLoopbackAddress,
  verifySessionToken,
} from '../security/localhostGuard.js';
import { terminalWorkspace } from '../security/pathContainment.js';
import { getPtyLoadError, getPtyModule, type IPtyProcess } from './ptyLoader.js';

interface ClientTerminalMessage {
  type: 'input' | 'resize' | 'chdir' | 'ping';
  data?: string;
  cols?: number;
  rows?: number;
  jobId?: string | null;
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function rejectUpgrade(socket: Duplex, statusCode: number, reason: string): void {
  socket.end(`HTTP/1.1 ${statusCode} ${reason}\r\nConnection: close\r\n\r\n`);
}

function resolveDefaultShell(): string {
  const candidates = [process.env.SHELL, '/bin/bash', '/bin/zsh', '/bin/sh'].filter(
    (s): s is string => typeof s === 'string' && s.length > 0,
  );
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return '/bin/sh';
}

export function attachTerminalWebSocket(httpServer: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024,
    handleProtocols: (protocols) => protocols.has('anvil-terminal') && 'anvil-terminal' });

  httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    if (parsedUrl.pathname !== '/ws/terminal') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    if (!isAllowedHost(req.headers.host)) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    if (req.headers.origin !== undefined && !isAllowedOrigin(req.headers.origin)) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    const secFetchSite = req.headers['sec-fetch-site'];
    if (typeof secFetchSite === 'string' && secFetchSite.toLowerCase() === 'cross-site') {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    const protocols = req.headers['sec-websocket-protocol']?.split(',').map(value => value.trim());
    const token = req.headers['x-session-token'] ??
      (protocols?.length === 2 && protocols[0] === 'anvil-terminal' ? protocols[1] : undefined);
    if (!verifySessionToken(token)) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, parsedUrl);
    });
  });

  wss.on('connection', (ws: WebSocket, _req: IncomingMessage, parsedUrl: URL) => {
    const requestedJobId = parsedUrl.searchParams.get('jobId');
    let activePty: IPtyProcess | null = null;
    let isClosed = false;

    void (async () => {
      const initialCwd = await terminalWorkspace(requestedJobId);
      if (isClosed) return;

      const ptyModule = getPtyModule();
      if (!ptyModule) {
        sendJson(ws, {
          type: 'ready',
          mode: 'fallback',
          cwd: initialCwd,
          shell: 'safe-exec',
          reason: getPtyLoadError() ?? 'node-pty is not compiled on this host',
        });
        return;
      }

      const shell = resolveDefaultShell();
      try {
        activePty = ptyModule.spawn(shell, [], {
          name: 'xterm-256color',
          cols: 100,
          rows: 24,
          cwd: initialCwd,
          env: {
            ...process.env,
            TERM: 'xterm-256color',
            COLORTERM: 'truecolor',
          },
        });

        sendJson(ws, {
          type: 'ready',
          mode: 'pty',
          cwd: initialCwd,
          shell,
          pid: activePty.pid,
        });

        activePty.onData((data) => {
          sendJson(ws, { type: 'output', data });
        });

        activePty.onExit(({ exitCode, signal }) => {
          sendJson(ws, { type: 'exit', exitCode, signal });
          activePty = null;
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendJson(ws, {
          type: 'ready',
          mode: 'fallback',
          cwd: initialCwd,
          shell: 'safe-exec',
          reason: `PTY spawn failed (${message}); switched to safe-exec fallback.`,
        });
      }
    })().catch(() => ws.close(1011, 'Terminal initialization failed'));

    ws.on('message', (raw, isBinary) => {
      if (isBinary) {
        ws.close(1003, 'Text messages required');
        return;
      }
      let msg: ClientTerminalMessage;
      try {
        msg = JSON.parse(raw.toString('utf8')) as ClientTerminalMessage;
      } catch {
        return;
      }

      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ping') {
        sendJson(ws, { type: 'pong' });
        return;
      }

      if (msg.type === 'input' && typeof msg.data === 'string' && activePty) {
        try {
          activePty.write(msg.data);
        } catch {
          ws.close(1011, 'Terminal input failed');
        }
        return;
      }

      if (msg.type === 'resize' && activePty) {
        const cols = typeof msg.cols === 'number' ? Math.max(20, Math.min(400, Math.floor(msg.cols))) : 80;
        const rows = typeof msg.rows === 'number' ? Math.max(5, Math.min(120, Math.floor(msg.rows))) : 24;
        try {
          activePty.resize(cols, rows);
        } catch {
          // ignore resize races on exiting PTY
        }
        return;
      }

      if (msg.type === 'chdir') {
        if (msg.jobId !== null && typeof msg.jobId !== 'string') return;
        void terminalWorkspace(msg.jobId).then((targetDir) => {
          if (activePty) {
            // Single-quoted literal path contains no shell metacharacters because jobId is strictly [a-zA-Z0-9_-]
            activePty.write(`cd '${targetDir.replace(/'/g, "'\\''")}'\n`);
          }
          sendJson(ws, { type: 'cwd', cwd: targetDir });
        }).catch(() => ws.close(1011, 'Workspace unavailable'));
      }
    });

    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      isClosed = true;
      if (activePty) {
        try {
          activePty.kill();
        } catch {
          // ignore already-exited PTY
        }
        activePty = null;
      }
    });
  });
}
