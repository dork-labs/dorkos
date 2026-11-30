/**
 * The line for a protected source's launch (spec `turns-survive-restarts`
 * §4.7, "The line", T11b, DOR-5500).
 *
 * "The runtime was given the words" is one moment: `runtimeAttempted`, set in
 * `triggerTurn`'s `send`. Just before it the launch makes one last check, with
 * nothing awaited after it: it gives the runtime the words only if its run is
 * still `starting` and this process has not marked its launch dead.
 *
 * No launch identity is kept in the record. This process marks its own launch
 * dead when it hands the run back, hears a `withdraw` or the `gone` verdict, or
 * a runtime-opened turn puts its run back; the check reads that mark and asks
 * the record, through the feed the launch-begin verdict uses, that the run is
 * `starting`.
 *
 * @module services/session/turn-port/protected-line
 */
import { turnFacts } from './facts.js';

/** Runs whose launch this process has marked dead. */
const dead = new Set<string>();
/** Runs whose launch gave the runtime the words. */
const crossedRuns = new Set<string>();
/** Runs with a protected launch under way in this process. */
const launches = new Set<string>();

/**
 * Mark a run's launch dead in this process: it passes the line no more.
 *
 * @param runId - The run.
 */
export function markLaunchDead(runId: string): void {
  dead.add(runId);
}

/**
 * Whether a run's launch gave the runtime its words (it crossed the line).
 *
 * @param runId - The run.
 */
export function lineCrossed(runId: string): boolean {
  return crossedRuns.has(runId);
}

/**
 * Forget a launch's marks once it is done with its run.
 *
 * @param runId - The run.
 */
export function forgetLine(runId: string): void {
  dead.delete(runId);
  crossedRuns.delete(runId);
  launches.delete(runId);
}

/**
 * A clean stop (§4.7, "The line"): every protected launch short of the line
 * hands its run back now, before the process exits, so the space side gives
 * its claim back and the next boot hands it over again. Each is marked dead,
 * so a launch that wakes after this cannot pass the line.
 *
 * @returns How many runs were handed back.
 */
export function handBackProtectedLaunches(): number {
  let handed = 0;
  for (const runId of [...launches]) {
    if (crossedRuns.has(runId)) continue;
    dead.add(runId);
    turnFacts()?.dispatcher.handBack(runId);
    handed += 1;
  }
  return handed;
}

/**
 * The line's two hooks for one launch.
 *
 * @param runId - The run being launched.
 */
export function protectedLine(runId: string): { lineHolds: () => boolean; crossed: () => void } {
  // A fresh launch starts with no marks of an earlier one.
  forgetLine(runId);
  launches.add(runId);
  return {
    lineHolds: () => {
      if (dead.has(runId)) return false;
      const starting = turnFacts()?.dispatcher.runStarting?.(runId);
      return starting !== false;
    },
    crossed: () => {
      crossedRuns.add(runId);
    },
  };
}
