/**
 * The lost-contact pass (spec `space-computer-contract` §5.2 item 7, §6.5;
 * step W15; Security's lease sign-off). When the home's own lease of a run on
 * another computer has run out with still no contact, the run ends
 * `lost_contact` with `delivery: unknown`, by transitions that already exist:
 *
 * - a `starting` run passes through `started` in the same write (7, then
 *   11), and its ending detail says it was assumed handed over;
 * - a `started` run ends by 11, a `running` run by 12.
 *
 * Its `recovery_decided_at` is stamped in the same write, so recovery never
 * continues it, and nothing is replayed. Its chat is marked in the same write,
 * as nobody can say what the turn read (W18); a chat that cannot be marked
 * leaves its run live for the next pass. Once that write commits, its lease
 * is dropped and its sent start let go on its computer's face, so the face no
 * longer holds it.
 *
 * **Which leases.** Every live run a computer owns (`host:`), whichever
 * computer and boot. A run this process holds no lease for (the home
 * restarted since it was sent) is first leased one full length from the
 * home's boot (`RemoteLeases.ensure`), never from a saved time, so a home
 * restart never ends one early. A status from the computer renews the
 * leases of the runs it holds or owes facts for (`status-handler.ts`), so a
 * run is never ended while its computer is in contact about it.
 *
 * @module services/runs/remote-runs/lost-contact
 */
import { logger } from '../../../lib/logger.js';
import type { RunStore } from '../run-store.js';
import { isRemoteRunOwner } from '../wire-receipts/remote-owner.js';
import type { RemoteLeases } from './remote-lease.js';

/** What the pass reads and writes. */
export interface LostContactDeps {
  readonly runs: Pick<RunStore, 'liveRuns' | 'transaction' | 'get' | 'move' | 'stamp'>;
  readonly leases: RemoteLeases;
  /**
   * Let go of the run's sent start on its computer's face, its prompt blocks
   * with it, once its end has committed: the face no longer holds it.
   */
  release(runId: string): void;
  /** Mark the chat of a run about to end so; a throw leaves that run live. */
  markChat?(sessionId: string): void;
  /** When this process started, on the leases' steady clock; its origin by default. */
  readonly bootAt?: number;
}

/**
 * End every remote run whose lease on the home has run out.
 *
 * @param deps - The run record and the leases.
 * @returns The runs ended `lost_contact`.
 */
export function endLostContact(deps: LostContactDeps): string[] {
  const ended: string[] = [];
  const remote = deps.runs.liveRuns().filter((run) => isRemoteRunOwner(run.ownerEpoch));
  // A lease whose run is no longer live goes, whatever ended it.
  deps.leases.prune(new Set(remote.map((run) => run.id)));
  for (const live of remote) {
    deps.leases.ensure(live.id, deps.bootAt);
    if (deps.leases.holds(live.id)) continue;
    const end = () => {
      let run = deps.runs.get(live.id);
      if (!run || run.ownerEpoch !== live.ownerEpoch) return false;
      if (run.status !== 'starting' && run.status !== 'started' && run.status !== 'running') {
        return false;
      }
      deps.markChat?.(run.sessionId);
      const assumed = run.status === 'starting';
      if (assumed) run = deps.runs.move(run, 'started', { startedAt: deps.runs.stamp() });
      const stamp = deps.runs.stamp();
      deps.runs.move(run, 'ended', {
        ending: 'lost_contact',
        leaseUntil: null,
        endedAt: stamp,
        recoveryDecidedAt: stamp,
        endingDetail: {
          ...run.endingDetail,
          delivery: 'unknown',
          ...(assumed ? { assumedHandedOver: true as const } : {}),
        },
      });
      return true;
    };
    let done: boolean;
    try {
      done = deps.runs.transaction(end);
    } catch (error) {
      logger.warn('[RemoteRuns] could not end a run out of contact; the next pass tries again', {
        runId: live.id,
        error: (error as Error).name,
      });
      continue;
    }
    // Held in memory, so let go only once the end has committed, as every other path does.
    if (done) {
      deps.leases.drop(live.id);
      deps.release(live.id);
      ended.push(live.id);
    }
  }
  return ended;
}
