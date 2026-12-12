/**
 * The `chat_rekeyed` writer (spec `computer-side-starts-alone` §5.5, step C13):
 * when a chat's id changes, the space side moves its own rows from the old id
 * to the new one. Who started the chat (and whom it started), when you last
 * touched it, and the task run and beat that name it all move in one
 * transaction, so they move together or not at all.
 *
 * **The space decides, from its own data, never from the record** (security
 * M3). A re-key's destination must be free or the computer's own alias:
 *
 * - **Requiredness.** The writer reads the required launch for both ids
 *   itself. When the space holds either id to one, the record must say
 *   `required`; a record that says it is not is refused. `required` only
 *   chooses what a refusal does: a required re-key throws, inside the re-key's
 *   own transaction, so the whole re-key rolls back; any other is refused and
 *   logged.
 * - **The owned alias** is computed here, from the required launch, exactly as
 *   the computer's recovery check computes it: the new id is the launch's own
 *   destination.
 * - **The destination.** A required re-key's new id must be free of every
 *   space row (who started what, touches, task runs, beats, drafts, room
 *   seats) unless it is the owned alias, and a retired room seat or another
 *   room's seat is never free.
 * - **A re-key from another computer** is checked the same way whatever
 *   `required` says, and both ids must be placed: the old id on that computer,
 *   the new one on no computer or, as the owned alias, on that same computer.
 *   Until the space can place a chat (W14), it refuses every such re-key.
 *
 * **The plain re-key's lack of destination checks is a Mac-only property.** On
 * a Mac every chat is this computer's, and the only producers are its own
 * server code, renaming a chat to the id its runtime settled on; a plain
 * re-key there moves the rows as it always has.
 *
 * Listeners ({@link onChatRekeyed}) hear a re-key only once it has committed.
 * A plain re-key commits here. A required one commits with the computer's
 * re-key transaction it joined, so it is held until that transaction settles
 * ({@link chatRekeySettle}); one that rolls back is never heard.
 *
 * @module services/conversations/chat-origin/chat-rekey
 */
import {
  eq,
  heartbeatBeats,
  inArray,
  or,
  pulseRuns,
  roomSessionRetirements,
  roomSessions,
  sessionDraftSources,
  sessionStartedBy,
  sessionTouches,
  type Db,
  type DbTransaction,
} from '@dorkos/db';
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { logger } from '../../../lib/logger.js';
import type { RequiredRoomLaunch } from '../../rooms/reseat/required-launch-store.js';
import type { ChatRekeySettled } from '../../session/origin/rekey-moves.js';
import { SessionStartedByStore } from './session-started-by-store.js';
import { SessionTouchStore } from './session-touch-store.js';

/** One re-key, as the record reports it. */
export type ChatRekeyRecord = ComputerRecordOf<'chat_rekeyed'>;

/**
 * Where the space places a chat, from the reporting computer's view.
 *
 * @internal Exported for testing.
 */
export type ChatPlacement = 'reporter' | 'other' | 'none';

/** How the space places chats on computers. Absent until W14 builds it. */
export interface ChatPlacements {
  /**
   * Where a chat is placed.
   *
   * @param chatId - The chat.
   */
  of(chatId: string): ChatPlacement;
}

/** The space's own reads and moves the writer is handed at boot, from other domains. */
export interface ChatRekeyDeps {
  /**
   * The required launch that holds a chat (`RequiredRoomLaunchStore.forSession`), read in the
   * re-key's own transaction, or `null` when none does.
   */
  requiredLaunchOf(tx: DbTransaction, chatId: string): RequiredRoomLaunch | null;
  /** Moves a task run's and a beat's rows that name the chat (DOR-3703). */
  moveScheduledChats(tx: DbTransaction, fromChatId: string, toChatId: string): void;
  /** How the space places chats on computers; absent, a re-key from another computer is refused. */
  placements?: ChatPlacements;
  /**
   * Whether the space's own settle ({@link chatRekeySettle}) is the one the computer's re-key
   * settles through; absent or false, a re-key inside a transaction is refused (S-2).
   */
  settleRegistered?: () => boolean;
}

/** Where the record came from: this Mac's own server code, or another computer. */
export interface ChatRekeySource {
  /** Whether the record came from this Mac's in-process sink. */
  local: boolean;
}

/**
 * A re-key the space refuses.
 *
 * @internal Exported for testing.
 */
export class ChatRekeyRefusedError extends Error {
  /**
   * Say why.
   *
   * @param why - The reason, as a sentence.
   */
  constructor(why: string) {
    super(why);
    this.name = 'ChatRekeyRefusedError';
  }
}

type ChatRekeyListener = (fromChatId: string, toChatId: string) => void;

const listeners = new Set<ChatRekeyListener>();

/**
 * Re-keys written inside a computer's transaction that has not settled yet, by the connection
 * whose transaction joined them: only that transaction's settle hears or drops them (S-2).
 */
const held = new Map<object, Array<[string, string]>>();

/**
 * Hear each re-key once it has committed.
 *
 * @param listener - Called with the old id and the new one.
 * @returns A function that stops listening.
 */
