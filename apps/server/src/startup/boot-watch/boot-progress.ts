/**
 * Tell the desktop app the server is still starting, and say once how the start
 * went.
 *
 * A big data folder can keep the server from opening its port for minutes, even
 * with no data update to run: opening the database, then the boot work after it.
 * The desktop app reads a quiet child as a hung one (`server-process.ts` in
 * `apps/desktop`), so while boot runs this beats the hook the desktop entry
 * leaves (`migration-phase.ts`) every few seconds with `{ phase: 'alive', step }`,
 * the last boot step it reached, so a desktop app that gives up can say where.
 * Synchronous database work blocks the timer, so the steps around it beat by
 * hand ({@link BootProgress.mark}), right before and right after.
 *
 * It also times the gaps between beats: the longest one is the boot step that
 * blocked this process the longest, and the one line it logs once listening
 * (`[Boot] ready in …`) is how a slow start gets read, desktop or CLI.
 *
 * @module startup/boot-watch/boot-progress
 */
import { logger } from '../../lib/logger.js';
import {
  DESKTOP_MIGRATION_PHASE,
  dataUpdateSteps,
  type MigrationPhaseEvent,
} from './migration-phase.js';

/**
 * How often a booting server beats. Well inside the desktop app's silence window.
 *
 * @internal Exported for testing only.
 */
export const BOOT_BEAT_MS = 5_000;

/** A server's start, beat by beat. */
export interface BootProgress {
  /** Start beating, at once and then every {@link BOOT_BEAT_MS}. Idempotent. */
  start(): void;
  /**
   * Record that boot reached `step` and beat now. Call it right before and right
   * after synchronous work, which the timer cannot beat through. A no-op until
   * {@link BootProgress.start}.
   */
  mark(step: string): void;
  /**
   * The server is listening: a data update this boot ran is over, then beat
   * once more, stop, and log the ready line once.
   */
  ready(): void;
  /**
   * Stop without the ready line: the start failed. A data update past its
   * migrations hears that it failed in step 3 or 4 (`dataUpdateSteps`).
   *
   * @param error - What stopped the start.
   */
  stop(error?: unknown): void;
  /**
   * Resolves at {@link BootProgress.ready}, rejects at {@link BootProgress.stop}
   * before it: whether the server came up listening. Nothing has to await it.
   */
  readonly listening: Promise<void>;
}

/** What {@link createBootProgress} may be given instead of the real thing. */
export interface BootProgressOptions {
  /** Where the desktop hook lives; `globalThis` by default. */
  scope?: Record<symbol, unknown>;
  /** Where the one ready line goes; the server logger's `info` by default. */
  log?: (line: string) => void;
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

/**
 * Make a {@link BootProgress} that has not started.
 *
 * @internal Exported for testing only; the server uses {@link bootProgress}.
 * @param options - Test seams; production passes none.
 */
export function createBootProgress(options: BootProgressOptions = {}): BootProgress {
  const scope = options.scope ?? (globalThis as Record<symbol, unknown>);
  const log = options.log ?? ((line: string) => logger.info(line));
  let timer: NodeJS.Timeout | null = null;
  let startedAt = 0;
  let lastBeatAt = 0;
  let lastStep = 'start';
  let longestGap = { ms: 0, after: 'start' };
  let hookFailed = false;
  let markListening = (): void => undefined;
  let markFailed = (): void => undefined;
  const listening = new Promise<void>((resolve, reject) => {
    markListening = resolve;
    markFailed = () => reject(new Error('The server stopped before it was listening.'));
  });
  // A rejection nobody awaits must not count as unhandled: the start's own handler reports it.
  listening.catch(() => undefined);

  /** Time the gap since the last beat, then tell the hook, naming the step reached. */
  const beat = (reached?: string): void => {
    const now = Date.now();
    // The gap ran while the step before this one's mark was the last reached.
    if (now - lastBeatAt > longestGap.ms) longestGap = { ms: now - lastBeatAt, after: lastStep };
    lastBeatAt = now;
    if (reached !== undefined) lastStep = reached;
    const hook = scope[DESKTOP_MIGRATION_PHASE];
    if (typeof hook !== 'function') return;
    try {
      (hook as (event: MigrationPhaseEvent) => void)({ phase: 'alive', step: lastStep });
    } catch (error) {
      // Once: a hook that throws would otherwise log every few seconds.
      if (hookFailed) return;
      hookFailed = true;
      logger.warn('[Boot] the desktop app could not be told the server is still starting', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const stop = (): void => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  return {
    start() {
      if (timer) return;
      startedAt = lastBeatAt = Date.now();
      // Never what keeps the process alive.
      timer = setInterval(() => beat(), BOOT_BEAT_MS).unref();
      beat();
    },
    mark(step) {
      if (!timer) return;
      beat(step);
    },
    ready() {
      dataUpdateSteps.finished();
      markListening();
      if (!timer) return;
      beat();
      stop();
      log(
        `[Boot] ready in ${seconds(Date.now() - startedAt)}; longest gap between beats ` +
          `${seconds(longestGap.ms)} (after ${longestGap.after})`
      );
    },
    stop(error) {
      dataUpdateSteps.failed(error ?? new Error('The server stopped before it was listening.'));
      markFailed();
      stop();
    },
    listening,
  };
}

/** This server's start. `index.ts` starts and ends it; boot steps mark it. */
export const bootProgress = createBootProgress();
