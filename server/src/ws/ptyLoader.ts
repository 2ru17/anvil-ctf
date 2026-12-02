export interface PtyDisposable {
  dispose(): void;
}

export interface IPtyProcess {
  pid: number;
  cols: number;
  rows: number;
  process: string;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(listener: (data: string) => void): PtyDisposable;
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): PtyDisposable;
}

export interface PtySpawnOptions {
  name?: string;
  cols?: number;
  rows?: number;
  cwd?: string;
  env?: Record<string, string | undefined>;
}

export interface PtyModule {
  spawn(file: string, args: string[], options: PtySpawnOptions): IPtyProcess;
}

let loadedPty: PtyModule | null = null;
let loadAttempted = false;
let loadErrorMessage: string | null = null;

export async function loadPtyModule(): Promise<PtyModule | null> {
  if (loadAttempted) {
    return loadedPty;
  }
  loadAttempted = true;

  try {
    // Dynamic module name avoids compile-time failure when optional node-pty build is unavailable.
    const moduleSpecifier = 'node-pty';
    const imported = (await import(moduleSpecifier)) as Partial<PtyModule> & {
      default?: Partial<PtyModule>;
    };
    const spawnFn = imported.spawn ?? imported.default?.spawn;
    if (typeof spawnFn === 'function') {
      loadedPty = { spawn: spawnFn };
      return loadedPty;
    }
    loadErrorMessage = 'node-pty loaded without a spawn export';
    return null;
  } catch (err) {
    loadErrorMessage = err instanceof Error ? err.message : String(err);
    return null;
  }
}

export function getPtyModule(): PtyModule | null {
  return loadedPty;
}

export function isPtyAvailable(): boolean {
  return loadedPty !== null;
}

export function getPtyLoadError(): string | null {
  return loadErrorMessage;
}
