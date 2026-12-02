/**
 * Closing a one-on-one chat's targeted canvas writes at its run's end, kept
 * out of `rooms/index.ts`, which stays under the size rule.
 *
 * @module server/services/rooms/canvas/targeted-turn-end
 */
import type { SpaceTurnPort } from '../../runs/index.js';
import type { RoomCanvasService } from './room-canvas-service.js';

/**
 * Close a one-on-one chat's targeted canvas writes when its run ends (spec
 * `canvas-agent-seat` §9; read from the run record, `turns-survive-restarts`
 * §3.4.1). A ONE-ON-ONE session has no turn id — that lives under
 * `session.roomTurn`, threaded from the room runner — so the id a targeted
 * write is charged and ledgered against is derived, and this is what ends it:
 * one coalesced line per room it wrote to, and fresh allowances for the next
 * run. A turn the agent woke into while its run was still live is part of that
 * run, so it shares the run's allowance.
 *
 * Each shell calls it once its run record is installed (`wireRooms`, and the
 * harness boot). It is a no-op for a chat that targeted nothing, which is
 * nearly all of them. A ROOM turn is
 * untouched: its own `turnId` is still finished by the runner's collector, and
 * `finishTargetedTurns` only ever closes ids in the `session:` namespace.
 *
 * @param turns - The space face.
 * @param canvas - The room service's canvas.
 * @returns Stops listening.
 */
export function finishTargetedTurnsAtRunEnd(
  turns: Pick<SpaceTurnPort, 'watch'>,
  canvas: Pick<RoomCanvasService, 'finishTargetedTurns'>
): () => void {
  return turns.watch((run) => {
    if (run.status === 'ended') canvas.finishTargetedTurns(run.sessionId);
  });
}
