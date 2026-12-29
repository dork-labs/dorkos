/**
 * A stop recorded on a run while its start was on its way to another computer
 * (spec `space-computer-contract` §5.2 "The per-run stop"; W16, W17). The
 * port's own stop leaves a `starting` run to its start and sends nothing, so
 * whoever learns that the computer holds the run sends it: the start's answer
 * (`start-remote.ts`), or, when that answer never came, the first status that
 * lists the run as held (`status-handler.ts`). A person's stop is never
 * dropped, and nor is a pause's: it asks the same of the turn (W18).
 *
 * A stop with no receipt is sent, and what an `unconfirmed` one still owes is
 * the face's (`remote-stops.ts`), which also joins a stop already on its way.
 * A restart of the home forgets what the face owed, so an `unconfirmed` stop
 * no face of this process was asked for is sent again too (W18), with no
 * second receipt. One the computer confirmed never is.
 *
 * @module services/runs/remote-runs/late-stops
 */
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import type { RunStore } from '../run-store.js';
import { writeStopReceipt } from '../run-stops.js';
import type { RemoteLeases } from './remote-lease.js';

/**
 * Send a held run's stop that no door has sent yet, and write its receipt on
 * each request it answers. A receipt that comes after the run changed owner or
 * was sent again writes nothing.
 *
 * @param deps - The run record and the home's leases.
 * @param runId - The run its computer holds.
 * @param stop - Stop the run through its computer's face.
 * @param tried - Whether this process's face was already asked to stop the
 *   run; without it, an `unconfirmed` stop is left to the face.
 */
export async function sendLateStop(
  deps: {
    readonly runs: Pick<RunStore, 'get' | 'transaction' | 'annotate'>;
    readonly leases: Pick<RemoteLeases, 'currentSend'>;
  },
  runId: string,
  stop: (runId: string) => Promise<InterruptReceipt>,
  tried: (runId: string) => boolean = () => true
): Promise<void> {
  const run = deps.runs.get(runId);
  const asks = run?.endingDetail.stopRequests ?? [];
  const unsent = asks.filter((ask) => ask.outcome === undefined);
  const confirmed = asks.some((ask) => ask.outcome === 'acked' || ask.outcome === 'closed');
  const lost = !confirmed && asks.some((ask) => ask.outcome === 'unconfirmed') && !tried(runId);
  if (unsent.length === 0 && !lost) return;
  const send = deps.leases.currentSend(runId);
  const receipt = await stop(runId);
  if (deps.runs.get(runId)?.ownerEpoch !== run?.ownerEpoch) return;
  if (deps.leases.currentSend(runId) !== send) return;
  for (const ask of unsent)
    writeStopReceipt(deps.runs, { runId, at: ask.at, via: ask.via }, receipt);
}
