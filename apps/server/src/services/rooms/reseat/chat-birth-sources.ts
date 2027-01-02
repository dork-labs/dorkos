/**
 * The space rows a chat's birth re-reads inside its own transaction (spec
 * `computer-side-starts-alone` §5.8, C19): the agent registration, the room seat and its
 * author, a chat message's receipt, a person draft's saved source, and the connected-app choices a
 * continuing chat keeps. The computer reads them
 * through `chatBirthSources()` and never names these tables. Handed in when this module loads;
 * `required-launch-store.ts` imports it so it loads wherever the runtime registry does.
 *
 * @module services/rooms/reseat/chat-birth-sources
 */
import {
  agents,
  and,
  authors,
  chatMessages,
  eq,
  roomSessions,
  sessionDraftSources,
  type Db,
  type DbTransaction,
} from '@dorkos/db';
import { carryConnectionChoices, dropConnectionChoices } from './carried-connections.js';
import { provideChatBirthSources, type ChatBirthSources } from '@dorkos/shared/turn-start-hooks';

/** The local database's chat-birth reads, the same queries the computer made before C19. */
const localChatBirthSources: ChatBirthSources<Db | DbTransaction> = {
  agent: (tx, agentId) => tx.select().from(agents).where(eq(agents.id, agentId)).get(),
  sessionHasRoomSeat: (tx, sessionId) =>
    Boolean(tx.select().from(roomSessions).where(eq(roomSessions.sessionId, sessionId)).get()),
  roomSeat: (tx, roomId, authorId) =>
    tx
      .select()
      .from(roomSessions)
      .where(and(eq(roomSessions.roomId, roomId), eq(roomSessions.authorId, authorId)))
      .get(),
  author: (tx, authorId) => tx.select().from(authors).where(eq(authors.id, authorId)).get(),
  chatReceipt: (tx, receiptId) =>
    tx.select().from(chatMessages).where(eq(chatMessages.id, receiptId)).get(),
  draftSource: (tx, sessionId) =>
    tx.select().from(sessionDraftSources).where(eq(sessionDraftSources.sessionId, sessionId)).get(),
  recordDraftSource: (tx, row) => tx.insert(sessionDraftSources).values(row).run().changes,
  retireDraftSource: (tx, sessionId) =>
    tx.delete(sessionDraftSources).where(eq(sessionDraftSources.sessionId, sessionId)).run()
      .changes,
  carryConnectionChoices,
  dropConnectionChoices,
};

provideChatBirthSources(localChatBirthSources);
