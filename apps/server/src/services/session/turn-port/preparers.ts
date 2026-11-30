/**
 * The work a turn does when it LAUNCHES, by name (spec `turns-survive-restarts`
 * §3.2, §3.3): a request names a preparation (`prepare`), never passes it as a
 * function, and this registry resolves the name on the computer side.
 *
 * One kind today, `room-files`: the room's worktree refresh for the member
 * before the turn runs, which answers the files section of the turn's room
 * context as it stands then (spec `agent-home-desk` §6.1). Startup registers
 * the rooms domain's step, so turn code imports nothing from rooms.
 *
 * @module services/session/turn-port/preparers
 */
import type { RoomContextFiles } from '@dorkos/shared/additional-context';
import type { TurnPreparation } from '@dorkos/shared/turn-port';

/** What a preparation answers: the files section, when the turn has one. */
export interface PreparedLaunch {
  files?: RoomContextFiles;
}

/** One preparation kind's work, given its plain request and the chat it launches in. */
export type TurnPreparer = (
  preparation: TurnPreparation,
  sessionId: string
) => Promise<PreparedLaunch>;

const preparers = new Map<TurnPreparation['kind'], TurnPreparer>();

/**
 * Register the work for one preparation kind; a second registration replaces the first.
 *
 * @param kind - The kind it prepares.
 * @param preparer - The work, or `undefined` to take it away.
 */
export function setTurnPreparer(
  kind: TurnPreparation['kind'],
  preparer: TurnPreparer | undefined
): void {
  if (preparer) preparers.set(kind, preparer);
  else preparers.delete(kind);
}

/**
 * Do a turn's named preparation. A kind nobody registered prepares nothing,
 * as a room with no files does: the turn launches with what placement said.
 *
 * @param preparation - The named preparation.
 * @param sessionId - The chat the turn launches in.
 */
export async function prepareTurnLaunch(
  preparation: TurnPreparation,
  sessionId: string
): Promise<PreparedLaunch> {
  return (await preparers.get(preparation.kind)?.(preparation, sessionId)) ?? {};
}
