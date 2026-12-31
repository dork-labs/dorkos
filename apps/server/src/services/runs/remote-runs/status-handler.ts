/**
 * The home's status handler for runs on another computer, in the same boot
 * (spec `space-computer-contract` §5.2 item 6; step W15). Each status the
 * home applies from a computer is reconciled with the home's own run rows by
 * `same-boot.ts`, and this writes what it decided:
 *
 * - **held, owed or unknown:** the run's lease on the home is renewed from
 *   the status's arrival (§6.5): its computer is in contact about it. Not
 *   once a stop or a pause of it has a receipt, `unconfirmed` too: its chat is
 *   free one lease later at most, whatever its computer goes on saying;
 * - **held, with a stop no door has sent:** the stop goes now, once
 *   (`late-stops.ts`): its start got no answer, so nothing else sends it.
 *   So does an `unconfirmed` one after a restart of the home, which forgot it;
 * - **resend:** a `starting` run neither held nor owed never reached the
 *   computer, or was let go there unsaved, so it goes back in line
 *   (transition 8), counted and with its next try's time (`unsaved-starts.ts`), which
 *   reopens its `start_turn`; that sends `rules.put` and `turn.start` again,
 *   and the computer's `already_held` rule makes a repeat safe. It is a new
 *   attempt: its sent start is let go, so the next one renders its prompt
 *   blocks fresh. Its start may still have been on its way, so that boot may
 *   report it until another goes out (`RemoteLeases.keepHeld`);
 *   A run whose start this home is still building is left alone: its computer
 *   was never asked (`RemoteLeases.building`);
 * - **owed, not live, unknown:** nothing is written.
 *
 * **Only runs this home sent** (Security's condition for W15): a run the
 * computer opened, another home's, another computer's or an earlier boot's
 * is untouched by reconciliation. A run this very boot opened by itself gets
 * two things only (W17). Its lease is renewed while the status names it, as
 * one the home sent does: otherwise a long one would end as lost contact with
 * its computer in contact about it. And since that keeps it going, a stop no
 * door has sent goes while the status holds it, as for a run the home sent.
 *
 * **An earlier boot's runs** are not reconciliation's: {@link decideEarlierBoots},
 * the decide step's caller (§6.5, under the lease sign-off), takes them,
 * called after this for the same status.
 *
 * @module services/runs/remote-runs/status-handler
 */
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import type { ComputerStatusRuns } from '@dorkos/shared/wire/status';
import { logger } from '../../../lib/logger.js';
import type { RunStore, TurnRun } from '../run-store.js';
import {
  decideLeftoverRun,
  stopLeftoverRun,
  type LeftoverDecision,
} from '../recovery/decide-leftover.js';
import { isOwnedBy, isOwnedByHost, remoteRunOwner } from '../wire-receipts/remote-owner.js';
import { sendLateStop } from './late-stops.js';
import type { RemoteLeases } from './remote-lease.js';
import { countUnsavedStart } from './unsaved-starts.js';
import { reconcileSameBoot, type SameBootReconciliation } from './same-boot.js';

/** What the handler reads and writes. */
export interface RemoteStatusDeps {
  readonly runs: Pick<
    RunStore,
    'liveRuns' | 'transaction' | 'get' | 'move' | 'endTurn' | 'annotate' | 'stamp'
  >;
  readonly leases: RemoteLeases;
  /**
   * Let go of a run's sent start on its computer's face, its prompt blocks
   * with it, once the run is back in line or decided: its next start, if any,
   * is a new attempt and renders fresh.
   */
  release(runId: string): void;
  /** Stop a run through its computer's face, for a stop no door has sent. */
  stop?(runId: string): Promise<InterruptReceipt>;
  /** Whether its computer's face was already asked for that stop, by this process (W18). */
  stopTried?(runId: string): boolean;
  /** The runs written down as awaiting their computer, so each is told once (W17). */
  readonly awaiting?: Set<string>;
  /** Told when a run starts awaiting its computer, once per run. */
  onAwaiting?(runId: string, hostId: string): void;
  /** Whether a run's chat has ended, by the home's own records (W17). */
  chatEnded?(run: TurnRun): boolean;
  /** Mark the chat of a run ended with facts still owed; a throw leaves that run live. */
  markChat?(sessionId: string): void;
}

