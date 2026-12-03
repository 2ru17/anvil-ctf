#!/usr/bin/env node
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';

const TARGET_HOST = '127.0.0.1';
const API_PORT = Number.parseInt(process.env.ANVIL_SERVER_PORT ?? '4173', 10) || 4173;
const UI_PORT = Number.parseInt(process.env.ANVIL_UI_PORT ?? '5173', 10) || 5173;
const ENABLE_BRIDGE = process.env.ANVIL_DOCKER_BRIDGE === '1';

function isPrivateIpv4(address) {
  return (
    /^10\./.test(address) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(address) ||
    /^192\.168\./.test(address)
  );
}

function getContainerBridgeIpv4s() {
  const interfaces = os.networkInterfaces();
  const nonLoopbackNames = Object.keys(interfaces).filter((name) => name !== 'lo');
  // Only bridge when running in an isolated container network namespace (e.g., single eth0 bridge),
  // never bind LAN interfaces if the user runs with --network=host.
  if (nonLoopbackNames.length !== 1 || nonLoopbackNames[0] !== 'eth0') {
    return [];
  }
  const seen = new Set();
  for (const info of interfaces.eth0 ?? []) {
    if (info.family === 'IPv4' && !info.internal && isPrivateIpv4(info.address)) {
      seen.add(info.address);
    }
  }
  return Array.from(seen);
}

function waitForBackend(port, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const sock = net.connect({ host: TARGET_HOST, port });
      sock.once('connect', () => {
        sock.destroy();
        resolve();
      });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for backend on ${TARGET_HOST}:${port}`));
          return;
        }
        setTimeout(attempt, 150);
      });
    };
    attempt();
  });
}

function startTcpRelay(listenHost, listenPort, targetPort) {
  return new Promise((resolve, reject) => {
    const relay = net.createServer((clientSocket) => {
      const upstream = net.connect({ host: TARGET_HOST, port: targetPort });
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);

      const closeBoth = () => {
        clientSocket.destroy();
        upstream.destroy();
      };
      clientSocket.on('error', closeBoth);
      upstream.on('error', closeBoth);
      clientSocket.on('close', () => upstream.destroy());
      upstream.on('close', () => clientSocket.destroy());
    });

    relay.once('error', reject);
    relay.listen(listenPort, listenHost, () => {
      relay.removeListener('error', reject);
      resolve(relay);
    });
  });
}

async function main() {
  // Server still binds strictly to 127.0.0.1 and enforces Host, Origin, and X-Session-Token.
  const backend = spawn(process.execPath, ['server/dist/index.js'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      ANVIL_SERVER_PORT: String(API_PORT),
    },
  });

  const relays = [];
  let shuttingDown = false;

  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const relay of relays) {
      relay.close();
    }
    if (!backend.killed) {
      backend.kill(signal);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  backend.once('exit', (code, signal) => {
    for (const relay of relays) {
      relay.close();
    }
    if (signal) {
      process.exit(1);
    }
    process.exit(code ?? 0);
  });

  await waitForBackend(API_PORT);

  if (UI_PORT !== API_PORT) {
    relays.push(await startTcpRelay(TARGET_HOST, UI_PORT, API_PORT));
  }

  if (ENABLE_BRIDGE) {
    const privateIps = getContainerBridgeIpv4s();
    for (const ip of privateIps) {
      relays.push(await startTcpRelay(ip, API_PORT, API_PORT));
      if (UI_PORT !== API_PORT) {
        relays.push(await startTcpRelay(ip, UI_PORT, API_PORT));
      }
    }
    if (privateIps.length > 0) {
      console.log(
        `[anvil-ctf/docker] Localhost bridge active on ${privateIps.join(', ')} (ports ${UI_PORT}, ${API_PORT}) -> ${TARGET_HOST}:${API_PORT}. ` +
          `Expose with: docker run --rm -p 127.0.0.1:${UI_PORT}:${UI_PORT} -p 127.0.0.1:${API_PORT}:${API_PORT} anvil-ctf`,
      );
    }
  }
}

main().catch((err) => {
  console.error('[anvil-ctf/docker] Startup error:', err);
  process.exit(1);
});
