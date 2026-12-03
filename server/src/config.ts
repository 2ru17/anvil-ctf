import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const parsedPort = Number.parseInt(process.env.ANVIL_SERVER_PORT ?? '4173', 10);
const parsedMaxUploadMb = Number.parseInt(process.env.ANVIL_MAX_UPLOAD_MB ?? '100', 10);
const currentUid = typeof process.getuid === 'function' ? process.getuid() : null;
const defaultTriageRoot =
  currentUid !== null ? `/tmp/anvil-triage-${currentUid}` : '/tmp/anvil-triage';

export const config = {
  host: '127.0.0.1' as const,
  port: Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 4173,
  triageRoot: defaultTriageRoot,
  maxUploadBytes: Math.max(1, Number.isFinite(parsedMaxUploadMb) ? parsedMaxUploadMb : 100) * 1024 * 1024,
  execTimeoutMs: 15_000,
  carveTimeoutMs: 45_000,
  rsaTimeoutMs: 8_000,
  sqliteTimeoutMs: 6_000,
  hashCrackTimeoutMs: 12_000,
  binaryTimeoutMs: 10_000,
  docTimeoutMs: 10_000,
  diskTimeoutMs: 20_000,
  maxExecBufferBytes: 4 * 1024 * 1024,
  maxStoredOutputChars: 131_072,
  rsaScriptPath: path.resolve(__dirname, '../scripts/rsa_attack.py'),
  sqliteScriptPath: path.resolve(__dirname, '../scripts/sqlite_inspect.py'),
  pycScriptPath: path.resolve(__dirname, '../scripts/pyc_disasm.py'),
  officeScriptPath: path.resolve(__dirname, '../scripts/office_inspect.py'),
  miniWordlistPath: path.resolve(__dirname, '../data/ctf-mini-wordlist.txt'),
  clientPublicCyberchefHtml: path.resolve(__dirname, '../../client/public/cyberchef/CyberChef.html'),
  clientDistCyberchefHtml: path.resolve(__dirname, '../../client/dist/cyberchef/CyberChef.html'),
  clientDistDir: path.resolve(__dirname, '../../client/dist'),
};

export function isCyberChefInstalled(): boolean {
  return (
    fs.existsSync(config.clientPublicCyberchefHtml) ||
    fs.existsSync(config.clientDistCyberchefHtml)
  );
}
