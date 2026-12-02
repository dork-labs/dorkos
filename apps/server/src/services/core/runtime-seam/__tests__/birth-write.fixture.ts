/**
 * Shared setup for the session birth write tests: the database each case runs
 * on, the sources it reserves, and the reads its assertions make.
 *
 * @module services/core/runtime-seam/tests/birth-write-fixture
 */
import { expect } from 'vitest';
import {
  agents,
  authors,
  chatMessages,
  eq,
  sessionBirthAllocations,
  sessionLocations,
  sessionMetadata,
  type Db,
  type DbTransaction,
} from '@dorkos/db';
import { chatClientId } from '@dorkos/shared/chat-client-id';
import {
  SessionBirthWriteError,
  withSessionBirthWrite,
  type RoomSeatBirthWriteContext,
  type SessionBirthWriteContext,
} from '../session-birth-write.js';
import { MessageQueueStore } from '../../../session/message-queue-store.js';
import { RoomStore } from '../../../rooms/room-store.js';

/** The time every row in these cases is stamped with. */
export const stamp = '2026-11-19T00:00:00.000Z';
/** The chat every case is born or refused on. */
export const sessionId = 'new-chat';

let db: Db;
/** Point the helpers at the current case's database. */
export function useBirthDb(current: Db): void {
  db = current;
}

/** Reserve a person's saved-folder birth for the chat. */
export function locationBirth(): SessionBirthWriteContext {
  db.insert(sessionLocations)
    .values({ id: 'location', ownerId: 'person', cwd: '/project', createdAt: stamp })
    .run();
  db.insert(sessionBirthAllocations)
    .values({
      sessionId,
      version: 1,
      createdAt: stamp,
      sourceKind: 'person-location',
      ownerId: 'person',
      locationId: 'location',
    })
    .run();
  return {
    kind: 'person-location',
    sessionId,
    allocationCreatedAt: stamp,
    ownerId: 'person',
    locationId: 'location',
    cwd: '/project',
  };
}

/** Reserve a chat message's birth for the chat. */
export function receiptBirth(): SessionBirthWriteContext {
  db.insert(chatMessages)
    .values({
      id: 'receipt',
      toSessionId: sessionId,
      fromSessionId: 'sender',
      fromAgentPath: '/sender',
      fromAgentName: 'Sender',
      kind: 'message',
      text: 'hello',
      nonce: 'nonce',
      delivery: 'queue',
      status: 'queued',
      queueMessageId: 'queue',
      ceilingJson: '"runtime-default"',
      createdAt: stamp,
      updatedAt: stamp,
    })
    .run();
  db.insert(sessionBirthAllocations)
    .values({
      sessionId,
      version: 1,
      createdAt: stamp,
      sourceKind: 'internal',
      internalSource: {
        kind: 'chat-message',
        receiptId: 'receipt',
        queueMessageId: 'queue',
        fromSessionId: 'sender',
        mintedToSessionId: sessionId,
      },
    })
    .run();
  return {
    kind: 'chat-message',
    delivery: 'live-fresh',
    allocationCreatedAt: stamp,
    receiptId: 'receipt',
    queueMessageId: 'queue',
    fromSessionId: 'sender',
    fromAgentPath: '/sender',
  };
}

/** Bind a minted room seat for the chat and read its pending birth. */
export function seatBirth(): RoomSeatBirthWriteContext {
  db.insert(authors)
    .values({
      id: 'author',
      kind: 'agent',
      naturalKey: '/agent',
      displayName: 'Agent',
      createdAt: stamp,
    })
    .run();
  const room = new RoomStore(db);
  expect(room.bindRoomSession('room', 'author', sessionId, stamp, 'minted')).toBe(sessionId);
  expect(room.bindRoomSession('room', 'author', 'other-chat', stamp, 'minted')).toBe(sessionId);
  expect(allocations().map((row) => row.sessionId)).toEqual([sessionId]);
  return {
    kind: 'room-seat',
    roomId: 'room',
    authorId: 'author',
    agentPath: '/agent',
    ...new RoomStore(db).roomSeatBirth('room', 'author', sessionId)!,
  };
}

/** The fields a first insert is handed. */
export type BirthFields = { readonly modelLaunchState?: 'pending-v1' };
/** The original first insert, with the fields the transfer hands it. */
export function insertMetadata(tx: DbTransaction, fields: BirthFields) {
  return tx
    .insert(sessionMetadata)
    .values({
      sessionId,
      runtime: null,
      model: 'chosen',
      permissionMode: 'plan',
      createdAt: stamp,
      ...fields,
    })
    .run().changes;
}
/** The chat's metadata row, if any. */
export const metadata = () =>
  db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, sessionId)).get();
/** Every birth allocation. */
export const allocations = () => db.select().from(sessionBirthAllocations).all();

/** The write is refused: no metadata row, and the allocation stays unconsumed. */
export function expectRefused(
  context: SessionBirthWriteContext | undefined,
  write: (tx: DbTransaction, fields: BirthFields) => unknown = insertMetadata
) {
  const attempt = () => withSessionBirthWrite(db, sessionId, context, write);
  expect(attempt).toThrow(SessionBirthWriteError);
  expect(metadata()).toBeUndefined();
  expect(allocations()).toHaveLength(1);
}

/** Queues the receipt's message for `chat`, as sent by `sender`. */
export function enqueue(chat: string, sender = 'sender') {
  new MessageQueueStore(db).enqueue({
    id: 'queue',
    sessionId: chat,
    content: 'hello',
    clientId: chatClientId(sender),
  });
}

/** Registers the receipt's target agent at `projectPath` and names it in the allocation. */
export function targetAgentAt(projectPath: string) {
  db.insert(agents)
    .values({
      id: 'target',
      name: 'Target',
      runtime: 'codex',
      projectPath,
      registeredAt: stamp,
      updatedAt: stamp,
    })
    .run();
  db.update(sessionBirthAllocations)
    .set({
      internalSource: {
        kind: 'chat-message',
        receiptId: 'receipt',
        queueMessageId: 'queue',
        fromSessionId: 'sender',
        mintedToSessionId: sessionId,
        targetAgentId: 'target',
      },
    })
    .run();
}
