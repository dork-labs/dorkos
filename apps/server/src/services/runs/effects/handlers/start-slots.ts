/**
 * The slots a run takes the moment admission lets it go (`start-turn.ts`).
 *
 * @module services/runs/effects/handlers/start-slots
 */
import type { TurnRun } from '../../run-store.js';
import type { StartPayload } from '../start-payload.js';

/**
 * The slots a `go` takes in the same synchronous step: the scheduler's cap, the
 * web chats' cap and, for a room trigger's run, the room's slot (T10b).
 */
export interface RunSlots {
  /**
   * Take what this run holds while it is let go.
   *
   * @param run - The run.
   * @param start - Its saved start, which names a room trigger's room and member.
   */
  claim(run: Pick<TurnRun, 'id' | 'origin'>, start?: Pick<StartPayload, 'roomTrigger'>): void;
  /**
   * Let it go: not taken, or the hand-over failed.
   *
   * @param runId - The run.
   */
  release(runId: string): void;
}
