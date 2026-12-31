/**
 * The server's record of what chats sent each other (spec `spin-off-chats`,
 * ADR 261009-171114), kept in `chat_messages`, `chat_agent_dms` and
 * `chat_read_cursors`.
 *
 * Synchronous (better-sqlite3), like the queue store beside it: the stamp that
 * puts a sender on a received message runs on every history read and every
 * live `turn_start`, and the dispatcher's launch reads a queued row's ceiling
 * from here in the same beat it starts the turn.
 *
 * @module services/conversations/chat-messages/chat-message-store
 */
import {
  and,
  asc,
  chatAgentDms,
  chatMessages,
  chatReadCursors,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  or,
  type ChatMessageRow,
  type Db,
} from '@dorkos/db';
import type {
  ChatDelivery,
  ChatMessageKind,
  ChatMessageStatus,
} from '@dorkos/shared/chat-messages';
import * as receipts from './sending/chat-message-birth.js';
import { HandoffOutboxStore } from '../../rooms/handoff/outbox/handoff-outbox-store.js';

const ACTIVE_ASK_KINDS: readonly ChatMessageKind[] = ['message', 'start'];
const ACTIVE_ASK_STATUSES: readonly ChatMessageStatus[] = ['working', 'delivered', 'steered'];

/** Only an actually read, still-unanswered question can exempt an answer from a new notice. */
export function isActiveChatAsk(row: ChatMessageRow | null | undefined): row is ChatMessageRow {
  return (
    row != null && ACTIVE_ASK_KINDS.includes(row.kind) && ACTIVE_ASK_STATUSES.includes(row.status)
  );
}

/** A chat message as the store writes it. */
export interface NewChatMessage extends Partial<
  Pick<
    ChatMessageRow,
    | 'deliveryRoute'
    | 'seatRoomId'
    | 'seatAuthorId'
    | 'seatJoinedAt'
    | 'seatSessionId'
    | 'chainOrigin'
  >
> {
  /** The receipt id. */
  id: string;
  /** The receiving chat. */
  toSessionId: string;
  /** The sending chat. */
  fromSessionId: string;
  /** The sending agent's home. */
  fromAgentPath: string;
  /** The sending agent's Mesh id, or null. */
  fromAgentId: string | null;
  /** The sending agent's name. */
  fromAgentName: string;
  /** The sending chat's title, or null. */
  fromChatTitle: string | null;
  /** What it is. */
  kind: ChatMessageKind;
  /** The words. */
  text: string;
  /** The one-line label, or null. */
  summary: string | null;
  /** The fence nonce, or null for a stop. */
  nonce: string | null;
  /** How it was asked to arrive. */
  delivery: ChatDelivery;
  /** Where it starts. */
  status: ChatMessageStatus;
  /** The dispatcher's message id, or null. */
  queueMessageId: string | null;
  /** The ceiling, as JSON. */
  ceilingJson: string;
  /** The chat message this answers, or null. */
  replyToId: string | null;
}

/** What may change on a chat message after it is written. */
export type ChatMessagePatch = Partial<
  Pick<
    ChatMessageRow,
    'status' | 'failureReason' | 'queueMessageId' | 'toSessionId' | 'replyToId' | 'text' | 'summary'
  >
>;

/** Most ids one batched read asks SQLite for at once, well under its variable limit. */
const BATCH = 500;

