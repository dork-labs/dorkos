/**
 * A room's side turn (a hand-off, a welcome back, a private message) handed
 * over now to another computer (spec `space-computer-contract` §9; step W20).
 * Its caller holds the agent's seat and answers somebody, so it may not wait in
 * line: it hears that the turn is there, or that it was refused as busy and may
 * ask again within its own time. Nothing stays queued behind that answer.
 *
 * @module services/runs/remote-runs/room-turns/sent-now
 */
import type { StartTurns } from '../../effects/start-turns.js';
import type { TurnRun } from '../../run-store.js';

/**
 * How long a side turn waits to be sent before it is taken back.
 *
 * @internal Exported for testing.
 */
export const SENT_NOW_WAIT_MS = 60_000;

/**
 * Whether a run is a room's side turn: the room's only kind that is saved as
 * one that ends rather than waits for a busy chat.
 *
 * @param run - The run.
 * @param start - Its saved start.
 */
export function isRoomSideTurn(
  run: Pick<TurnRun, 'origin'>,
  start: { endIfBusy?: boolean } | undefined
): boolean {
  return run.origin?.kind === 'room' && start?.endIfBusy === true;
}

/**
 * Wait until a side turn the `start_turn` handler is sending has gone, or is
 * refused. One still in line when the time is up is cancelled; one already on
 * its way counts as gone, since the other computer may have it.
 *
 * @param deps - The runs, the record's watch and the saved starts.
 * @param runId - The run, just left to the handler.
 * @returns Whether the other computer has it.
 */
export function sentNow(
  deps: {
    runs: { get(runId: string): TurnRun | undefined };
    port: {
      watch(hear: (run: TurnRun) => void, filter: { runId: string }): () => void;
    };
    starts: Pick<StartTurns, 'cancel'>;
  },
  runId: string
): Promise<boolean> {
  return new Promise((resolve) => {
    let off: () => void = () => undefined;
    const answer = (went: boolean): void => {
      clearTimeout(timer);
      off();
      resolve(went);
    };
    const look = (run: TurnRun | undefined): void => {
      if (run?.status === 'queued' || run?.status === 'starting') return;
      answer(run !== undefined && run.status !== 'cancelled' && run.status !== 'superseded');
    };
    const timer = setTimeout(() => {
      if (deps.runs.get(runId)?.status === 'queued') deps.starts.cancel(runId, 'refused_busy');
      const now = deps.runs.get(runId);
      answer(now !== undefined && now.status !== 'cancelled' && now.status !== 'superseded');
    }, SENT_NOW_WAIT_MS);
    timer.unref?.();
    off = deps.port.watch(look, { runId });
    look(deps.runs.get(runId));
  });
}
