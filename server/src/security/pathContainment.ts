import { constants, type Stats } from 'node:fs';
import fs, { type FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../errors.js';

const JOB_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

export function isValidJobId(jobId: string | undefined): jobId is string {
  return typeof jobId === 'string' && JOB_ID_RE.test(jobId);
}

export function assertValidJobId(jobId: string | undefined): string {
  if (!isValidJobId(jobId)) {
    throw new BadRequestError('Invalid jobId format');
  }
  return jobId;
}

export function sanitizeFilename(rawName: string | undefined): string {
  const base = path.basename((rawName ?? '').replace(/\\/g, '/'));
  let cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_');
  cleaned = cleaned.replace(/^[.-]+/, '');
  if (!cleaned) {
    cleaned = 'upload.bin';
  }
  if (cleaned.length > 120) {
    const ext = path.extname(cleaned).slice(0, 16);
    const stem = cleaned.slice(0, 120 - ext.length);
    cleaned = `${stem}${ext}`;
  }
  return cleaned;
}

export async function ensureTriageRoot(): Promise<string> {
  const expectedUid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  try {
    await fs.mkdir(config.triageRoot, { recursive: true, mode: 0o700 });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    throw new ForbiddenError(
      `Cannot prepare triage root ${config.triageRoot} (${code ?? 'fs error'}). ` +
        `Remove or fix ownership (for example: sudo rm -rf ${config.triageRoot}) and run anvil-ctf as your regular user (never with sudo).`,
    );
  }
  const root = await fs.lstat(config.triageRoot);
  const wrongType = root.isSymbolicLink() || !root.isDirectory();
  const wrongOwner = expectedUid !== undefined && root.uid !== expectedUid;
  const tooPermissive = (root.mode & 0o077) !== 0;

  if (wrongType || wrongOwner || tooPermissive) {
    const reasons: string[] = [];
    if (wrongType) reasons.push('not a regular directory');
    if (wrongOwner) reasons.push(`owned by uid ${root.uid}, expected uid ${expectedUid}`);
    if (tooPermissive) reasons.push(`mode 0${(root.mode & 0o777).toString(8)} must be 0700`);
    const fixHint = wrongOwner || wrongType
      ? `sudo rm -rf ${config.triageRoot}`
      : `chmod 700 ${config.triageRoot}`;
    throw new ForbiddenError(
      `Triage root ${config.triageRoot} failed ownership/permission check (${reasons.join('; ')}). ` +
        `Run "${fixHint}" and restart as your regular user (never run npm with sudo).`,
    );
  }
  return config.triageRoot;
}

export function getJobDir(jobId: string): string {
  assertValidJobId(jobId);
  return path.resolve(config.triageRoot, jobId);
}

export async function resolveContainedJobPath(
  jobId: string,
  relativeSubpath: string,
  options: { requireExisting?: boolean } = {},
): Promise<{ jobRoot: string; targetPath: string; normalizedRelative: string }> {
  assertValidJobId(jobId);

  if (!relativeSubpath || relativeSubpath.includes('\0')) {
    throw new BadRequestError('Invalid file path');
  }

  const decoded = relativeSubpath;
  if (path.isAbsolute(decoded) || decoded.split('/').includes('..')) {
    throw new BadRequestError('Invalid file path');
  }

  const triageRealRoot = await ensureTriageRoot();
  const rawJobDir = path.resolve(triageRealRoot, jobId);

  let jobRoot: string;
  try {
    jobRoot = await fs.realpath(rawJobDir);
  } catch {
    throw new BadRequestError('Job directory does not exist');
  }

  if (jobRoot !== rawJobDir) {
    throw new ForbiddenError('Job root escaped triage directory');
  }

  const candidatePath = path.resolve(jobRoot, decoded);
  if (candidatePath === jobRoot || !candidatePath.startsWith(`${jobRoot}${path.sep}`)) {
    throw new ForbiddenError('Path traversal outside job directory is forbidden');
  }

  if (options.requireExisting) {
    const realTarget = await fs.realpath(candidatePath);
    if (realTarget !== candidatePath) {
      throw new ForbiddenError('Symlink traversal outside job directory is forbidden');
    }
    const stat = await fs.stat(realTarget);
    if (stat.isFile() && stat.nlink !== 1) {
      throw new ForbiddenError('Linked files are not available as job artifacts');
    }
    return {
      jobRoot,
      targetPath: realTarget,
      normalizedRelative: path.relative(jobRoot, realTarget).split(path.sep).join('/'),
    };
  }

  return {
    jobRoot,
    targetPath: candidatePath,
    normalizedRelative: path.relative(jobRoot, candidatePath).split(path.sep).join('/'),
  };
}

export type TerminalDirTarget = 'input' | 'extracted' | 'root' | 'home';

export async function terminalWorkspace(jobId: unknown): Promise<string> {
  const root = await ensureTriageRoot();
  if (jobId === null || jobId === undefined) return root;
  const candidate = path.join(root, assertValidJobId(typeof jobId === 'string' ? jobId : undefined));
  const directory = await fs.lstat(candidate).catch(() => undefined);
  if (!directory?.isDirectory()) throw new BadRequestError('Job directory is unavailable');
  return candidate;
}

export async function resolveTerminalDir(
  jobId: unknown,
  target: TerminalDirTarget = 'input',
): Promise<{ cwd: string; target: TerminalDirTarget }> {
  if (target === 'home') {
    const home = os.homedir();
    const stat = home ? await fs.lstat(home).catch(() => undefined) : undefined;
    if (stat?.isDirectory() && !stat.isSymbolicLink()) {
      return { cwd: home, target: 'home' };
    }
    const fallbackRoot = await ensureTriageRoot();
    return { cwd: fallbackRoot, target: 'root' };
  }

  const root = await ensureTriageRoot();
  if (jobId === null || jobId === undefined || jobId === '') {
    return { cwd: root, target: 'root' };
  }

  const validJobId = assertValidJobId(typeof jobId === 'string' ? jobId : undefined);
  const jobDir = path.join(root, validJobId);
  const jobStat = await fs.lstat(jobDir).catch(() => undefined);
  if (!jobStat || jobStat.isSymbolicLink() || !jobStat.isDirectory()) {
    throw new BadRequestError('Job directory is unavailable');
  }
  const realJobDir = await fs.realpath(jobDir).catch(() => '');
  if (realJobDir !== jobDir) {
    throw new ForbiddenError('Job root escaped triage directory');
  }

  if (target === 'root') {
    return { cwd: jobDir, target: 'root' };
  }

  if (target === 'input') {
    const inputDir = path.join(jobDir, 'input');
    const inputStat = await fs.lstat(inputDir).catch(() => undefined);
    if (inputStat && !inputStat.isSymbolicLink() && inputStat.isDirectory()) {
      const realInput = await fs.realpath(inputDir).catch(() => '');
      if (realInput === inputDir) {
        return { cwd: inputDir, target: 'input' };
      }
    }
    return { cwd: jobDir, target: 'root' };
  }

  // target === 'extracted'
  const extractedDir = path.join(jobDir, 'extracted');
  let extStat = await fs.lstat(extractedDir).catch(() => undefined);
  if (!extStat) {
    await fs.mkdir(extractedDir, { mode: 0o700 });
    extStat = await fs.lstat(extractedDir).catch(() => undefined);
  }
  if (!extStat || extStat.isSymbolicLink() || !extStat.isDirectory()) {
    throw new ForbiddenError('Invalid extracted directory');
  }
  const realExt = await fs.realpath(extractedDir).catch(() => '');
  if (realExt !== extractedDir) {
    throw new ForbiddenError('Extracted directory escaped job root');
  }
  return { cwd: extractedDir, target: 'extracted' };
}

export async function openVerifiedJobFile(
  jobId: string,
  relativePath: string,
): Promise<{
  file: FileHandle;
  stat: Stats;
  jobRoot: string;
  targetPath: string;
  normalizedRelative: string;
}> {
  const { jobRoot, targetPath, normalizedRelative } = await resolveContainedJobPath(jobId, relativePath, {
    requireExisting: true,
  });

  if (
    !normalizedRelative.startsWith('input/') &&
    !normalizedRelative.startsWith('extracted/')
  ) {
    throw new ForbiddenError('File reads are restricted to input/ and extracted/ directories');
  }

  const file = await fs.open(targetPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const openedPath = await fs.realpath(`/proc/self/fd/${file.fd}`);
    const stat = await file.stat();
    if (openedPath !== targetPath || stat.nlink !== 1) {
      throw new ForbiddenError('Artifact path changed before read');
    }
    if (!stat.isFile()) {
      throw new NotFoundError('Artifact file', normalizedRelative);
    }
    return { file, stat, jobRoot, targetPath, normalizedRelative };
  } catch (err) {
    await file.close().catch(() => undefined);
    throw err;
  }
}

export async function resolveVerifiedInputOrExtracted(
  jobId: string,
  relativePath: string,
): Promise<{
  jobRoot: string;
  targetPath: string;
  normalizedRelative: string;
  stat: Stats;
}> {
  const { file, stat, jobRoot, targetPath, normalizedRelative } = await openVerifiedJobFile(
    jobId,
    relativePath,
  );
  await file.close();
  return { jobRoot, targetPath, normalizedRelative, stat };
}
