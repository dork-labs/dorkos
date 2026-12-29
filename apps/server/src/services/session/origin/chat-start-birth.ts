/**
 * A new chat's birth: the allocation that reserves its id, and the starter row
 * that says who started it, written in one transaction.
 *
 * The starter row is space data (`session_started_by`), so this computer-side
 * file names no space table: it writes the row through {@link ChatStarterRows},
 * a port the space side's started-by store registers at boot
 * ({@link setChatStarterRows}, spec `computer-side-starts-alone` §6, step C13).
 *
 * **The port is Mac-only, and C19 keeps it so.** It is registered only by the
 * Mac's own composition, and it is never a wire operation: a computer never
 * writes who started a chat. It inserts only a row whose birth the space minted
 * here, in the same transaction as the allocation, and deletes or matches only
 * that row. With no port registered a birth refuses; it never writes the row
 * any other way.
 *
 * @module services/session/origin/chat-start-birth
 */
import {
  eq,
  sessionBirthAllocations,
  sessionMetadata,
  sessionNativeBindings,
  type Db,
  type DbTransaction,
  type SessionBirthAllocation,
} from '@dorkos/db';
import type { StartedByInsert } from '@dorkos/shared/chat-origin';
import { primaryOf, queueKeyOf } from '../resolution/session-key-registry.js';

/** The exact new spin-off. A chatless start has no durable starter or parent. */
export interface ChatStartBirth {
  kind: 'chat-start';
  sessionId: string;
  allocationCreatedAt: string;
  /** Absent if a durable starter already reserved this destination. */
  mintAtFirstSettings?: (tx: DbTransaction) => void;
  /** The mode the new chat's settings must be saved at, or null for no such check. */
  permissionMode: string | null;
  /** Local starter store's generation check on the same transaction. */
  sourceIsCurrent(tx: DbTransaction, id: string, allocation?: SessionBirthAllocation): boolean;
}

/** The space side's starter rows, as a birth reaches them inside its own transaction. */
export interface ChatStarterRows {
  /** Write a new chat's starter row. */
  insertWithin(tx: DbTransaction, record: StartedByInsert): void;
  /** Delete a chat's starter row. */
  deleteWithin(tx: DbTransaction, sessionId: string): void;
  /**
   * Whether the chat's starter row is exactly this birth's: absent when the
   * birth has no starter, the same chat start when it has one.
   */
  matchesWithin(
    tx: DbTransaction,
    sessionId: string,
    starter: StartedByInsert | undefined
  ): boolean;
}

/** The registered rows, or `undefined` before the Mac's boot registers them. */
let starterRows: ChatStarterRows | undefined;

/**
 * Register (or clear) the space side's starter rows. Only the Mac's own
 * composition calls this; it is never a wire operation.
 *
 * @param rows - The rows, or `undefined` to clear them.
 */
export function setChatStarterRows(rows: ChatStarterRows | undefined): void {
  starterRows = rows;
}

/** The registered rows, or a refusal: a birth never writes the row another way. */
function rowsOrRefuse(): ChatStarterRows {
  if (!starterRows) throw new Error('No starter rows are registered, so a new chat cannot start.');
  return starterRows;
}

/** Reserve only a new destination, before any claim or first settings insert. */
function allocateChatStart(tx: DbTransaction, birth: ChatStartBirth): void {
  const id = birth.sessionId;
  if (
    primaryOf(id) !== id ||
    queueKeyOf(id) !== id ||
    tx.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get() ||
    tx.select().from(sessionNativeBindings).where(eq(sessionNativeBindings.sessionId, id)).get()
  )
    throw new Error('The new chat already has a session.');
  tx.insert(sessionBirthAllocations)
    .values({
      sessionId: id,
      version: 1,
      sourceKind: 'internal',
      createdAt: birth.allocationCreatedAt,
      internalSource: { kind: 'server-mint', owner: 'chat-start', mintedSessionId: id },
    })
    .run();
}

/** Check the same owner on consumption and on cancellation of a losing claim. */
function ownsChatStart(birth: ChatStartBirth, allocation: SessionBirthAllocation): boolean {
  return (
    allocation.sessionId === birth.sessionId &&
    allocation.version === 1 &&
    allocation.sourceKind === 'internal' &&
    allocation.createdAt === birth.allocationCreatedAt &&
    allocation.internalSource?.kind === 'server-mint' &&
    allocation.internalSource.owner === 'chat-start' &&
    allocation.internalSource.mintedSessionId === birth.sessionId
  );
}

function chatBirth(sessionId: string, record?: StartedByInsert): ChatStartBirth {
  const starter = record ? { ...record } : undefined;
  const birth: ChatStartBirth = {
    kind: 'chat-start',
    sessionId,
    allocationCreatedAt: starter?.createdAt ?? new Date().toISOString(),
    mintAtFirstSettings: starter ? undefined : (tx) => allocateChatStart(tx, birth),
    permissionMode: starter?.permissionMode ?? null,
    sourceIsCurrent(tx, id, allocation) {
      if (id !== sessionId || (allocation && !ownsChatStart(birth, allocation))) return false;
      // No rows to read means the birth cannot be shown current: refuse.
      return starterRows?.matchesWithin(tx, sessionId, starter) ?? false;
    },
  };
  return Object.freeze(birth);
}

/**
 * A birth whose chat is saved at `mode`. The start record states the level the
 * chat runs at, which follows its agent, so the saved mode is named apart from it.
 *
 * @param birth - The reserved birth.
 * @param mode - The mode the start was granted, which its settings must hold.
 */
export function birthSavedAt(birth: ChatStartBirth, mode: string): ChatStartBirth {
  return Object.freeze({ ...birth, permissionMode: mode });
}

/** A start with no recorded starter mints at the first settings write itself. */
export function chatlessStartBirth(sessionId: string): ChatStartBirth {
  return chatBirth(sessionId);
}

/**
 * Reserve a genuinely new chat and its starter row atomically. The caller
 * announces the start once this returns.
 *
 * @param db - The DorkOS database.
 * @param record - The new chat's start.
 * @throws When the record is not a new chat start, the id is taken, or no starter rows are registered.
 */
export function insertChatStart(db: Db, record: StartedByInsert): ChatStartBirth {
  if (record.kind !== 'chat' || record.carried || record.extensionId !== null)
    throw new Error('Expected a new chat start.');
  const rows = rowsOrRefuse();
  const birth = chatBirth(record.sessionId, record);
  db.transaction(
    (tx) => {
      rows.insertWithin(tx, record);
      allocateChatStart(tx, birth);
    },
    { behavior: 'immediate' }
  );
  return birth;
}

/**
 * A held claim or refused launch releases only the reservation it made.
 *
 * @param db - The DorkOS database.
 * @param birth - The birth {@link insertChatStart} returned.
 * @throws When no starter rows are registered.
 */
export function cancelChatStart(db: Db, birth: ChatStartBirth): void {
  const rows = rowsOrRefuse();
  db.transaction(
    (tx) => {
      const id = birth.sessionId;
      const allocation = tx
        .select()
        .from(sessionBirthAllocations)
        .where(eq(sessionBirthAllocations.sessionId, id))
        .get();
      if (birth.mintAtFirstSettings || !birth.sourceIsCurrent(tx, id, allocation)) return;
      if (allocation) {
        tx.delete(sessionBirthAllocations).where(eq(sessionBirthAllocations.sessionId, id)).run();
      }
      rows.deleteWithin(tx, id);
    },
    { behavior: 'immediate' }
  );
}
