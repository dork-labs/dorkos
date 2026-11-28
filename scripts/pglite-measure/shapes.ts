/**
 * Start one shape of the spike's bundle on a throwaway home, time it to "ready", and stop it by
 * its PID. "Ready" is `GET /api/health` answering and, for `pglite-space`, the space app's own
 * `/health` (it listens only after its notice self-test). Polled every 50 ms. Only the poll loop
 * follows `scripts/q3-contention/server-process.ts`; that file stops by process group, this one
 * only ever signals the PID it started.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The three shapes of brief section 2, point 2. */
export type Shape = 'today' | 'pglite-only' | 'pglite-space';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(HERE, '../..');
/** The one bundle every shape runs, through its launcher (see build.ts). */
export const BUNDLE = join(HERE, 'out/x/start.mjs');
const POLL_MS = 50;
const READY_TIMEOUT_MS = 180_000;

/** Folders of one run: a throwaway home, the DorkOS data folder and the PGlite store. */
export interface RunFolders {
  root: string;
  home: string;
  dorkHome: string;
  store: string;
  spaceScratch: string;
}

/** The folders under `root`, made when missing. */
export function runFolders(root: string): RunFolders {
  const folders = {
    root,
    home: join(root, 'home'),
    dorkHome: join(root, 'dork'),
    store: join(root, 'pg'),
    spaceScratch: join(root, 'space'),
  };
  for (const dir of [folders.home, folders.dorkHome, folders.spaceScratch])
    mkdirSync(dir, { recursive: true });
  mkdirSync(join(folders.home, '.claude'), { recursive: true });
  return folders;
}

/** A started shape. */
export interface StartedShape {
  shape: Shape;
  pid: number;
  baseUrl: string;
  spaceUrl?: string;
  /** From the spawn call to "ready". */
  readyMs: number;
  child: ChildProcess;
  /** SIGTERM by PID, then SIGKILL by PID after a grace. */
  stop(): Promise<void>;
  /** Signal 9 by PID, at once. */
  kill(): Promise<void>;
}

/** Options for {@link startShape}. */
export interface StartShapeOptions {
  shape: Shape;
  folders: RunFolders;
  port: number;
  spacePort: number;
  log: string;
  env?: Record<string, string>;
}

function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once('exit', () => resolve()));
}

async function answers(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
    await response.body?.cancel().catch(() => undefined);
    return response.ok;
  } catch {
    return false;
  }
}

/** Start a shape and resolve once it is ready. */
export async function startShape(options: StartShapeOptions): Promise<StartedShape> {
  if (!existsSync(BUNDLE)) throw new Error(`Build the bundle first: ${BUNDLE}`);
  const { folders, shape, port, spacePort } = options;
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    NODE_ENV: 'production',
    // A throwaway home, set only on this server process (never on a package manager).
    HOME: folders.home,
    CLAUDE_CONFIG_DIR: join(folders.home, '.claude'),
    CODEX_HOME: join(folders.home, '.codex'),
    XDG_CONFIG_HOME: join(folders.home, '.config'),
    XDG_DATA_HOME: join(folders.home, '.local', 'share'),
    DORK_HOME: folders.dorkHome,
    DORKOS_TEST_RUNTIME: 'true',
    DORKOS_PORT: String(port),
    DORKOS_HOST: '127.0.0.1',
    DORKOS_BOUNDARY: folders.root,
    DORKOS_DEFAULT_CWD: folders.home,
    DORKOS_NO_ROOM_INTRODUCTIONS: 'true',
    DO_NOT_TRACK: '1',
    DORKOS_TELEMETRY_DISABLED: '1',
    PGLITE_SHAPE: shape,
    PGLITE_STORE: folders.store,
    PGLITE_SPACE_PORT: String(spacePort),
    PGLITE_SPACE_SCRATCH: folders.spaceScratch,
    PGLITE_MIGRATIONS_DIR: join(ROOT, 'apps/space/migrations/'),
    ...options.env,
  };
  const out = createWriteStream(options.log, { flags: 'a' });
  const started = performance.now();
  const child = spawn(process.execPath, [BUNDLE], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout?.pipe(out);
  child.stderr?.pipe(out);
  const baseUrl = `http://127.0.0.1:${port}`;
  const spaceUrl = shape === 'pglite-space' ? `http://127.0.0.1:${spacePort}` : undefined;
  const pid = child.pid;
  if (pid === undefined) throw new Error('The bundle did not start');
  const signal = async (name: NodeJS.Signals) => {
    if (child.exitCode === null && child.signalCode === null) process.kill(pid, name);
    await exited(child);
  };
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) process.kill(pid, 'SIGTERM');
    await Promise.race([exited(child), new Promise((r) => setTimeout(r, 5_000))]);
    await signal('SIGKILL');
  };
  const deadline = started + READY_TIMEOUT_MS;
  let apiUp = false;
  let spaceUp = !spaceUrl;
  while (!apiUp || !spaceUp) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(
        `${shape} exited during boot (${child.exitCode ?? child.signalCode}); see ${options.log}`
      );
    if (performance.now() > deadline) {
      await stop();
      throw new Error(`${shape} was not ready in ${READY_TIMEOUT_MS} ms`);
    }
    if (!apiUp) apiUp = await answers(`${baseUrl}/api/health`);
    if (!spaceUp && spaceUrl) spaceUp = await answers(`${spaceUrl}/health`);
    if (!apiUp || !spaceUp) await new Promise((r) => setTimeout(r, POLL_MS));
  }
  const readyMs = performance.now() - started;
  return {
    shape,
    pid,
    baseUrl,
    spaceUrl,
    readyMs,
    child,
    stop,
    kill: () => signal('SIGKILL'),
  };
}

/** Resident memory of a PID, in MB, from `ps -o rss=`. */
export async function residentMb(pid: number): Promise<number> {
  const { execFile } = await import('node:child_process');
  const kb = await new Promise<string>((resolve, reject) =>
    execFile('ps', ['-o', 'rss=', '-p', String(pid)], (error, stdout) =>
      error ? reject(error) : resolve(stdout.trim())
    )
  );
  return Number(kb) / 1024;
}
