/**
 * What a computer's status says about the runs this home sent it, in the same
 * boot (spec `space-computer-contract` §5.2 item 6, §6.5; step W15). Pure: it
 * reads the status and the home's own run rows and answers one decision per
 * run. The status handler applies them.
 *
 * **Only runs this home sent** (Security's condition for W15). A run is this
 * home's to reconcile only when all of these hold:
 *
 * - it is in this home's own run store (a run another home sent is not, so it
 *   never reaches here);
 * - a caller or recovery opened it: a run the runtime opened on the computer
 *   carries an id the computer minted, and is never re-sent or rewritten;
 * - it is live (`starting`, `started` or `running`);
 * - its owner is exactly this computer's boot that sent the status
 *   (`isOwnedBy`): a run of another computer, or of this computer's earlier
 *   boot, is left alone. An earlier boot's runs wait for the decide step
 *   (§6.5), never for this.
 *
 * Every other run the status names, `held` or `owed`, is reported back as
 * untouched and changes nothing: it is never adopted, stopped or rewritten.
 *
 * **The decisions.** `held`: the computer holds it; a `starting` run is
 * treated as accepted and waits for its `started` fact. `owed`: a fact for it
 * is still in the computer's outbox; wait for it. `resend`: a `starting` run,
 * neither held nor owed, so `turn.start` never reached the computer; reopen
 * its `start_turn`, which sends `rules.put` and `turn.start` again (the
 * computer's `already_held` rule makes that safe). `not_live`: a `started` or
 * `running` run neither held nor owed; nothing is written, `isLive` answers
 * no. `unknown`: the owed list was cut (`owedMore`) and does not name it, so
 * the home concludes nothing from the absence.
 *
 * @module services/runs/remote-runs/same-boot
 */
import type { ComputerStatusRuns } from '@dorkos/shared/wire/status';
import type { RunStatus } from '@dorkos/shared/turn-port';
import { isOwnedBy } from '../wire-receipts/remote-owner.js';

/** What the home's run record says about one of its runs, as reconciliation reads it. */
export interface HomeRunRow {
  readonly runId: string;
  readonly status: RunStatus;
  /** The run's `owner_epoch`. */
  readonly ownerEpoch: string | null;
  readonly openedBy: 'caller' | 'runtime' | 'recovery';
}

/** One decision about one run this home sent. See the module comment. */
export type SameBootDecision =
  | { readonly runId: string; readonly kind: 'held' | 'owed' | 'not_live' | 'unknown' }
  | { readonly runId: string; readonly kind: 'resend' };

/** What one status comes to. */
export interface SameBootReconciliation {
  /** One per run this home sent to this boot. */
  readonly decisions: readonly SameBootDecision[];
  /**
   * Runs the status names that are not this home's runs of this boot (a run
   * the computer opened, another home's, an earlier boot's): left alone.
   */
  readonly untouched: readonly string[];
}

const LIVE: ReadonlySet<RunStatus> = new Set(['starting', 'started', 'running']);

/** Whether a run is this home's to reconcile against a status from this boot. */
function sentToThisBoot(run: HomeRunRow, hostId: string, bootId: string): boolean {
  return (
    run.openedBy !== 'runtime' && LIVE.has(run.status) && isOwnedBy(run.ownerEpoch, hostId, bootId)
  );
}

/**
 * Reconcile one status with the home's runs on that computer.
 *
 * @param hostId - The computer record's id.
 * @param status - The status's `runs`, as the home applied it.
 * @param runs - The home's own run rows for that computer (any boot).
 */
export function reconcileSameBoot(
  hostId: string,
  status: Pick<ComputerStatusRuns, 'bootId' | 'held' | 'owed' | 'owedMore'>,
  runs: readonly HomeRunRow[]
): SameBootReconciliation {
  const held = new Set(status.held.map((entry) => entry.runId));
  const owed = new Set(status.owed);
  const ours = runs.filter((run) => sentToThisBoot(run, hostId, status.bootId));
  const ourIds = new Set(ours.map((run) => run.runId));
  const decisions = ours.map((run): SameBootDecision => {
    if (held.has(run.runId)) return { runId: run.runId, kind: 'held' };
    if (owed.has(run.runId)) return { runId: run.runId, kind: 'owed' };
    if (status.owedMore) return { runId: run.runId, kind: 'unknown' };
    return { runId: run.runId, kind: run.status === 'starting' ? 'resend' : 'not_live' };
  });
  const named = new Set([...held, ...owed]);
  const untouched = [...named].filter((runId) => !ourIds.has(runId));
  return { decisions, untouched };
}
