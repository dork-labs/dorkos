/**
 * How a room hears the end of a turn that ran on another computer (spec
 * `space-computer-contract` §9; step W20). A turn on this computer is read from
 * its chat's own events (`watchRunSessionEvents`). A turn elsewhere has none
 * here: its computer reports only what became of the run. So its end is read
 * from the run record, and the room lets the agent's seat go then instead of
 * waiting out its limit.
 *
 * @module services/runs/remote-runs/room-turns/remote-turn-end
 */
import type { SessionEvent } from '@dorkos/shared/session-stream';
import type { TurnRun } from '../../run-store.js';
import { isRemoteRunOwner } from '../../wire-receipts/remote-owner.js';

/** Hears a run's chat events, then their end; answers how to stop listening. */
type WatchTurn = (
  runId: string,
  hear: (event: SessionEvent) => void,
  ended: (err?: Error) => void
) => () => void;

/** A run that is over, whichever way. */
const OVER: ReadonlySet<TurnRun['status']> = new Set([
  'ended',
  'settled',
  'cancelled',
  'superseded',
]);

/**
 * The end of a run's turn, as its chat would have told it.
 *
 * @param run - The run, which ended after it was sent.
 */
function endOf(run: TurnRun): SessionEvent {
  if (run.ending === 'completed') return { type: 'turn_end', seq: 0 };
  if (run.ending === 'stopped') return { type: 'turn_end', seq: 0, stopWasRequested: true };
  return { type: 'turn_end', seq: 0, terminalReason: 'error' };
}

/**
 * The watch a room reads its turn by, that also hears a turn elsewhere end.
 * A turn on this computer is heard exactly as `here` tells it.
 *
 * @param here - The watch of this computer's own turns.
 * @param watchRun - Hears every committed change of one run.
 */
export function withRemoteEnds(
  here: WatchTurn,
  watchRun: (hear: (run: TurnRun) => void, filter: { runId: string }) => () => void
): WatchTurn {
  return (runId, hear, ended) => {
    const offHere = here(runId, hear, ended);
    let elsewhere = false;
    let over = false;
    const offRun = watchRun(
      (run) => {
        if (over) return;
        if (!OVER.has(run.status)) {
          // Back in line it keeps what it was; sent again, it is where it goes now.
          if (run.status !== 'queued') elsewhere = isRemoteRunOwner(run.ownerEpoch);
          return;
        }
        over = true;
        if (!elsewhere && !isRemoteRunOwner(run.ownerEpoch)) return;
        // One that never started has no turn to end: its events are simply over.
        if (run.status === 'ended' || run.status === 'settled') hear(endOf(run));
        ended();
      },
      { runId }
    );
    return () => {
      offRun();
      offHere();
    };
  };
}