export function onChatRekeyed(listener: ChatRekeyListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function tell(fromChatId: string, toChatId: string): void {
  for (const listener of listeners) {
    try {
      listener(fromChatId, toChatId);
    } catch (error) {
      logger.warn('[chat-rekey] a re-key listener failed; the re-key stands', {
        fromChatId,
        toChatId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/** Settles held re-keys: registered with the computer's re-key at boot (Mac only). */
export const chatRekeySettle: ChatRekeySettled = {
  committed(connection) {
    const settled = held.get(connection) ?? [];
    held.delete(connection);
    for (const [fromChatId, toChatId] of settled) tell(fromChatId, toChatId);
  },
  abandoned(connection) {
    held.delete(connection);
  },
};

/**
 * Why the new id is not free, or `undefined` when it is.
 *
 * @param tx - The open transaction.
 * @param from - The old id.
 * @param to - The new id.
 * @param required - The required launch that holds the old id, if any.
 * @param ownedAlias - Whether the new id is that launch's own destination.
 */
export function destinationRefusal(
  tx: DbTransaction,
  from: string,
  to: string,
  required: RequiredRoomLaunch | null,
  ownedAlias: boolean
): string | undefined {
  if (
    tx
      .select()
      .from(roomSessionRetirements)
      .where(eq(roomSessionRetirements.retiredSessionId, to))
      .get()
  ) {
    return 'Recovery destination is a retired room identity.';
  }
  const bindings = tx.select().from(roomSessions).where(eq(roomSessions.sessionId, to)).all();
  if (
    bindings.some(
      (binding) =>
        !ownedAlias ||
        binding.roomId !== required?.roomId ||
        binding.authorId !== required?.authorId
    )
  ) {
    return 'Recovery destination belongs to an independent room binding.';
  }
  // The computer's rekey reads drafts too (`assertNoOutstandingRekeyBirth`) until C19 moves
  // chat birth; this is the space's own check, which a computer's re-key cannot skip.
  if (
    tx
      .select({ sessionId: sessionDraftSources.sessionId })
      .from(sessionDraftSources)
      .where(inArray(sessionDraftSources.sessionId, [from, to]))
      .get()
  ) {
    return 'A saved-folder draft must bind before rekeying.';
  }
  if (ownedAlias) return undefined;
  const occupied =
    tx
      .select()
      .from(sessionStartedBy)
      .where(or(eq(sessionStartedBy.sessionId, to), eq(sessionStartedBy.startedBySessionId, to)))
      .get() ||
    tx.select().from(sessionTouches).where(eq(sessionTouches.sessionId, to)).get() ||
    tx.select().from(pulseRuns).where(eq(pulseRuns.sessionId, to)).get() ||
    tx.select().from(heartbeatBeats).where(eq(heartbeatBeats.turnSessionId, to)).get();
  return occupied ? 'Recovery destination is independently occupied.' : undefined;
}

/**
 * Why a re-key from another computer may not place its ids, or `undefined` when it may.
 *
 * @param placements - How the space places chats; absent refuses.
 * @param from - The old id.
 * @param to - The new id.
 * @param ownedAlias - Whether the new id is the old id's required launch's own destination.
 */
export function placementRefusal(
  placements: ChatPlacements | undefined,
  from: string,
  to: string,
  ownedAlias: boolean
): string | undefined {
  if (!placements) return 'The space cannot place a computer’s chats yet.';
  if (placements.of(from) !== 'reporter') return 'The old id is not placed on that computer.';
  // The owned alias is that computer's own; any other new id is no computer's yet.
  if (placements.of(to) !== (ownedAlias ? 'reporter' : 'none')) {
    return 'The new id is neither unplaced nor that computer’s own alias.';
  }
  return undefined;
}

/**
 * Open the re-key writer over the database.
 *
 * @param db - The DorkOS database. A required re-key's own transaction is on the same database, so the moves join it.
 * @param deps - The required launch reader, the scheduled chats' move, and chat placement.
 * @returns Writes one re-key; throws {@link ChatRekeyRefusedError} to refuse it.
 */
export function createChatRekey(
  db: Db,
  deps: ChatRekeyDeps
): (record: ChatRekeyRecord, source: ChatRekeySource) => void {
  const startedBy = new SessionStartedByStore(db);
  const touches = new SessionTouchStore(db);
  return (record, source) => {
    const { fromChatId: from, toChatId: to } = record;
    if (from === to) return;
    const joined = db.$client.inTransaction;
    // A joined re-key is heard only when its own transaction settles: only a required one has a
    // settle, and only when the space's own settle is the registered one (S-2).
    if (joined && !record.required) {
      throw new ChatRekeyRefusedError('A plain re-key cannot join another transaction.');
    }
    if (joined && deps.settleRegistered?.() !== true) {
      throw new ChatRekeyRefusedError('No settle is registered for a re-key inside a transaction.');
    }
    db.transaction((tx) => {
      const required = deps.requiredLaunchOf(tx, from);
      const requiredTarget = deps.requiredLaunchOf(tx, to);
      if ((required || requiredTarget) && !record.required) {
        throw new ChatRekeyRefusedError('The space holds this chat to a required launch.');
      }
      if (record.required && (!required || (requiredTarget && requiredTarget.id !== required.id))) {
        throw new ChatRekeyRefusedError('Recovery alias requirements conflict.');
      }
      const ownedAlias =
        required !== null &&
        requiredTarget?.id === required.id &&
        required.destinationSessionId === to;
      if (!source.local) {
        const why = placementRefusal(deps.placements, from, to, ownedAlias);
        if (why) throw new ChatRekeyRefusedError(why);
      }
      // A plain re-key on this Mac moves as it always has; any other is checked.
      if (record.required || !source.local) {
        const why = destinationRefusal(tx, from, to, required, ownedAlias);
        if (why) throw new ChatRekeyRefusedError(why);
      }
      startedBy.moveWithin(tx, from, to);
      touches.moveWithin(tx, from, to);
      deps.moveScheduledChats(tx, from, to);
    });
    if (joined) held.set(db.$client, [...(held.get(db.$client) ?? []), [from, to]]);
    else tell(from, to);
  };
}
