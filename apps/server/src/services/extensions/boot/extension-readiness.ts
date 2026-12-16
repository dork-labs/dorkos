/**
 * The extension system's first start (scan, compile, server halves), which
 * runs behind the open port: on a big install it took about 17 s, and the port
 * no longer waits for it.
 *
 * Until that start is done the manager knows no extension, so a read of its
 * records would say "none", and `/api/ext/:id/*` would answer 404. Every
 * caller that answers from those records waits here first, for a bounded
 * time, and so gives the answer it gave when the port opened after the scan.
 * Nothing about what may run changes: only when the first scan runs.
 *
 * Each manager's first start is kept here, beside the manager rather than on
 * it, so a manager that never began one (a tool's, a test's stand-in) reads
 * as ready, exactly as {@link ExtensionManager.whenReady} says.
 *
 * @module services/extensions/boot/extension-readiness
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ExtensionRecord } from '@dorkos/extension-api';
import type { ExtensionManager } from '../extension-manager.js';

/**
 * Where a first start is: `starting` while it runs, `ready` once it is done,
 * `failed` when it threw (the manager then holds no extension and starts none).
 */
type ExtensionsStartState = 'starting' | 'ready' | 'failed';

/** One manager's first start. */
export interface FirstStart {
  /** Where it is. The manager sets `ready` or `failed` inside the start itself. */
  state: ExtensionsStartState;
  /** Settles with it: resolves when done, rejects when it failed. */
  done: Promise<void>;
}

/**
 * How long a caller waits for the first start before it is told to try again
 * (or, for a turn, goes on without mini apps). Well under the app's 30 s
 * request timeout, and short, since each held request keeps one of the
 * browser's few connections to this server busy.
 */
export const EXTENSIONS_READY_WAIT_MS = 10_000;

/** Does nothing; settles a promise either way. */
const noop = (): void => undefined;

/** How long shutdown waits for a scan step under way to finish or halt. */
export const STOP_WAIT_MS = 5_000;

/**
 * Settles once every one of `work` has, or after `ms`, whichever comes first;
 * never rejects.
 * The timer never holds the process open.
 *
 * @param work - What to wait for.
 * @param ms - The longest wait.
 */
export async function settleWithin(work: readonly Promise<unknown>[], ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
  try {
    await Promise.race([Promise.allSettled(work).then(noop), bound]);
  } finally {
    clearTimeout(timer);
  }
}

/** What halts a first start (or any scan) once DorkOS is stopping. */
export class ExtensionsStoppingError extends Error {
  /** A stop, named so a caller can tell it from a failure. */
  constructor() {
    super('DorkOS is stopping.');
    this.name = 'ExtensionsStoppingError';
  }
}

/**
 * Throw {@link ExtensionsStoppingError} once DorkOS is stopping, so a scan
 * halts before its next write or start.
 *
 * @param stopping - Whether `ExtensionManager.stop` was asked for.
 */
export function haltIf(stopping: boolean): void {
  if (stopping) throw new ExtensionsStoppingError();
}

/** What a manager that never began a first start reads as. Never written. */
const NO_FIRST_START: Readonly<FirstStart> = { state: 'ready', done: Promise.resolve() };

const firstStarts = new WeakMap<object, FirstStart>();

/**
 * Record a manager's first start and run it.
 *
 * @param manager - The manager starting.
 * @param run - Runs the start; given the record, to set its state from inside
 *   (the manager does, before its queue moves on). If it does not, the
 *   record follows how `run`'s promise settles.
 * @returns What `run` returned.
 */
export function beginFirstStart(
  manager: object,
  run: (start: FirstStart) => Promise<void>
): Promise<void> {
  const start: FirstStart = { state: 'starting', done: Promise.resolve() };
  firstStarts.set(manager, start);
  start.done = run(start);
  // However `run` settles, the record says so then, unless `run` said first: a
  // settled start never reads as running, so nothing waits on it any more.
  void start.done.then(
    () => {
      if (start.state === 'starting') start.state = 'ready';
    },
    () => {
      if (start.state === 'starting') start.state = 'failed';
    }
  );
  return start.done;
}

/**
 * A manager's first start, or a ready one when it never began one.
 *
 * @param manager - The extension manager.
 */