/** Reads and writes the chat-message tables. */
export class ChatMessageStore {
  readonly handoffOutbox: HandoffOutboxStore;
  /**
   * Build a store over the database.
   *
   * @param db - The DorkOS database.
   * @param now - The clock (tests pin it).
   */
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date()
  ) {
    this.handoffOutbox = new HandoffOutboxStore(db);
  }

  /**
   * Write a new chat message.
   *
   * @param input - The row.
   */
  insert(input: NewChatMessage): ChatMessageRow {
    return receipts.insertChatReceipt(this.db, input, this.now().toISOString());
  }

  /** Reserve the newly minted direct chat and its receipt together. */
  insertFreshDm(input: NewChatMessage, agent: { id: string; path: string }) {
    return receipts.insertFreshDm(this.db, input, agent, this.now);
  }

  /** Remove a refused admission only while its exact original reservation still belongs to it. */
  deleteRejectedFreshDm(row: ChatMessageRow, birth: receipts.FreshDmBirth): void {
    receipts.deleteRejectedFreshDm(this.db, row, birth);
  }

  /** Commit a receipt and its trusted local trace in the same consolidated database transaction. */
  insertWithTrace<T>(
    input: NewChatMessage,
    trace: (row: ChatMessageRow) => T
  ): { row: ChatMessageRow; trace: T } {
    return this.db.transaction(() => {
      let replyToId = input.replyToId;
      if (input.deliveryRoute === 'seat' && replyToId !== null) {
        const reserved = this.db
          .select({ id: chatMessages.id })
          .from(chatMessages)
          .where(
            and(
              eq(chatMessages.replyToId, replyToId),
              eq(chatMessages.deliveryRoute, 'seat'),
              inArray(chatMessages.status, ['queued', 'working'])
            )
          )
          .get();
        if (!isActiveChatAsk(this.get(replyToId)) || reserved) replyToId = null;
      }
      const row = this.insert({ ...input, replyToId });
      return { row, trace: trace(row) };
    });
  }

  /** Live receipt CAS and its delivered answer's ask transition commit or roll back together. */
  updatePendingSeatMessage(id: string, patch: ChatMessagePatch): boolean {
    return this.db.transaction(() => {
      const before = patch.status === 'delivered' ? this.get(id) : undefined;
      const result = this.db
        .update(chatMessages)
        .set({ ...patch, updatedAt: this.now().toISOString() })
        .where(
          and(
            eq(chatMessages.id, id),
            eq(chatMessages.deliveryRoute, 'seat'),
            inArray(
              chatMessages.status,
              patch.status === 'working' ? ['queued'] : ['queued', 'working']
            )
          )
        )
        .run();
      if (result.changes > 0 && patch.status === 'delivered' && before?.replyToId) {
        this.db
          .update(chatMessages)
          .set({ status: 'replied', updatedAt: this.now().toISOString() })
          .where(
            and(
              eq(chatMessages.id, before.replyToId),
              inArray(chatMessages.kind, ACTIVE_ASK_KINDS),
              inArray(chatMessages.status, ACTIVE_ASK_STATUSES)
            )
          )
          .run();
      }
      return result.changes > 0;
    });
  }

  /** Pending private-seat rows from an earlier process, never ordinary-dispatch candidates. */
  pendingSeatMessages(): ChatMessageRow[] {
    return this.db
      .select()
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.deliveryRoute, 'seat'),
          inArray(chatMessages.status, ['queued', 'working'])
        )
      )
      .all();
  }

  /**
   * One chat message by id.
   *
   * @param id - The receipt id.
   */
  get(id: string): ChatMessageRow | undefined {
    return this.db.select().from(chatMessages).where(eq(chatMessages.id, id)).get();
  }

  /**
   * Change a chat message. Writes nothing when the patch is empty.
   *
   * @param id - The receipt id.
   * @param patch - What changes.
   */
  update(id: string, patch: ChatMessagePatch): ChatMessageRow | undefined {
    if (Object.keys(patch).length === 0) return this.get(id);
    this.db
      .update(chatMessages)
      .set({ ...patch, updatedAt: this.now().toISOString() })
      .where(eq(chatMessages.id, id))
      .run();
    return this.get(id);
  }

  /**
   * Remove a chat message that was never delivered (a refused send), so the
   * stamp never names a send that did not happen.
   *
   * @param id - The receipt id.
   */
  delete(id: string): void {
    this.db.delete(chatMessages).where(eq(chatMessages.id, id)).run();
  }

  /**
   * The messages a chat received under these fence nonces: the only way a
   * sender is put on a message the app shows.
   *
   * @param toSessionId - The receiving chat, in any id it answers to.
   * @param nonces - The nonces found in its user messages.
   */
  findByNonces(toSessionIds: readonly string[], nonces: readonly string[]): ChatMessageRow[] {
    if (nonces.length === 0 || toSessionIds.length === 0) return [];
    const out: ChatMessageRow[] = [];
    for (let i = 0; i < nonces.length; i += BATCH) {
      const chunk = nonces.slice(i, i + BATCH);
      out.push(
        ...this.db
          .select()
          .from(chatMessages)
          .where(
            and(
              inArray(chatMessages.toSessionId, [...toSessionIds]),
              inArray(chatMessages.nonce, chunk)
            )
          )
          .all()
      );
    }
    return out;
  }

  /**
   * Every chat message waiting in one dispatcher queue row: one, or several
   * when adjacent agent rows were joined into one turn at drain time.
   *
   * @param queueMessageId - The dispatcher's message id.
   */
  listByQueueMessage(queueMessageId: string): ChatMessageRow[] {
    return this.db
      .select()
      .from(chatMessages)
      .where(
        and(eq(chatMessages.queueMessageId, queueMessageId), eq(chatMessages.deliveryRoute, 'chat'))
      )
      .orderBy(asc(chatMessages.createdAt))
      .all();
  }

  /** The messages an earlier version held for a launch slot, oldest first (`chat-held-adoption.ts`). */
  listHeldForSlot(): ChatMessageRow[] {
    return this.db
      .select()
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.deliveryRoute, 'chat'),
          eq(chatMessages.status, 'queued'),
          isNull(chatMessages.queueMessageId)
        )
      )
      .orderBy(asc(chatMessages.createdAt))
      .all();
  }

  /**
   * What a chat sent: the Sent cards it draws.
   *
   * @param fromSessionId - The sending chat.
   */
  listSentFrom(fromSessionId: string): ChatMessageRow[] {
    return this.db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.fromSessionId, fromSessionId))
      .orderBy(asc(chatMessages.createdAt))
      .all();
  }

  /**
   * The newest messages and first messages one chat sent another, oldest
   * first, at most `limit` of them: what `chat_read` reports back to a sender.
   *
   * @param fromSessionId - The chat that sent them.
   * @param toSessionId - The chat they went to.
   * @param limit - How many, newest first, before the order is turned back.
   */
  latestSentTo(fromSessionId: string, toSessionId: string, limit: number): ChatMessageRow[] {
    return this.db
      .select()
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.fromSessionId, fromSessionId),
          eq(chatMessages.toSessionId, toSessionId),
          inArray(chatMessages.kind, ACTIVE_ASK_KINDS)
        )
      )
      .orderBy(desc(chatMessages.createdAt))
      .limit(limit)
      .all()
      .reverse();
  }

  /**
   * The stops other chats made on this chat: the "Stopped by" lines it shows.
   *
   * @param toSessionId - The stopped chat.
   */
  listStopsOf(toSessionId: string): ChatMessageRow[] {
    return this.db
      .select()
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.toSessionId, toSessionId),
          eq(chatMessages.kind, 'stop'),
          // A person's "Stop all background work" has no sender chat (DOR-3844).
          ne(chatMessages.fromSessionId, '')
        )
      )
      .orderBy(asc(chatMessages.createdAt))
      .all();
  }

  /**
   * At boot: a background-stop line still `pending` was saved before its
   * process closed and never learned the outcome (the server stopped in
   * between), so some of the work may still run (DOR-3844). Settled to
   * `may-remain`, never "stopped".
   *
   * @returns How many lines it settled.
   */
  settlePendingBackgroundStops(): number {
    return this.db
      .update(chatMessages)
      .set({ text: 'may-remain', updatedAt: this.now().toISOString() })
      .where(
        and(
          eq(chatMessages.kind, 'stop'),
          eq(chatMessages.fromSessionId, ''),
          eq(chatMessages.text, 'pending')
        )
      )
      .run().changes;
  }

  /**
   * The times a person stopped all of a chat's background work (DOR-3844),
   * oldest first: the lines its windows draw.
   *
   * @param toSessionId - The chat.
   */
  listBackgroundStopsOf(toSessionId: string): ChatMessageRow[] {
    return this.db
      .select()
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.toSessionId, toSessionId),
          eq(chatMessages.kind, 'stop'),
          eq(chatMessages.fromSessionId, '')
        )
      )
      .orderBy(asc(chatMessages.createdAt))
      .all();
  }

  /**
   * The newest message one chat sent another that is not answered yet, so a
   * message going back can be threaded to it.
   *
   * @param fromSessionId - The chat that sent it.
   * @param toSessionId - The chat it went to.
   */
  latestUnanswered(fromSessionId: string, toSessionId: string): ChatMessageRow | undefined {
    return this.db
      .select()
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.fromSessionId, fromSessionId),
          eq(chatMessages.toSessionId, toSessionId),
          inArray(chatMessages.kind, ACTIVE_ASK_KINDS),
          // Not `queued`: a message still waiting has not been read, so nothing
          // sent meanwhile can be its answer (DOR-2994).
          inArray(chatMessages.status, ACTIVE_ASK_STATUSES)
        )
      )
      .orderBy(desc(chatMessages.createdAt))
      .get();
  }

  /** Latest actually read ask from any server-verified native alias of a seat. */
  latestUnansweredFromAliases(
    fromIds: readonly string[],
    toSessionId: string
  ): ChatMessageRow | undefined {
    if (!fromIds.length) return undefined;
    return this.db
      .select()
      .from(chatMessages)
      .where(
        and(
          inArray(chatMessages.fromSessionId, [...fromIds]),
          eq(chatMessages.toSessionId, toSessionId),
          inArray(chatMessages.kind, ACTIVE_ASK_KINDS),
          inArray(chatMessages.status, ACTIVE_ASK_STATUSES)
        )
      )
      .orderBy(desc(chatMessages.createdAt))
      .get();
  }

  /**
   * The chats that have sent this chat a message (a message, a report or a
   * first message; never a stop).
   *
   * @param sessionId - The chat.
   */
  sendersTo(sessionId: string): Set<string> {
    const rows = this.db
      .select({ from: chatMessages.fromSessionId })
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.toSessionId, sessionId),
          inArray(chatMessages.kind, ['message', 'report', 'start'])
        )
      )
      .all();
    const out = new Set(rows.map((row) => row.from));
    out.delete(sessionId);
    return out;
  }

  /**
   * Whether an agent has exchanged chat messages with a chat, from any of its
   * own chats (spec `spin-off-chats` §4): one of them sent it a message, or it
   * sent one to a chat of the agent's that has itself sent messages. Stops
   * never count. Says nothing about whether that chat may be read: the reader
   * rule decides that.
   *
   * @param agentPath - The agent's home.
   * @param sessionId - The other chat.
   */
  agentExchangedWith(agentPath: string, sessionId: string): boolean {
    const kinds = inArray(chatMessages.kind, ['message', 'report', 'start']);
    const sent = this.db
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.fromAgentPath, agentPath),
          eq(chatMessages.toSessionId, sessionId),
          kinds
        )
      )
      .limit(1)
      .all();
    if (sent.length > 0) return true;
    const ownChats = this.db
      .selectDistinct({ id: chatMessages.fromSessionId })
      .from(chatMessages)
      .where(eq(chatMessages.fromAgentPath, agentPath));
    const received = this.db
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.fromSessionId, sessionId),
          inArray(chatMessages.toSessionId, ownChats),
          kinds
        )
      )
      .limit(1)
      .all();
    return received.length > 0;
  }

  /**
   * The newest message one chat sent another with `delivery: 'interrupt'` —
   * the sender's own stop of that chat's turn.
   *
   * @param fromSessionId - The chat that sent it.
   * @param toSessionId - The chat it went to.
   */
  latestInterruptFrom(fromSessionId: string, toSessionId: string): ChatMessageRow | undefined {
    return this.db
      .select()
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.fromSessionId, fromSessionId),
          eq(chatMessages.toSessionId, toSessionId),
          eq(chatMessages.delivery, 'interrupt')
        )
      )
      .orderBy(desc(chatMessages.createdAt))
      .get();
  }

  /**
   * The DM chat one agent keeps with another, or undefined.
   *
   * @param fromAgentPath - The sending agent's home.
   * @param toAgentId - The receiving agent's Mesh id.
   */
  dmChat(fromAgentPath: string, toAgentId: string): string | undefined {
    return this.db
      .select({ sessionId: chatAgentDms.sessionId })
      .from(chatAgentDms)
      .where(
        and(eq(chatAgentDms.fromAgentPath, fromAgentPath), eq(chatAgentDms.toAgentId, toAgentId))
      )
      .get()?.sessionId;
  }

  /**
   * Keep (or replace) the DM chat one agent keeps with another.
   *
   * @param fromAgentPath - The sending agent's home.
   * @param toAgentId - The receiving agent's Mesh id.
   * @param sessionId - The chat.
   */
  keepDmChat(fromAgentPath: string, toAgentId: string, sessionId: string): void {
    this.db
      .insert(chatAgentDms)
      .values({ fromAgentPath, toAgentId, sessionId, createdAt: this.now().toISOString() })
      .onConflictDoUpdate({
        target: [chatAgentDms.fromAgentPath, chatAgentDms.toAgentId],
        set: { sessionId },
      })
      .run();
  }

  /**
   * How far one chat has read another, or undefined when it never has.
   *
   * @param readerSessionId - The reading chat.
   * @param targetSessionId - The chat it read.
   */
  readCursor(readerSessionId: string, targetSessionId: string): string | undefined {
    return this.db
      .select({ lastMessageId: chatReadCursors.lastMessageId })
      .from(chatReadCursors)
      .where(
        and(
          eq(chatReadCursors.readerSessionId, readerSessionId),
          eq(chatReadCursors.targetSessionId, targetSessionId)
        )
      )
      .get()?.lastMessageId;
  }

  /**
   * Record how far one chat has read another.
   *
   * @param readerSessionId - The reading chat.
   * @param targetSessionId - The chat it read.
   * @param lastMessageId - The newest message it was given.
   */
  setReadCursor(readerSessionId: string, targetSessionId: string, lastMessageId: string): void {
    const readAt = this.now().toISOString();
    this.db
      .insert(chatReadCursors)
      .values({ readerSessionId, targetSessionId, lastMessageId, readAt })
      .onConflictDoUpdate({
        target: [chatReadCursors.readerSessionId, chatReadCursors.targetSessionId],
        set: { lastMessageId, readAt },
      })
      .run();
  }

  /**
   * Move every row that names a chat to the id the runtime renamed it to.
   * Idempotent: a second call on the same move finds nothing to move.
   *
   * @param fromId - The id the chat was known by.
   * @param toId - The id it is known by now.
   */
  rekeySession(fromId: string, toId: string): void {
    if (fromId === toId) return;
    this.db.transaction((tx) => {
      this.handoffOutbox.reports.rekeyWithin(tx, fromId, toId);
      tx.update(chatMessages)
        .set({ toSessionId: toId })
        .where(eq(chatMessages.toSessionId, fromId))
        .run();
      tx.update(chatMessages)
        .set({ fromSessionId: toId })
        .where(eq(chatMessages.fromSessionId, fromId))
        .run();
      tx.update(chatAgentDms)
        .set({ sessionId: toId })
        .where(eq(chatAgentDms.sessionId, fromId))
        .run();
      // A cursor already at the new id wins; the old one is dropped.
      const held = tx
        .select()
        .from(chatReadCursors)
        .where(
          or(
            eq(chatReadCursors.readerSessionId, fromId),
            eq(chatReadCursors.targetSessionId, fromId)
          )
        )
        .all();
      for (const row of held) {
        tx.delete(chatReadCursors)
          .where(
            and(
              eq(chatReadCursors.readerSessionId, row.readerSessionId),
              eq(chatReadCursors.targetSessionId, row.targetSessionId)
            )
          )
          .run();
        tx.insert(chatReadCursors)
          .values({
            ...row,
            readerSessionId: row.readerSessionId === fromId ? toId : row.readerSessionId,
            targetSessionId: row.targetSessionId === fromId ? toId : row.targetSessionId,
          })
          .onConflictDoNothing()
          .run();
      }
    });
  }
}

let shared: ChatMessageStore | undefined;

/**
 * Wire the store at boot (or clear it in a test).
 *
 * @param store - The store, or undefined.
 */
export function setChatMessageStore(store: ChatMessageStore | undefined): void {
  shared = store;
}

/** The wired store, or undefined before boot. */
export function getChatMessageStore(): ChatMessageStore | undefined {
  return shared;
}
