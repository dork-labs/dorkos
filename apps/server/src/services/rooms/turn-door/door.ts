/**
 * The door a room's turns start through: the turn port's space face, as the
 * rooms domain may reach it (spec `turns-survive-restarts` §3.10 T10a,
 * DOR-5221). The rooms domain imports nothing from `services/runs` or from
 * turn code; startup registers this seat once the run record is installed,
 * as it registers the outbox leases (`handoff/outbox/outbox-leases.ts`).
 *
 * A room starts its turn with `handOver` (`handOverTurn`), so a refusal comes
 * back in the same call, and reads it through `watchSessionEvents`.
 *
 * @module services/rooms/turn-door/door
 */
import type { SessionEvent } from '@dorkos/shared/session-stream';
import type { HandOverNowAnswer } from '@dorkos/shared/turn-hand-over';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import type { InterruptReceipt } from '@dorkos/shared/types';

/** What a room's turn needs of the turn port. */
export interface RoomTurnDoor {
  /**
   * Save the run and hand it over now (`handOverTurn`).
   *
   * @param input - The turn.
   * @param opts.runId - The run's id, minted by the room so it can watch first.
   */
  handOver(input: StartTurnInput, opts: { runId: string }): Promise<HandOverNowAnswer>;
  /**
   * Hear the run's turn: its chat events, then its end (`watchSessionEvents`).
   *
   * @param runId - The run.
   * @param hear - Each event of the turn.
   * @param ended - Once, when the events are over; with the error that cut them short.
   */
  watchSessionEvents(
    runId: string,
    hear: (event: SessionEvent) => void,
    ended: (err?: Error) => void
  ): () => void;
  /**
   * Stop the run's turn (`stopTurn`), asking again once a launch under way starts.
   *
   * @param runId - The run.
   */
  stopTurn(runId: string): Promise<InterruptReceipt | undefined>;
  /**
   * Whether the run's turn is parked on a person (`waitsOnPerson`).
   *
   * @param runId - The run.
   */
  waitsOnPerson(runId: string): boolean;
  /**
   * Take back a run that has not started (`withdraw`).
   *
   * @param runId - The run.
   * @param why - Kept on the run.
   */
  withdraw(runId: string, why: string): boolean;
}

let current: RoomTurnDoor | undefined;

/**
 * Register the door, or take it away (`undefined`).
 *
 * @param door - The turn port's space face, as rooms reach it.
 */
export function setRoomTurnDoor(door: RoomTurnDoor | undefined): void {
  current = door;
}

/** The registered door, or `undefined` before startup installed the run record. */
export function roomTurnDoor(): RoomTurnDoor | undefined {
  return current;
}
