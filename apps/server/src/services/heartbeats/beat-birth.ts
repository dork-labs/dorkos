import {
  and,
  eq,
  heartbeatBeats,
  isNull,
  roomSessions,
  sessionBirthAllocations,
  sessionMetadata,
  type Db,
  type DbTransaction,
} from '@dorkos/db';
import type { BeatChat } from './beat-chat.js';

/** A local binding owner checks that this key is fresh inside the beat's transaction. */
export type CheckFreshBeatChat = (tx: DbTransaction, sessionId: string) => void;

/** A beat can move accounts and take a second chat in the same day. */
export function beatChatStartKey(beatId: string, date: string, sessionId: string): string {
  return `heartbeat:${beatId}:${date}:${sessionId}`;
}

/** Attach only the final fresh selection, after account preview, to the still-open beat. */
export function reserveBeatChat(
  db: Db,
  beatId: string,
  chat: BeatChat,
  checkFreshChat: CheckFreshBeatChat
): string {
  const { sessionId, date } = chat;
  return db.transaction(
    (tx) => {
      checkFreshChat(tx, sessionId);
      if (
        !chat.isNew ||
        tx.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, sessionId)).get() ||
        tx.select().from(roomSessions).where(eq(roomSessions.sessionId, sessionId)).get()
      )
        throw new Error('This heartbeat chat already exists.');
      const beat = tx
        .update(heartbeatBeats)
        .set({ turnSessionId: sessionId })
        .where(and(eq(heartbeatBeats.id, beatId), isNull(heartbeatBeats.endedAt)))
        .returning({ agentId: heartbeatBeats.agentId })
        .get();
      if (!beat) throw new Error('This heartbeat has ended.');
      tx.insert(sessionBirthAllocations)
        .values({
          sessionId,
          version: 1,
          createdAt: new Date().toISOString(),
          sourceKind: 'internal',
          internalSource: {
            kind: 'heartbeat',
            agentId: beat.agentId,
            chatDate: date,
            mintedSessionId: sessionId,
          },
        })
        .run();
      return beatChatStartKey(beatId, date, sessionId);
    },
    { behavior: 'immediate' }
  );
}
