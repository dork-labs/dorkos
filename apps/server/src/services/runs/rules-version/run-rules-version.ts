/**
 * The version of each run's rules copy (spec `space-computer-contract` §5.6
 * and §6.5, step W10): `turn_runs.rules_version`, 0 until the run's first
 * copy, raised by one each time a copy is signed, a renewal included. So a
 * computer's no-rollback check always sees a higher version, and a home that
 * restarts never signs a version it signed before.
 *
 * Only this file writes `rules_version`.
 *
 * @module services/runs/rules-version/run-rules-version
 */
import { eq, sql, turnRuns, type Db } from '@dorkos/db';

/** Raises a run's rules version. The rules signer's version source. */
export interface RunRulesVersion {
  /**
   * Raise the run's version by one and return it, in one statement.
   *
   * @param runId - The run.
   * @returns The new version, or `null` when there is no such run.
   */
  next(runId: string): number | null;
}

/**
 * Open the version source over the machine store.
 *
 * @param db - The machine store.
 */
export function createRunRulesVersion(db: Db): RunRulesVersion {
  return {
    next(runId) {
      const row = db
        .update(turnRuns)
        .set({ rulesVersion: sql`${turnRuns.rulesVersion} + 1` })
        .where(eq(turnRuns.id, runId))
        .returning({ version: turnRuns.rulesVersion })
        .get();
      return row?.version ?? null;
    },
  };
}
