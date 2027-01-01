/**
 * How long the app-server pool waits for things.
 *
 * @module services/runtimes/codex/app-server/pool-timing
 */

/** Timing knobs; tests shrink them. */
export interface CodexPoolTiming {
  /** Close a process with no hold after this long. */
  readonly idleMs: number;
  /** How often the reaper looks. */
  readonly reapIntervalMs: number;
  /** Crashes within this window count toward the loop guard. */
  readonly crashWindowMs: number;
  /** How many crashes in the window trip the guard. */
  readonly crashLimit: number;
  /** How long a tripped guard refuses a respawn. */
  readonly crashCooldownMs: number;
  /** Each authority-removal step's short wait. */
  readonly shutdownStepMs: number;
  /** Normal server shutdown may allow more cleanup time. */
  readonly normalShutdownStepMs: number;
  /** Bound on `initialize`. */
  readonly initializeMs: number;
  /** Bound on the before-shutdown stops (background commands), so none holds the exit. */
  readonly commandsStopMs: number;
}

/** The defaults the spec names. */
export const CODEX_POOL_TIMING: CodexPoolTiming = {
  idleMs: 10 * 60_000,
  reapIntervalMs: 60_000,
  crashWindowMs: 60_000,
  crashLimit: 3,
  crashCooldownMs: 30_000,
  shutdownStepMs: 3_000,
  normalShutdownStepMs: 30_000,
  initializeMs: 15_000,
  commandsStopMs: 5_000,
};
