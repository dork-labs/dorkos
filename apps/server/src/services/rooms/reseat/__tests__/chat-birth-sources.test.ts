/**
 * The local chat-birth sources against the shared `ChatBirthSources` conformance suite (C19),
 * and the registry they hand themselves into when they load.
 */
import { describe, expect, it } from 'vitest';
import { agents, authors, chatMessages, roomSessions, sessionMetadata, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { chatBirthSourcesConformance } from '@dorkos/test-utils/chat-birth-sources-conformance';
import { chatBirthSources, registeredTurnStartHooks } from '@dorkos/shared/turn-start-hooks';
import '../chat-birth-sources.js';

const STAMP = '2026-12-01T00:00:00.000Z';

/** A fresh database with the local sources over it, and how to seed what they read. */
function makeHarness() {
  const db: Db = createTestDb();
  return {
    sources: chatBirthSources(),
    tx: db,
    seedAgent: (row: { id: string; projectPath: string; registeredAt: string; runtime: string }) =>
      void db
        .insert(agents)
        .values({ ...row, name: 'Demo Agent', updatedAt: row.registeredAt })
        .run(),
    seedRoomSeat: (
      roomId: string,
      authorId: string,
      row: { sessionId: string; createdAt: string }
    ) =>
      void db
        .insert(roomSessions)
        .values({ roomId, authorId, ...row })
        .run(),
    seedAuthor: (id: string, row: { kind: string; naturalKey: string; retiredAt: string | null }) =>
      void db
        .insert(authors)
        .values({ id, ...row, displayName: 'Demo', createdAt: STAMP })
        .run(),
    seedChatReceipt: (
      id: string,
      row: {
        toSessionId: string;
        fromSessionId: string;
        fromAgentPath: string;
        queueMessageId: string | null;
        deliveryRoute: 'chat' | 'seat';
      }
    ) =>
      void db
        .insert(chatMessages)
        .values({
          id,
          ...row,
          fromAgentName: 'Sender',
          kind: 'message',
          text: 'hello',
          nonce: 'nonce-demo',
          delivery: 'queue',
          status: 'queued',
          ceilingJson: '"runtime-default"',
          createdAt: STAMP,
          updatedAt: STAMP,
        })
        .run(),
    seedChat: (sessionId: string) =>
      void db.insert(sessionMetadata).values({ sessionId, runtime: null, createdAt: STAMP }).run(),
  };
}

chatBirthSourcesConformance('the local chat-birth sources — conformance', makeHarness);

describe('the local chat-birth sources', () => {
  it('hand themselves in when they load', () => {
    expect(registeredTurnStartHooks().has('chat-birth-sources')).toBe(true);
  });
});
