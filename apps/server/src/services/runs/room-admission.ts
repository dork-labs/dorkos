/**
 * Admission's room rule (T10b, spec turns-survive-restarts §3.5 and §3.10): the
 * two ceilings a room has always kept, as slots taken at admission's `go`.
 *
 * The slots are the rooms domain's (`rooms/limits/room-slots.ts`), reached through a
 * seat startup registers, as the scheduler's cap is (`schedule-cap.ts`). A slot
 * belongs to its run, by the run's id: taking it twice is one slot, and a run
 * never waits behind its own. A room and member whose hold is taken makes a new
 * run wait `chat_busy`; an agent with no place left makes it wait `agent_busy`;
 * and among one agent's waiting room runs the lowest place goes first, but for a
 * run held by its own chat, so a room waiting on its own running turn never
 * keeps the agent's other rooms from a free place.
 *
 * @module services/runs/room-admission
 */
import type { RunStatus } from '@dorkos/shared/turn-port';
import type { AdmissionVerdict } from './admission.js';
import type { RoomHold } from './room-hold.js';
import type { RoomLine } from './room-line.js';
import type { RunStore, TurnRun } from './run-store.js';
import { isUndecided } from './run-types.js';

/** Who a slot is held for. */
export interface RoomSlotHolder {
  roomId: string;
  authorId: string;
  agentPath: string;
}

/** The rooms domain's slots, as admission and the record reach them. */
export interface RoomSlotSeat {
  /**
   * Whether this room and member's hold is taken by anything but `runId`.
   *
   * @param roomId - The room.
   * @param authorId - The agent member.
   * @param runId - The run asking; its own slot does not count.
   */
  holdTaken(roomId: string, authorId: string, runId: string): boolean;
  /**
   * How many of the agent's places are free, not counting `runId`'s own.
   *
   * @param agentPath - The agent's folder.
   * @param runId - The run asking.
   */
  placesLeft(agentPath: string, runId: string): number;
  /**
   * Whether a run holds a slot.
   *
   * @param runId - The run.
   */
  holds(runId: string): boolean;
  /**
   * Take a run's slot, in the same synchronous step as admission's `go`.
   *
   * @param runId - The run.
   * @param holder - The room, the member and the agent's folder.
   */
  take(runId: string, holder: RoomSlotHolder): void;
  /**
   * Let a run's slot go: its turn is over, it is back in line, or it was not taken.
   *
   * @param runId - The run.
   */
  release(runId: string): void;
  /**
   * Move a run's slot to another run in one step, freeing and waking nothing:
   * a dead run's place to its continuation (T10b-2). Nothing when `from` holds none.
   *
   * @param from - The run that holds it.
   * @param to - The run that takes it.
   */
  handOn(from: string, to: string): void;
  /**
   * Make the slots again after a restart, from the record: one for every live
   * room run. Called before the worker's first pass.
   *
   * @param holders - The live room runs and who they hold for.
   */
  rebuild(holders: ReadonlyArray<RoomSlotHolder & { runId: string }>): void;
  /**
   * A room trigger's run was made to wait on a slot (the held indicator).
   *
   * @param run - The run.
   * @param hold - What it holds.
   * @param reason - `chat_busy` or `agent_busy`.
   */
  waiting?(run: TurnRun, hold: RoomHold, reason: 'chat_busy' | 'agent_busy'): void;
}

/** The statuses a slot is held through, `queued` included: it is taken at `go`, before the launch. */
const HOLDING: ReadonlySet<RunStatus> = new Set(['queued', 'starting', 'started', 'running']);

/**
 * Let a run's slot go when its turn is over or it is back in line (its
 * `start_turn` is pending again), as the scheduler's cap does.
 *
 * @param seat - The slots.
 * @param run - The run, as moved.
 * @param from - The status it moved from.
 */
export function releaseRoomSlotOnMove(seat: RoomSlotSeat, run: TurnRun, from: RunStatus): void {
  if (!seat.holds(run.id)) return;
  // A run a restart cut keeps its place until recovery decides it (T10b-2): carried on,
  // the place goes to its continuation; not, recovery's decision lets it go.
  if (isUndecided(run)) return;
  // A continuation back in line keeps its chain's place, as its dead run did (T10b-2).
  const backInLine = run.status === 'queued' && from !== 'queued' && run.continuesRunId === null;
  if (!HOLDING.has(run.status) || backInLine) seat.release(run.id);
}

/**
 * The room rule for one room trigger's run: a wait, or `undefined` to go on.
 *
 * @param run - The run admission is asked about.
 * @param hold - What it holds.
 * @param deps - The slots, the line and the record.
 */
export function roomTriggerVerdict(
  run: TurnRun,
  hold: RoomHold,
  deps: { seat: RoomSlotSeat; line: RoomLine; runs: RunStore }
): Extract<AdmissionVerdict, { wait: unknown }> | undefined {
  const { seat, line } = deps;
  if (seat.holds(run.id)) return undefined;
  if (seat.holdTaken(hold.roomId, hold.authorId, run.id)) return { wait: 'chat_busy' };
  const ahead = line
    .waiting()
    .find(
      (other) =>
        other.run.id !== run.id &&
        !seat.holds(other.run.id) &&
        other.hold.agentPath === hold.agentPath &&
        (other.run.agentPlace ?? 0) < (run.agentPlace ?? 0) &&
        other.due &&
        !heldByItsChat(other.run, other.hold, deps)
    );
  if (ahead || seat.placesLeft(hold.agentPath, run.id) <= 0) return { wait: 'agent_busy' };
  return undefined;
}

/** A waiting room run its own chat holds back: its member's hold, a live run, or a restart. */
function heldByItsChat(
  run: TurnRun,
  hold: RoomHold,
  deps: { seat: RoomSlotSeat; runs: RunStore }
): boolean {
  if (run.waitReason === 'held_after_restart') return true;
  if (deps.seat.holdTaken(hold.roomId, hold.authorId, run.id)) return true;
  const live = deps.runs.liveRunOf(run.sessionId);
  return live !== undefined && live.id !== run.id;
}
