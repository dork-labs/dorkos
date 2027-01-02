/**
 * Swapping a finished temp file over a file somebody may be reading, and
 * reading a file somebody may be swapping.
 *
 * On macOS and Linux this is `rename(2)` and a plain read: the swap is atomic,
 * and a reader sees the old file or the new one. Windows breaks that in two
 * ways, both measured on Windows Server 2025 with Node 24 (DOR-5802):
 *
 * - **A rename is refused while anything has the target open.** It fails with
 *   `EPERM`, and the old file stays where it was: 70 writers that ran out of
 *   retries all left it in place. {@link renameOver} retries for about a second.
 * - **A rename that SUCCEEDS can hide the target for a moment.** Inside that one
 *   call the old name goes before the new one appears, and a reader in between
 *   gets `ENOENT`. 50 swaps in about 600,000 did it, for up to 663 ms; a CI run
 *   saw 1,034 ms. Nothing is lost: 1,436 writers killed at random moments all
 *   left a file behind.
 *
 * No writer-side fix was found. `FILE_RENAME_POSIX_SEMANTICS` has the same gap,
 * `ReplaceFileW` has a far worse one, and raising the writer's priority changed
 * nothing. So the gap is closed for readers that ask: {@link readFileThroughSwap}
 * can tell "being swapped" from "not there", because the writer's temp file was
 * still listed in every look taken while the target was missing (66 of 66).
 *
 * **The limit, plainly.** Only code that reads through this module is covered.
 * Codex, Claude Code, an editor or a plain `readFile` can still find the file
 * missing for a moment on Windows.
 *
 * @module shared/file-swap
 */
import { readFileSync, readdirSync, renameSync, statSync } from 'node:fs';
import { access, readFile, readdir, rename, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isProcessAlive } from './process-liveness.js';

/**
 * Waits between tries when Windows refuses a rename because the target is open.
 *
 * A reader can reopen the target continuously rather than hold it once, so this
 * is many short chances (64 of 16 ms, 1,024 ms in all) and not one long wait.
 *
 * @internal Exported so a test can prove the loop stops.
 */
export const WINDOWS_RENAME_RETRY_DELAYS_MS = Object.freeze(Array.from({ length: 64 }, () => 16));

/**
 * The longest {@link readFileThroughSwap} waits for a swap to land before it
 * reports the file missing. About twice the longest gap seen (1,034 ms).
 */
export const SWAP_WAIT_LIMIT_MS = 2_000;

/** How long the reader sleeps between looks. */
const SWAP_POLL_MS = 10;

/**
 * How far from now a temp file's time may be and still count as a swap in
 * progress, in either direction: a time far ahead must not count forever. Only
 * a backstop for a recycled pid: a dead writer's temp is ruled out at once.
 */
const LIVE_TEMP_AGE_MS = 60_000;

/**
 * Extra tries when the target is listed but would not open. The swap landed
 * between the two looks, so one is enough; a dead symlink looks the same
 * forever, so it has to be few.
 */
const LANDED_RETRIES = 3;

/** What follows `.<target name>.` in a temp name: pid, unique part, suffix. */
const TEMP_NAME_TAIL = /^([1-9]\d*)\.[0-9a-f-]+\.(?:dorkos-)?tmp$/;

/** Block this thread for a moment. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Let the event loop run for a moment. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** How long to wait before trying a failed rename again, or `undefined` to give up. */
function renameRetryDelay(error: unknown, attempt: number): number | undefined {
  if (process.platform !== 'win32') return undefined;
  if ((error as NodeJS.ErrnoException).code !== 'EPERM') return undefined;
  return WINDOWS_RENAME_RETRY_DELAYS_MS[attempt];
}

/**
 * Rename a finished temp file over its target, waiting out open readers on Windows.
 *
 * @param tempPath - The finished temp file, beside the target.
 * @param targetPath - The file to replace.
 * @throws The rename's own error once the retries run out, or at once for any
 *   other failure. The target is untouched and the temp file is the caller's to remove.
 */
export async function renameOver(tempPath: string, targetPath: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tempPath, targetPath);
      return;
    } catch (error) {
      const delay = renameRetryDelay(error, attempt);
      if (delay === undefined) throw error;
      await sleep(delay);
    }
  }
}

/**
 * {@link renameOver} for synchronous writers. It blocks the thread while it
 * waits, so a server request path wants the async one.
 *
 * @param tempPath - The finished temp file, beside the target.
 * @param targetPath - The file to replace.
 * @throws As {@link renameOver}.
 */
export function renameOverSync(tempPath: string, targetPath: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tempPath, targetPath);
      return;
    } catch (error) {
      const delay = renameRetryDelay(error, attempt);
      if (delay === undefined) throw error;
      sleepSync(delay);
    }
  }
}

/** What a folder says about a target that would not open. */
type Look =
  /** The target is listed: the swap landed a moment after the read failed. */
  | { state: 'landed' }
  /** Not listed. `temps` are the swap temps of writers that are still running. */
  | { state: 'absent'; temps: string[] };

