/**
 * Each agent's standing Direct chat (rule S12, DOR-2997): the service, and the
 * one place the server builds and registers it.
 *
 * @module services/rooms/direct-chat
 */
import { setDirectNotesSource } from '../../session/context-assembler.js';
import { attemptKey, wordsReachedAgent } from '@dorkos/shared/run-schemas';
import type { SpaceTurnPort } from '../../runs/index.js';
import type { AuthorRegistry } from '../author-registry.js';
import { resolveOperatorAuthor } from '../operator-author.js';
import { ownerRoomViewerOrRefuse } from '../service/owner-room-viewer-or-wait.js';
import { DirectChats, type DirectChatRooms, type DirectChatsDeps } from './direct-chats.js';

export { DirectChats, DIRECT_NOTES_LIMIT } from './direct-chats.js';
export type { DirectChat, DirectChatRooms, DirectChatsDeps } from './direct-chats.js';

let active: DirectChats | null = null;

/**
 * Build the Direct chat service over the rooms graph, register it for the
 * routes, and hand turns their notes through it.
 *
 * @param deps.store - The rooms store.
 * @param deps.authors - The author registry.
 * @param deps.rooms - The room service, for opening a DM.
 * @param deps.turns - The space face, whose runs say when a turn's message
 *   reached the agent.
 * @returns The service.
 */
export function wireDirectChats(deps: {
  store: DirectChatsDeps['store'];
  authors: AuthorRegistry;
  rooms: DirectChatRooms;
  turns: Pick<SpaceTurnPort, 'watch'>;
}): DirectChats {
  const chats = new DirectChats({
    ...deps,
    operator: () => resolveOperatorAuthor(deps.authors),
    ownerViewer: () => ownerRoomViewerOrRefuse(deps.authors),
  });
  active = chats;
  setDirectNotesSource((sessionId) => chats.takeUnseen(sessionId));
  // The notes count as seen once the turn that carried them reached the agent.
  // A run the runtime opened carried none, so it never moves the cursor.
  // Once per attempt: a second reading of the same running run would mark
  // notes taken for the next message read early.
  const acted = new Map<string, string>();
  deps.turns.watch((run) => {
    if (!wordsReachedAgent(run) || acted.get(run.sessionId) === attemptKey(run)) return;
    acted.set(run.sessionId, attemptKey(run));
    chats.turnStarted(run.sessionId);
  });
  return chats;
}

/** The registered service, or `null` before the rooms graph is wired. */
export function getDirectChats(): DirectChats | null {
  return active;
}