/**
 * Apply one status from a computer to the runs this home sent it.
 *
 * @param deps - The run record, the remote leases and the faces' release.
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
      stopAnswered: (run.endingDetail.stopRequests ?? []).some((ask) => ask.outcome !== undefined),
    }));
  const result = reconcileSameBoot(hostId, status, rows);
  const inContact = new Set(['held', 'owed', 'unknown']);
  const renewed = result.decisions.filter((d) => inContact.has(d.kind)).map((d) => d.runId);
  // A turn this boot opened by itself: never sent again or rewritten, only kept while it is named, and stopped.
  const named = new Set([...status.held.map((entry) => entry.runId), ...status.owed]);
  const opened = rows
    .filter((run) => run.openedBy === 'runtime')
    .filter((run) => isOwnedBy(run.ownerEpoch, hostId, status.bootId))
    .filter((run) => status.owedMore || named.has(run.runId))
    .map((run) => run.runId);
  const stopAnswered = new Set(rows.filter((run) => run.stopAnswered).map((run) => run.runId));
  deps.leases.renew(
    [...renewed, ...opened].filter((runId) => !stopAnswered.has(runId)),
    arrivedAt
  );
  const heldNow = new Set(status.held.map((entry) => entry.runId));
  const stoppable = [
    ...result.decisions.filter((d) => d.kind === 'held').map((d) => d.runId),
    ...opened.filter((runId) => heldNow.has(runId)),
  ];
  for (const runId of deps.stop ? stoppable : []) {
    void sendLateStop(deps, runId, deps.stop!, deps.stopTried).catch((error: unknown) => {
      // No receipt was written, so the next status that holds the run sends it again.
      logger.warn('[Runs] a stop could not be sent to the computer that holds its run', {
        error: (error as Error).name,
      });
    });
  }
  for (const decision of result.decisions) {
    if (decision.kind !== 'resend' || deps.leases.isBuilding(decision.runId)) continue;
    const requeued = deps.runs.transaction(() => {
      const run = deps.runs.get(decision.runId);
      // Read again in the write: only a run still `starting` for this very boot.
      if (run?.status !== 'starting' || !isOwnedBy(run.ownerEpoch, hostId, status.bootId)) {
        return false;
      }
      const unsavedStarts = countUnsavedStart(
        run.endingDetail,
        hostId,
        Date.parse(deps.runs.stamp())
      );
      deps.runs.move(run, 'queued', {
        ownerEpoch: null,
        leaseUntil: null,
        waitReason: null,
        endingDetail: { ...run.endingDetail, unsavedStarts },
      });
      return true;
    });
    // Held in memory, so let go only once the requeue has committed.
    if (!requeued) continue;
    deps.leases.drop(decision.runId);
    deps.leases.keepHeld(decision.runId, remoteRunOwner(hostId, status.bootId));
    deps.release(decision.runId);
  }
  return result;
}

/**
 * The decide step's caller (spec §6.5; the lease sign-off), for the same
 * status: each run an earlier boot of this computer owned that this home sent
 * is awaiting its computer. While the new boot's status lists it as owed (or
 * cuts the owed list), its lease is renewed and nothing is written; once it is
 * not owed, `decideLeftoverRun` decides it. A person's stop, or the end of the
 * run's chat, ends it at once instead (`stopLeftoverRun`). A run the earlier boot opened by
 * itself is never taken here, and ends with its lease.
 *
 * @param deps - The run record, the remote leases and the faces' release.
 * @param hostId - The computer's record id.
 * @param status - The new boot's status.
 * @param arrivedAt - When the status arrived, on the home's steady clock; now by default.
 * @returns Each run it decided, and how, for the home's log.
 */
export function decideEarlierBoots(
  deps: RemoteStatusDeps,
  hostId: string,
  status: Pick<ComputerStatusRuns, 'bootId' | 'owed' | 'owedMore'>,
  arrivedAt?: number
): { runId: string; decision: Exclude<LeftoverDecision, 'none'> }[] {
  const decided: { runId: string; decision: Exclude<LeftoverDecision, 'none'> }[] = [];
  const hosted = deps.runs.liveRuns().filter((run) => isOwnedByHost(run.ownerEpoch, hostId));
  const owed = new Set(status.owed);
  for (const run of hosted) {
    if (run.openedBy === 'runtime' || isOwnedBy(run.ownerEpoch, hostId, status.bootId)) continue;
    // A person's stop and the chat's end are final: neither waits for what the earlier boot owes (W17).
    const over = run.endingDetail.stopRequests?.length
      ? 'stopped'
      : deps.chatEnded?.(run)
        ? 'chat_ended'
        : null;
    let stopped: LeftoverDecision;
    try {
      stopped = over
        ? stopLeftoverRun(deps.runs, run.id, run.ownerEpoch!, over, deps.markChat)
        : 'none';
    } catch (error) {
      // Its chat could not be marked, so nothing was ended: the next status tries again.
      logger.warn('[runs] an earlier run could not be ended; the others are decided', {
        runId: run.id,
        error: (error as Error).name,
      });
      continue;
    }
    if (stopped === 'none' && (status.owedMore || owed.has(run.id))) {
      if (!deps.awaiting?.has(run.id)) deps.onAwaiting?.(run.id, hostId);
      deps.awaiting?.add(run.id);
      deps.leases.renew([run.id], arrivedAt);
      continue;
    }
    const decision =
      stopped !== 'none' ? stopped : decideLeftoverRun(deps.runs, run.id, run.ownerEpoch!);
    deps.awaiting?.delete(run.id);
    if (decision === 'none') continue;
    deps.leases.drop(run.id);
    deps.release(run.id);
    decided.push({ runId: run.id, decision });
  }
  return decided;
}