/** Read a folder listing for signs of a swap of `targetPath`. */
function lookFor(targetPath: string, names: readonly string[]): Look {
  const base = basename(targetPath);
  if (names.includes(base)) return { state: 'landed' };
  const prefix = `.${base}.`;
  const temps = names.filter((name) => {
    if (!name.startsWith(prefix)) return false;
    const pid = TEMP_NAME_TAIL.exec(name.slice(prefix.length))?.[1];
    return pid !== undefined && isProcessAlive(Number(pid));
  });
  return { state: 'absent', temps };
}

/** Whether a temp was written recently enough to be a swap in progress. */
function isFresh(mtimeMs: number): boolean {
  return Math.abs(Date.now() - mtimeMs) <= LIVE_TEMP_AGE_MS;
}

/** Counts one read's tries, so every way of waiting ends. */
class SwapWait {
  private readonly deadline = performance.now() + SWAP_WAIT_LIMIT_MS;
  private landed = 0;

  /** Whether this failure could be a swap, with time left to wait for it. */
  mayBeSwap(error: unknown): boolean {
    return (
      process.platform === 'win32' &&
      (error as NodeJS.ErrnoException).code === 'ENOENT' &&
      performance.now() < this.deadline
    );
  }

  /** Whether a target that is listed but would not open deserves another try. */
  retryLanded(): boolean {
    return this.landed++ < LANDED_RETRIES;
  }
}

/** Whether a swap of `targetPath` is landing or has just landed. */
async function swapInProgress(targetPath: string, wait: SwapWait): Promise<boolean> {
  const dir = dirname(targetPath);
  const look = lookFor(targetPath, await readdir(dir).catch(() => []));
  if (look.state === 'landed') return wait.retryLanded();
  for (const name of look.temps) {
    const mtimeMs = await stat(join(dir, name)).then(
      (s) => s.mtimeMs,
      // Gone since the listing: that swap just landed.
      () => Date.now()
    );
    if (isFresh(mtimeMs)) return true;
  }
  return false;
}

/** {@link swapInProgress}, synchronously. */
function swapInProgressSync(targetPath: string, wait: SwapWait): boolean {
  const dir = dirname(targetPath);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return false;
  }
  const look = lookFor(targetPath, names);
  if (look.state === 'landed') return wait.retryLanded();
  return look.temps.some((name) => {
    try {
      return isFresh(statSync(join(dir, name)).mtimeMs);
    } catch {
      return true; // gone since the listing: that swap just landed
    }
  });
}

/** Run `look` at a file, again and again while a missing file may be a swap landing. */
async function throughSwap<T>(filePath: string, look: () => Promise<T>): Promise<T> {
  const wait = new SwapWait();
  for (;;) {
    try {
      return await look();
    } catch (error) {
      if (!wait.mayBeSwap(error) || !(await swapInProgress(filePath, wait))) throw error;
      await sleep(SWAP_POLL_MS);
    }
  }
}

/**
 * Read a text file that this repo's atomic writers replace, without mistaking a
 * swap in progress for a missing file.
 *
 * Use it where a false "missing" does harm: where missing means "empty" and may
 * be saved back over the real file, or means "no rule", "no key" or "not signed
 * in". Elsewhere a plain read is fine.
 *
 * On macOS and Linux this is exactly `readFile(path, 'utf-8')`. On Windows a
 * missing file is looked at again only while a running writer's temp file for
 * that same target sits beside it, for at most {@link SWAP_WAIT_LIMIT_MS}. A
 * temp left by a killed writer does not count, so a file that is really missing
 * is reported at once.
 *
 * @param filePath - Absolute path, as the writer was given it.
 * @returns The whole file, old or new.
 * @throws What the read threw, `ENOENT` included when the file really is missing.
 */
export function readFileThroughSwap(filePath: string): Promise<string> {
  return throughSwap(filePath, () => readFile(filePath, 'utf-8'));
}

/**
 * Check that a file is there, without opening it, and without mistaking a swap
 * in progress for a missing file. `access(path)`, with the same wait as
 * {@link readFileThroughSwap}.
 *
 * @param filePath - Absolute path, as the writer was given it.
 * @throws What `access` threw, `ENOENT` included when the file really is missing.
 */
export function accessThroughSwap(filePath: string): Promise<void> {
  return throughSwap(filePath, () => access(filePath));
}

/**
 * {@link readFileThroughSwap} for callers that cannot be async. It blocks the
 * thread while a swap lands, so a server request path wants the async one.
 *
 * @param filePath - Absolute path, as the writer was given it.
 * @returns The whole file, old or new.
 * @throws As {@link readFileThroughSwap}.
 */
export function readFileThroughSwapSync(filePath: string): string {
  const wait = new SwapWait();
  for (;;) {
    try {
      return readFileSync(filePath, 'utf-8');
    } catch (error) {
      if (!wait.mayBeSwap(error) || !swapInProgressSync(filePath, wait)) throw error;
      sleepSync(SWAP_POLL_MS);
    }
  }
}
