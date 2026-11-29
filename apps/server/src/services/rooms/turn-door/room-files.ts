/**
 * The `room-files` preparation (spec `turns-survive-restarts` §3.2, T10a): a
 * room turn's worktree refresh, run when the turn launches. A request names it
 * as plain data (`prepare: { kind: 'room-files', roomId, authorId }`) and the
 * computer side's preparer registry resolves the name to this step, which
 * startup registers (`session/turn-port/preparers.ts`).
 *
 * The step itself is the one placement built for the turn
 * (`repo/room-launch-step.ts`), held here for the claim's (room, member) while
 * the turn is handed over, since one claim holds one turn at a time.
 *
 * @module services/rooms/turn-door/room-files
 */
import type { RoomContextFiles } from '@dorkos/shared/additional-context';

/** One turn's files step, as placement built it. */
type FilesStep = (sessionId: string) => Promise<{ files?: RoomContextFiles }>;

const steps = new Map<string, FilesStep>();

const keyOf = (roomId: string, authorId: string): string => `${roomId}\u0000${authorId}`;

/**
 * Hold a turn's files step until its launch asks for it.
 *
 * @param roomId - The room.
 * @param authorId - The member the turn runs as.
 * @param step - The step placement built.
 * @returns A function that lets it go, once the turn can no longer launch.
 */
export function holdRoomFilesStep(roomId: string, authorId: string, step: FilesStep): () => void {
  const key = keyOf(roomId, authorId);
  steps.set(key, step);
  return () => {
    if (steps.get(key) === step) steps.delete(key);
  };
}

/**
 * Run the files step held for a room and member (the registered preparer).
 * None held prepares nothing: the turn launches with what placement said.
 *
 * @param preparation - The named preparation.
 * @param preparation.roomId - The room.
 * @param preparation.authorId - The member the turn runs as.
 * @param sessionId - The chat the turn launches in.
 */
export async function runRoomFilesStep(
  preparation: { roomId: string; authorId: string },
  sessionId: string
): Promise<{ files?: RoomContextFiles }> {
  return (await steps.get(keyOf(preparation.roomId, preparation.authorId))?.(sessionId)) ?? {};
}
