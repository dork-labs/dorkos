/**
 * The home's status handler for runs on another computer, in the same boot
 * (spec `space-computer-contract` §5.2 item 6; step W15). Each status the
 * home applies from a computer is reconciled with the home's own run rows by
 * `same-boot.ts`, and this writes what it decided:
 *
 * - **held:** the run's lease on the home is renewed from the status's
 *   arrival (§6.5);
 * - **resend:** a `starting` run neither held nor owed never reached the
 *   computer, so it goes back in line (transition 8) with no wait, which
 *   reopens its `start_turn`; that sends `rules.put` and `turn.start` again,
 *   and the computer's `already_held` rule makes a repeat safe;
 * - **owed, not live, unknown:** nothing is written.
 *
 * **Only runs this home sent** (Security's condition for W15): a run the
 * computer opened, another home's, another computer's or an earlier boot's
 * is untouched; the earlier boot's wait for the decide step (§6.5).
 *
 * @module services/runs/remote-runs/status-handler
 */
import type { ComputerStatusRuns } from '@dorkos/shared/wire/status';
import type { RunStore } from '../run-store.js';
import { isOwnedBy, isOwnedByHost } from '../wire-receipts/remote-owner.js';
import type { RemoteLeases } from './remote-lease.js';
import { reconcileSameBoot, type SameBootReconciliation } from './same-boot.js';

/** What the handler reads and writes. */
export interface RemoteStatusDeps {
  readonly runs: Pick<RunStore, 'liveRuns' | 'transaction' | 'get' | 'move'>;
  readonly leases: RemoteLeases;
}

/**
 * Apply one status from a computer to the runs this home sent it.
 *
 * @param deps - The run record and the remote leases.
 * @param hostId - The computer's record id, `dork:host:` and a ULID.
 * @param status - The status's runs, as the home applied it.
 * @param arrivedAt - When the status arrived, on the home's steady clock; now by default.
 * @returns What was decided, and the runs left untouched.
 */
export function applyRemoteStatus(
  deps: RemoteStatusDeps,
  hostId: string,
  status: Pick<ComputerStatusRuns, 'bootId' | 'held' | 'owed' | 'owedMore'>,
  arrivedAt?: number
): SameBootReconciliation {
  const rows = deps.runs
    .liveRuns()
    .filter((run) => isOwnedByHost(run.ownerEpoch, hostId))
    .map((run) => ({
      runId: run.id,
      status: run.status,
      ownerEpoch: run.ownerEpoch,
      openedBy: run.openedBy,
    }));
  const result = reconcileSameBoot(hostId, status, rows);
  const held = result.decisions.filter((d) => d.kind === 'held').map((d) => d.runId);
  deps.leases.renew(held, arrivedAt);
  for (const decision of result.decisions) {
    if (decision.kind !== 'resend') continue;
    deps.runs.transaction(() => {
      const run = deps.runs.get(decision.runId);
      // Read again in the write: only a run still `starting` for this very boot.
      if (run?.status !== 'starting' || !isOwnedBy(run.ownerEpoch, hostId, status.bootId)) return;
      deps.runs.move(run, 'queued', { ownerEpoch: null, leaseUntil: null, waitReason: null });
      deps.leases.drop(run.id);
    });
  }
  return result;
}