export function firstStartOf(manager: object): Readonly<FirstStart> {
  return firstStarts.get(manager) ?? NO_FIRST_START;
}

/**
 * Whether the manager's first start failed: it then holds no extension, runs
 * none, and is treated as no extension system at all.
 *
 * @param manager - The extension manager.
 */
export function startFailed(manager: object): boolean {
  return firstStartOf(manager).state === 'failed';
}

/**
 * Run `run` once the manager's first start has settled, however it ended; at
 * once (with no tick) when it is not running. For a scan asked for while the
 * first start's server-half pass, which runs outside the scan queue, is under way.
 *
 * @param manager - The extension manager.
 * @param run - What to run then.
 * @returns What `run` returned.
 */
export function afterFirstStart<T>(manager: object, run: () => Promise<T>): Promise<T> {
  const start = firstStartOf(manager);
  return start.state === 'starting' ? start.done.then(run, run) : run();
}

/**
 * Wait for the manager's first start, for at most `waitMs`.
 *
 * @param manager - The extension manager.
 * @param waitMs - The longest wait.
 * @returns `ready` once it is done, `failed` when it threw, or `starting`
 *   when it was still running after `waitMs`.
 */
export async function waitForExtensions(
  manager: object,
  waitMs: number = EXTENSIONS_READY_WAIT_MS
): Promise<ExtensionsStartState> {
  const start = firstStartOf(manager);
  if (start.state !== 'starting') return start.state;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stillStarting = new Promise<'starting'>((resolve) => {
    timer = setTimeout(() => resolve('starting'), waitMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([
      start.done.then(
        () => 'ready' as const,
        () => 'failed' as const
      ),
      stillStarting,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** How many boot passes are starting server halves right now (`startBootServers`). */
let startingServerHalves = 0;

/**
 * Set only within the server-half pass's own async work: an app's `register()`
 * and whatever it calls. Unlike the counter above, a request that merely
 * arrives during the pass is not inside it.
 */
const insideServerHalfPass = new AsyncLocalStorage<true>();

/**
 * Run the first start's pass over the server halves. While it runs, a turn
 * one of them starts (an app's `register()` may) does not wait for the first
 * start ({@link pendingFirstStart}): it would wait on itself, the bound each time.
 *
 * @param run - The pass.
 * @returns What `run` returned.
 */
export async function whileStartingServerHalves<T>(run: () => Promise<T>): Promise<T> {
  startingServerHalves += 1;
  try {
    return await insideServerHalfPass.run(true, run);
  } finally {
    startingServerHalves -= 1;
  }
}

/**
 * The bounded wait a re-scan asked for by `ExtensionManager.reload` makes
 * first: for the whole first start, whose server-half pass runs outside the
 * scan queue, so the re-scan never runs beside it. `undefined` (no wait) once
 * that start has settled, and for a call from inside the pass itself (an app's
 * `register()` asking for a reload), which would otherwise wait on itself.
 *
 * @param manager - The extension manager.
 */
export function beforeReload(manager: object): Promise<void> | undefined {
  if (insideServerHalfPass.getStore() === true) return undefined;
  if (firstStartOf(manager).state !== 'starting') return undefined;
  return waitForExtensions(manager).then(noop);
}

/**
 * The bounded wait for a first start still running, or `undefined` when there
 * is nothing to wait for: no manager, or a first start already settled. For a
 * caller that must not add even a tick when the scan is long done (each turn).
 *
 * @param manager - The extension manager, when the extension system exists.
 */
export function pendingFirstStart(manager: object | undefined): Promise<void> | undefined {
  if (!manager || firstStartOf(manager).state !== 'starting') return undefined;
  // A turn a mini app's own start begins is part of that start: never held by it.
  if (startingServerHalves > 0) return undefined;
  return waitForExtensions(manager).then(() => undefined);
}

/**
 * The manager's records for a reader that cannot wait and must not mistake
 * "not scanned yet" for "none": throws while the first start runs. A failed
 * start holds no records, so it reads as none, as it did when no manager
 * started at all.
 *
 * @param manager - The extension manager, when the extension system exists.
 */
export function settledExtensionRecords(manager: ExtensionManager | undefined): ExtensionRecord[] {
  if (manager && firstStartOf(manager).state === 'starting') {
    throw new Error('Mini apps are still loading.');
  }
  return manager?.listRecords() ?? [];
}
