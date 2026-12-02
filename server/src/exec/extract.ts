import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { ForbiddenError } from '../errors.js';
import { resolveContainedJobPath, sanitizeFilename } from '../security/pathContainment.js';
import { safeExecFile } from './safeExec.js';

export async function extractionRoot(jobId: string): Promise<string> {
  const { targetPath } = await resolveContainedJobPath(jobId, 'extracted');
  await fs.mkdir(targetPath, { recursive: true, mode: 0o700 });
  if (!(await fs.lstat(targetPath)).isDirectory()) {
    throw new ForbiddenError('Invalid extraction directory');
  }
  return targetPath;
}

async function keepRegularFiles(dir: string): Promise<void> {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const child = path.join(dir, entry.name);
    if (entry.isDirectory()) await keepRegularFiles(child);
    else if (!entry.isFile()) await fs.unlink(child);
  }
}

export async function extractArtifacts(
  jobId: string,
  sourceRelative: string,
  binary: '7z' | 'unrar' | 'binwalk' | 'binwalk3' | 'tshark',
  makeArgs: (input: string, output: string) => string[],
) {
  const source = await resolveContainedJobPath(jobId, sourceRelative, { requireExisting: true });
  if (!/^(input|extracted)\//.test(source.normalizedRelative) || !(await fs.stat(source.targetPath)).isFile()) {
    throw new ForbiddenError('Expected a regular file in the job input or artifacts');
  }
  const root = await extractionRoot(jobId);
  // Stage outside the downloadable tree until the child and its descendants have exited.
  const staging = await fs.mkdtemp(path.join(source.jobRoot, '.extract-'));
  const dest = path.join(root, `${binary}-${path.basename(staging).slice(-6)}`);
  const input = `/input/${sanitizeFilename(path.basename(source.targetPath))}`;
  try {
    const result = await safeExecFile('bwrap', [
      '--unshare-all', '--die-with-parent', '--new-session', '--clearenv',
      '--setenv', 'PATH', '/usr/local/bin:/usr/bin:/bin', '--setenv', 'HOME', '/tmp',
      '--setenv', 'LC_ALL', 'C.UTF-8',
      '--ro-bind', '/usr', '/usr', '--ro-bind', '/bin', '/bin',
      '--ro-bind', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
      '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
      '--ro-bind', source.targetPath, input, '--bind', staging, '/output',
      '--chdir', '/output', '--', binary, ...makeArgs(input, '/output'),
    ], { timeoutMs: config.carveTimeoutMs });
    if (result.status !== 'ok') return { result, directory: null };
    await keepRegularFiles(staging);
    await fs.rename(staging, dest);
    return { result, directory: dest };
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}
