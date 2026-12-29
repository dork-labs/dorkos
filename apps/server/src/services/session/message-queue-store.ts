/**
 * The durable message queue: what somebody typed while the session was busy,
 * kept where a refresh, a second window, a failed turn, and a restart cannot
 * reach it (spec `persistent-session-runtime` §3.1).
 *
 * A thin, synchronous (`better-sqlite3`) wrapper over the `session_message_queue`
 * table, in the same shape as {@link SessionEventStore} beside it. Storage only:
 * it decides nothing about WHEN a message runs — the dispatcher does that — and
 * it never mutates a person's words.
 *
 * **Why persist at all.** ADR-0264 accepts losing an in-flight TURN when the
 * server restarts. Losing a message somebody typed and was told was accepted is
 * a different and worse promise to break; DOR-480 already established that this
 * class of loss is unacceptable, which is why the client queue carries a
 * `restore` handle today.
 *
 * **Ordering is a sparse integer, not an array index.** Positions step by
 * {@link QUEUE_POSITION_STEP}, so a reorder is an UPDATE of one row and the
 * rows either side keep the positions they had. Only when the gap a message
 * would land in has closed does {@link MessageQueueStore.move} respace the
 * whole session — rare, bounded by one session's queue, and it hands the next
 * move room again.
 *
 * @module services/session/message-queue-store
 */
import { randomUUID } from 'node:crypto';
import {
  sessionMessageQueue,
  and,
  eq,
  inArray,
  max,
  type Db,
  type DbTransaction,
} from '@dorkos/db';
import type { ClientContext } from '@dorkos/shared/additional-context';
import {
  decodeQueueContext,
  encodeQueueContext,
} from './package-commands/queue-package-command.js';
import type {
  PackageCommandChoice,
  QueuedPackageCommand,
} from './package-commands/queue-package-command.js';
import type { MessageDisposition, QueuedMessage, QueuedWaitingOn } from '@dorkos/shared/schemas';
import type { SessionMessageQueueRow } from '@dorkos/db';
import { logger } from '../../lib/logger.js';
import { isPersonWindowClientId } from './person-window-client-id.js';
import { turnFacts, type DispatcherRunFeed, type QueueRowExit } from './turn-port/facts.js';
import type { TurnOrigin } from '@dorkos/shared/turn-port';
import {
  parseQueuedLimits,
  serializeQueuedLimits,
  type QueuedCarriedLimits,
} from './message-dispatcher/carried-limits.js';

/**
 * The gap left between neighbouring queue positions. Wide enough that a person
 * can keep reordering the same queue without ever closing one — halving 1000
 * survives ten consecutive moves into the same gap before the fallback is
 * reached.
 */
export const QUEUE_POSITION_STEP = 1000;

/**
 * How many session ids one `DELETE ... IN (...)` may carry.
 *
 * SQLite compiles in a ceiling on bound variables (~32k) and every id spends
 * one, so a caller with more sessions than that would lose the whole delete
 * rather than part of it. 500 is far under the ceiling and still one statement
 * per 500 sessions.
 */
const DELETE_CHUNK_SIZE = 500;

/**
 * The process-wide queue, injected once from the composition root so the
 * modules that must carry a queue across a session rename — the projector's
 * rekey — can reach it without importing the dispatcher and closing a cycle.
 */
let sharedStore: MessageQueueStore | undefined;

/**
 * Inject the durable message queue, called once from `apps/server/src/index.ts`
 * after `createDb()`. Passing `undefined` clears it (test isolation).
 *
 * @param store - The shared store, or `undefined` to disable queueing.
 */
export function setMessageQueueStore(store: MessageQueueStore | undefined): void {
  sharedStore = store;
}

/** The injected durable message queue, or `undefined` when none is wired. */
export function getMessageQueueStore(): MessageQueueStore | undefined {
  return sharedStore;
}

/**
 * A stored queue row: the {@link QueuedMessage} every client sees, plus the
 * fields that stay server-side — its ordering key, the client context captured
 * when it was accepted, and whether its turn is held to the runtime's default.
 */
export interface QueuedMessageRecord extends QueuedMessage {
  /** Sparse ordering key within the session. Never exposed on the wire. */
  position: number;
  /** The `ClientContext` captured at enqueue time; `null` when none was sent. */
  context: ClientContext | null;
  /** Stored command identity is private to the dispatch owner. */
  packageCommand?: QueuedPackageCommand;
  /**
   * Whether the turn this row starts runs at the runtime's default level at
   * most: its words came from somewhere DorkOS cannot vouch for, such as a
   * network sign-in (DOR-3037). The dispatcher reads it at launch, so the hold
   * survives a restart. Never exposed on the wire.
   */
  heldToDefault: boolean;
  /**
   * The limits the row's turn carried only in memory (DOR-4350); `null` for none. The
   * dispatcher reads them at launch, so a pause or a restart keeps them. Never exposed on the wire.
   */
  carriedLimits: QueuedCarriedLimits | null;
  /**
   * What started the row's run, written with the row; `null` for a row an earlier version wrote.
   * A direct send's row (`direct-send`) is never folded into another run's turn nor sent into the
   * running one (spec `send-to-an-agent` §18.1 item 7). Never exposed on the wire.
   */
  originKind: TurnOrigin['kind'] | null;
  /**
   * A turn started with these words and the runtime has not read them yet
   * (spec `turns-survive-restarts` §4.3). Such a row is kept, so a restart in
   * between loses nothing, but it is no longer waiting: the queue's list,
   * clear, move and edits never see it. Never exposed on the wire.
   */
  inTurn: boolean;
  /**
   * A restored draft (spec `turns-survive-restarts` §4.6, §7.3): a turn
   * started with these words and DorkOS restarted before the runtime read
   * them. Listed for every window and flagged, so the composer shows it as a
   * draft; never waiting, so the pump, adoption, clear, move and edits never
   * see it. Sending it uses the row up; removing it discards the draft.
   */
  restored: boolean;
  /** The draft came back because every agent program stayed busy, not because of a restart. */
  unsent?: true;
}

/**
 * Tell the run record about a queue change, in the transaction that makes it.
 * A record that cannot be written must not undo a person's Remove, so a throw
 * is logged and the queue change stands (the write rolls back to its own
 * savepoint).
 *
 * @param what - The change, for the log line.
 * @param write - The record's write.
 */
function reportToRuns(
  what: string,
  write: (feed: DispatcherRunFeed) => void,
  ids: Record<string, string> = {}
): void {
  const feed = turnFacts()?.dispatcher;
  if (!feed) return;
  try {
    write(feed);
  } catch (err) {
    logger.error('[MessageQueueStore] the run record refused a queue change', {
      what,
      ...ids,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Delete one queue row in `executor`'s transaction, ending the run that waits
 * on it as `exit` says (spec `turns-survive-restarts` §4.7, transition 5). For
 * code that writes the queue inside its own transaction without the shared
 * store; {@link MessageQueueStore.remove} is the same delete.
 *
 * @param tx - The transaction to join
 * @param messageId - The row
 * @param exit - Why it leaves; a person's removal unless said otherwise
 * @returns The row as it was, or `undefined` when there was none
 */
function deleteQueueRow(
  tx: DbTransaction,
  messageId: string,
  exit: QueueRowExit = 'removed'
): SessionMessageQueueRow | undefined {
  const row = tx
    .select()
    .from(sessionMessageQueue)
    .where(eq(sessionMessageQueue.id, messageId))
    .get();
  if (!row) return undefined;
  tx.delete(sessionMessageQueue).where(eq(sessionMessageQueue.id, messageId)).run();
  reportToRuns('remove', (feed) => feed.queueRowsLeaving([messageId], exit), { messageId });
  heldFor.delete(messageId);
  return row;
}

/**
 * Move one queue row to the end of another chat's queue, in `tx`, and the run
 * that waits on it with it, so the run is never left under a chat its words
 * are not in.
 *
 * @param tx - The transaction to join
 * @param messageId - The row
 * @param toSessionId - The chat it now waits on
 * @internal Exported for testing.
 */
export function moveQueueRowToSession(
  tx: DbTransaction,
  messageId: string,
  toSessionId: string
): void {
  const tail =
    tx
      .select({ value: max(sessionMessageQueue.position) })
      .from(sessionMessageQueue)
      .where(eq(sessionMessageQueue.sessionId, toSessionId))
      .get()?.value ?? 0;
  tx.update(sessionMessageQueue)
    .set({ sessionId: toSessionId, position: Math.max(0, tail) + QUEUE_POSITION_STEP })
    .where(eq(sessionMessageQueue.id, messageId))
    .run();
  reportToRuns('move', (feed) => feed.queueRowMoved(messageId, toSessionId), {
    messageId,
    toSessionId,
  });
}

/**
 * The wire view of a stored row: the five fields a client is told about, and
 * nothing else.
 *
 * {@link QueuedMessageRecord} EXTENDS {@link QueuedMessage}, so handing a record
 * straight to a snapshot or a `queue_update` would silently ship the ordering
 * key and the captured client context to every window. One projection, used by
 * both the snapshot and the event, so the two cannot disagree about what a
 * queued message is.
 *
 * @param record - A row as the store reads it
 */
export function toQueuedMessage(record: QueuedMessageRecord): QueuedMessage {
  const { id, content, disposition, enqueuedAt, enqueuedBy, packageCommand } = record;
  const waitingOn = heldFor.get(id);
  const base = { id, content, disposition, enqueuedAt, enqueuedBy };
  return {
    ...base,
    ...(record.restored ? { restored: true } : {}),
    ...(record.unsent ? { restoredFrom: { why: 'computer_busy' as const } } : {}),
    ...(record.restored &&
      packageCommand &&
      packageCommand !== 'invalid' &&
      packageCommand.explicitlySelected === true && { packageCommandRestored: true }),
    ...(isPersonWindowClientId(enqueuedBy) && !record.heldToDefault && !record.packageCommand
      ? { canRestoreToComposer: true }
      : {}),
    ...(waitingOn ? { waitingOn } : {}),
    ...queuedChatView?.(base),
  };
}

/** What a row another chat sent shows a person instead of its stored text. */
export type QueuedChatView = Pick<QueuedMessage, 'content' | 'fromChats'>;

/**
 * Turns a row another chat sent into what a person reads: the senders and
 * their words, never the fenced envelope the row holds for the model
 * (DOR-3060). Registered by the chat-message wiring; unset, rows show as they
 * are stored.
 */
let queuedChatView: ((row: QueuedMessage) => QueuedChatView | undefined) | undefined;

/**
 * Register (or clear) the view a row another chat sent is shown through.
 *
 * @param view - Maps a stored row to what a person reads, or `undefined` to clear
 */
export function setQueuedChatView(
  view: ((row: QueuedMessage) => QueuedChatView | undefined) | undefined
): void {
  queuedChatView = view;
}

/**
 * What each held message is waiting on (DOR-2065), by message id.
 *
 * In memory, beside the durable row rather than in it: a hold describes a
 * running process, and no process outlives a restart, so after one the row is
 * simply tried again and held afresh if it still has to be.
 */
const heldFor = new Map<string, QueuedWaitingOn>();

/**
 * Record what a queued message is waiting on, or clear it with `undefined`.
 *
 * @param messageId - The queued message
 * @param waitingOn - What it waits on, or `undefined` when it no longer waits
 * @returns True when this changed what the queue shows
 */
export function setQueuedWaitingOn(
  messageId: string,
  waitingOn: QueuedWaitingOn | undefined
): boolean {
  const before = heldFor.get(messageId);
  if (waitingOn === undefined) return heldFor.delete(messageId);
  heldFor.set(messageId, waitingOn);
  return JSON.stringify(before) !== JSON.stringify(waitingOn);
}

/** What {@link MessageQueueStore.enqueue} needs to accept a message. */
export interface EnqueueInput {
  /** The session the message is waiting on — canonical id where one exists. */
  sessionId: string;
  /** The person's words, stored pristine. */
  content: string;
  /** The client that enqueued it, so a window can tell its own from another's. */
  clientId: string;
  /** As REQUESTED, never as applied. Absent means `queue`, the always-supported one. */
  disposition?: MessageDisposition;
  /** Client context captured at enqueue time, if the sender had any. */
  context?: ClientContext | null;
  /** Verified installed-command choice. */
  packageCommand?: QueuedPackageCommand;
  /**
   * The message id, when the caller has already minted one and promised it to
   * somebody. Absent mints a fresh uuid here.
   */
  id?: string;
  /** See {@link QueuedMessageRecord.heldToDefault}. Absent means not held. */
  heldToDefault?: boolean;
  /** See {@link QueuedMessageRecord.carriedLimits}. Absent or `undefined` means none. */
  carriedLimits?: QueuedCarriedLimits | undefined;
  /** See {@link QueuedMessageRecord.originKind}. Absent reads `origin`'s kind, else none. */
  originKind?: TurnOrigin['kind'];
  /**
   * What starts the row's turn: named, the row's run is written in the same
   * transaction (a protected source's acceptance); absent, its caller writes it.
   */
  origin?: TurnOrigin;
  /** Where the words really are, as the run's `source_ref`; only beside `origin`. */
  sourceRef?: string;
}

/**
 * Where a moved message should land: immediately before, or immediately after,
 * another message in the SAME session's queue.
 */
export type MoveTarget = { before: string } | { after: string };

/** Keep an unreadable legacy context from breaking the rest of the queue. */
function readContext(
  row: SessionMessageQueueRow
): Pick<QueuedMessageRecord, 'context' | 'packageCommand'> {
  const context = decodeQueueContext(row.contextJson);
  if (context) return context;
  logger.warn('[MessageQueueStore] unreadable context on a queued message', {
    sessionId: row.sessionId,
    messageId: row.id,
  });
  return { context: null };
}

/** The states of a row whose words came back as a draft. */
const DRAFT_STATES: ReadonlySet<SessionMessageQueueRow['state']> = new Set(['restored', 'unsent']);

/** Present a stored row as the record every caller reads. */
function toRecord(row: SessionMessageQueueRow): QueuedMessageRecord {
  return {
    id: row.id,
    content: row.content,
    disposition: row.disposition,
    enqueuedAt: row.enqueuedAt,
    enqueuedBy: row.clientId,
    position: row.position,
    ...readContext(row),
    heldToDefault: row.heldToDefault,
    carriedLimits: parseQueuedLimits(row.carriedLimitsJson, row.id),
    originKind: (row.originKind as TurnOrigin['kind'] | null) ?? null,
    inTurn: row.state === 'in_turn',
    restored: DRAFT_STATES.has(row.state),
    ...(row.state === 'unsent' ? { unsent: true as const } : {}),
  };
}

/**
 * Durable per-session message queue. All methods are synchronous so they
 * compose into the projector's synchronous ingest and the dispatcher's mutex
 * without an await on the hot path.
 */
export class MessageQueueStore {
  constructor(private readonly db: Db) {}

  /**
   * Accept a message onto the end of a session's queue and return it.
   *
   * The row is the acceptance: once this returns, the message survives a
   * refresh, a second window, a failed turn, and a restart.
   *
   * @param input - The message, its sender, and the disposition asked for
   * @param tx - Existing transaction when acceptance spans more than this table
   */
  enqueue(input: EnqueueInput, tx?: DbTransaction): QueuedMessageRecord {
    const executor = tx ?? this.db;
    const row: SessionMessageQueueRow = {
      id: input.id ?? randomUUID(),
      sessionId: input.sessionId,
      position: this.nextPosition(input.sessionId, executor),
      content: input.content,
      disposition: input.disposition ?? 'queue',
      clientId: input.clientId,
      enqueuedAt: Date.now(),
      contextJson: encodeQueueContext(input.context, input.packageCommand),
      heldToDefault: input.heldToDefault === true,
      carriedLimitsJson: serializeQueuedLimits(input.carriedLimits),
      state: 'waiting',
      originKind: input.originKind ?? input.origin?.kind ?? null,
    };
    const { origin, sourceRef } = input;
    if (origin === undefined) {
      executor.insert(sessionMessageQueue).values(row).run();
      return toRecord(row);
    }
    // Named, its run is written in the same transaction (§4.7, transition 1).
    const write = (own: Db | DbTransaction): void => {
      own.insert(sessionMessageQueue).values(row).run();
      reportToRuns('accept', (feed) => {
        feed.accept({ chatKey: row.sessionId, origin, sourceRef, queueMessageId: row.id });
      });
    };
    if (tx) write(tx);
    else this.db.transaction((own) => write(own));
    return toRecord(row);
  }

  /**
   * A session's queue in dispatch order — head first. Only rows still waiting:
   * a row a turn started with ({@link QueuedMessageRecord.inTurn}) is not here.
   *
   * @param sessionId - The session whose queue to read
   */
  list(sessionId: string): QueuedMessageRecord[] {
    return this.rows(sessionId).map(toRecord);
  }

  /**
   * What every window is shown of a session's queue: the rows waiting in line
   * and the restored drafts ({@link QueuedMessageRecord.restored}), in place
   * order. The dispatcher reads {@link list}; only the views read this.
   *
   * @param sessionId - The session whose queue to read
   */
  listShown(sessionId: string): QueuedMessageRecord[] {
    return this.rows(sessionId, this.db, ['waiting', 'restored', 'unsent']).map(toRecord);
  }

  /** Read one restored explicit command by both its chat key and its original queue id. */
  getRestoredCommand(
    sessionId: string,
    messageId: string
  ): (QueuedMessageRecord & { packageCommand: PackageCommandChoice }) | undefined {
    const row = this.row(messageId);
    if (row?.sessionId !== sessionId || !DRAFT_STATES.has(row.state)) return;
    const record = toRecord(row);
    const choice = record.packageCommand;
    if (choice && choice !== 'invalid' && choice.explicitlySelected === true)
      return { ...record, packageCommand: choice };
  }

  /**
   * One queued message by id, or `undefined` when no such message is queued.
   * Unlike {@link list}, this finds a row a turn started with too.
   *
   * @param messageId - The server-minted message id
   */
  get(messageId: string): QueuedMessageRecord | undefined {
    const row = this.row(messageId);
    return row ? toRecord(row) : undefined;
  }

  /**
   * One message still waiting in line, or `undefined` when it is not queued or
   * a turn already started with it.
   *
   * @param messageId - The server-minted message id
   */
  getWaiting(messageId: string): QueuedMessageRecord | undefined {
    const record = this.get(messageId);
    return record && !record.inTurn && !record.restored ? record : undefined;
  }

  /**
   * Take one message off the queue and hand it back, or `undefined` when the
   * id is not queued (already dispatched, already removed, never existed).
   * Callers distinguish those by asking, not by guessing: an unknown id is a
   * 404 at the route and a no-op everywhere else.
   *
   * The row's run, if it still waits on the row, is ended in the same
   * transaction, as `exit` says (spec `turns-survive-restarts` §4.7).
   *
   * @param messageId - The server-minted message id
   * @param tx - Existing transaction when removal advances a durable receipt
   * @param exit - Why the row leaves; a person's removal unless said otherwise
   */
  remove(
    messageId: string,
    tx?: DbTransaction,
    exit: QueueRowExit = 'removed'
  ): QueuedMessageRecord | undefined {
    const row = tx
      ? deleteQueueRow(tx, messageId, exit)
      : this.db.transaction((own) => deleteQueueRow(own, messageId, exit));
    return row ? toRecord(row) : undefined;
  }

  /**
   * A turn started with this row's words (`turn_start`): keep the row, out of
   * line, until the runtime reads them (spec `turns-survive-restarts` §4.3).
   *
   * @param messageId - The row
   * @param tx - Existing transaction when the start advances a durable receipt
   * @returns Whether a waiting row was marked
   */
  markInTurn(messageId: string, tx?: DbTransaction): boolean {
    heldFor.delete(messageId);
    return (
      (tx ?? this.db)
        .update(sessionMessageQueue)
        .set({ state: 'in_turn' })
        .where(and(eq(sessionMessageQueue.id, messageId), eq(sessionMessageQueue.state, 'waiting')))
        .run().changes > 0
    );
  }

  /**
   * Every row a turn kept ({@link markInTurn}), across every chat: what
   * recovery looks over for a row a gone boot's turn left behind (spec
   * `turns-survive-restarts` §7.3, step 4). Few at any time: a row is kept only
   * between a turn's start and the runtime's first event.
   */
  keptRowIds(): string[] {
    return this.db
      .select({ id: sessionMessageQueue.id })
      .from(sessionMessageQueue)
      .where(eq(sessionMessageQueue.state, 'in_turn'))
      .all()
      .map((row) => row.id);
  }

  /**
   * DorkOS restarted before the runtime read this row's words: the row the
   * turn kept ({@link markInTurn}) becomes a restored draft
   * ({@link QueuedMessageRecord.restored}), out of line for good (spec
   * `turns-survive-restarts` §7.3, step 4).
   *
   * @param messageId - The row
   * @returns Whether a row kept for its turn was restored
   */
  markRestored(messageId: string): boolean {
    return (
      this.db
        .update(sessionMessageQueue)
        .set({ state: 'restored' })
        .where(and(eq(sessionMessageQueue.id, messageId), eq(sessionMessageQueue.state, 'in_turn')))
        .run().changes > 0
    );
  }

  /**
   * No agent program came free for this waiting row in time: its words come
   * back to the person who typed them as a draft, out of line for good.
   *
   * @param messageId - The row
   * @returns Whether a waiting row was marked
   */
  markUnsent(messageId: string): boolean {
    heldFor.delete(messageId);
    return (
      this.db
        .update(sessionMessageQueue)
        .set({ state: 'unsent' })
        .where(and(eq(sessionMessageQueue.id, messageId), eq(sessionMessageQueue.state, 'waiting')))
        .run().changes > 0
    );
  }

  /**
   * Put a row {@link remove} handed back on the queue again, exactly as it was:
   * same id, words, sender, context, hold and place in line. For a message whose
   * turn started and was then stopped before the agent read it (DOR-4353).
   * A row still kept for its turn ({@link markInTurn}) is put back in line
   * where it was; one already waiting is left alone.
   *
   * @param sessionId - The session the row waited on, as it was enqueued
   * @param record - The row as {@link remove} returned it
   * @returns Whether the row is back
   */
  restore(sessionId: string, record: QueuedMessageRecord): boolean {
    const existing = this.row(record.id);
    if (existing) {
      if (existing.state !== 'in_turn') return false;
      this.db
        .update(sessionMessageQueue)
        .set({ state: 'waiting' })
        .where(eq(sessionMessageQueue.id, record.id))
        .run();
      return true;
    }
    this.db
      .insert(sessionMessageQueue)
      .values({
        id: record.id,
        sessionId,
        position: record.position,
        content: record.content,
        disposition: record.disposition,
        clientId: record.enqueuedBy,
        enqueuedAt: record.enqueuedAt,
        contextJson: encodeQueueContext(record.context, record.packageCommand),
        heldToDefault: record.heldToDefault,
        carriedLimitsJson: serializeQueuedLimits(record.carriedLimits),
        state: 'waiting',
        originKind: record.originKind,
      })
      .run();
    return true;
  }

  /**
   * Replace a queued message's text, keeping its id and its place in the queue.
   * Returns the edited record, or `undefined` for an unknown id.
   *
   * @param messageId - The server-minted message id
   * @param content - The replacement text, stored pristine
   * @param opts.holdToDefault - The new words came from somewhere DorkOS cannot
   *   vouch for, so the row's turn is held to the runtime's default from now on.
   *   An edit never lifts a hold.
   */
  updateContent(
    messageId: string,
    content: string,
    opts?: { holdToDefault?: boolean }
  ): QueuedMessageRecord | undefined {
    const row = this.row(messageId);
    if (!row || row.state !== 'waiting') return undefined;
    const heldToDefault = row.heldToDefault || opts?.holdToDefault === true;
    this.db
      .update(sessionMessageQueue)
      .set({ content, heldToDefault })
      .where(eq(sessionMessageQueue.id, messageId))
      .run();
    return toRecord({ ...row, content, heldToDefault });
  }

  /**
   * Move a queued message to sit immediately before or after another message in
   * the same session, and return it at its new position.
   *
   * Normally ONE row is written: the gap between the new neighbours is halved
   * and nothing else moves. When that gap has closed — no integer strictly
   * between them is left — the session is respaced back to
   * {@link QUEUE_POSITION_STEP} intervals in the order asked for, which both
   * completes this move and restores room for the next one.
   *
   * `undefined` when the message or the anchor is not queued, including an
   * anchor that belongs to a DIFFERENT session: a queue can only be reordered
   * against itself, and silently reparenting a message to another session's
   * queue would be the worst possible reading of the request. Moving a message
   * against itself is accepted as the no-op it is.
   *
   * @param messageId - The message to move
   * @param target - The anchor to land before or after
   */
  move(messageId: string, target: MoveTarget): QueuedMessageRecord | undefined {
    const row = this.row(messageId);
    if (!row || row.state !== 'waiting') return undefined;
    const anchorId = 'before' in target ? target.before : target.after;
    if (anchorId === messageId) return toRecord(row);

    const others = this.rows(row.sessionId).filter((r) => r.id !== messageId);
    const anchorIndex = others.findIndex((r) => r.id === anchorId);
    if (anchorIndex === -1) return undefined;
    // A waiting run's place is read from the queue (§4.6): its windows hear the move.
    reportToRuns('reorder', (feed) => feed.queueReordered(row.sessionId), { messageId });

    // Where the moved row goes in the order the OTHER rows already hold.
    const slot = 'before' in target ? anchorIndex : anchorIndex + 1;
    // 0 is the head sentinel: no lower neighbour, so the whole span below the
    // first row is available. Past the tail there is no upper neighbour either,
    // so one full step beyond the last row is the landing place.
    const below = slot === 0 ? 0 : others[slot - 1]!.position;
    const above = slot === others.length ? below + QUEUE_POSITION_STEP * 2 : others[slot]!.position;
    const midpoint = Math.floor((below + above) / 2);

    if (midpoint > below && midpoint < above) {
      this.db
        .update(sessionMessageQueue)
        .set({ position: midpoint })
        .where(eq(sessionMessageQueue.id, messageId))
        .run();
      return toRecord({ ...row, position: midpoint });
    }

    const ordered = [...others.slice(0, slot), row, ...others.slice(slot)];
    this.renumber(ordered);
    return toRecord({ ...row, position: (slot + 1) * QUEUE_POSITION_STEP });
  }

  /**
   * Run several writes as one: all of them land, or none do. Every write on
   * this database's connection inside `fn` joins the transaction, the chat
   * message records included (a drain join folds rows this way, DOR-3060).
   *
   * @param fn - The writes.
   */
  atomically<T>(fn: () => T): T {
    return this.db.transaction(() => fn());
  }

  /**
   * Empty a session's queue and hand back what was removed, IN ORDER.
   *
   * The order is the promise: Stop cancels the queue (D4) and the cockpit has
   * to be able to put those messages back the way the person left them, so a
   * caller that discards the order cannot reconstruct it from anywhere else.
   *
   * @param sessionId - The session whose queue to empty
   */
  clear(sessionId: string): QueuedMessageRecord[] {
    return this.db.transaction((tx) => {
      const rows = this.rows(sessionId, tx);
      if (rows.length === 0) return [];
      const ids = rows.map((row) => row.id);
      tx.delete(sessionMessageQueue).where(inArray(sessionMessageQueue.id, ids)).run();
      reportToRuns('clear', (feed) => feed.queueRowsLeaving(ids, 'removed'));
      for (const row of rows) heldFor.delete(row.id);
      return rows.map(toRecord);
    });
  }

  /**
   * Carry a session's queue onto a new id, alongside the rebind that moves its
   * `session_metadata` row.
   *
   * This is load-bearing and easy to miss: a brand-new session is written under
   * the request UUID and gains its canonical SDK id mid-first-turn. Rows left
   * behind at the old key are invisible forever — no window lists them, and the
   * dispatcher never fires them — so the person's queue would silently
   * evaporate on the very first turn.
   *
   * A destination that already has a queue keeps it, with the moved messages
   * appended behind it in their own order. Interleaving by position would be
   * arbitrary (two sessions' position spaces mean nothing to each other), and
   * refusing would strand the rows this method exists to rescue.
   *
   * Idempotent: matching ids and an empty source are both no-ops, so a rekey
   * replayed after a retry moves nothing twice.
   *
   * @param fromId - The id the rows are stored under today
   * @param toId - The canonical id the session is now known by
   */
  rekeySession(fromId: string, toId: string, transaction?: DbTransaction): void {
    if (fromId === toId) return;
    const move = (tx: DbTransaction) => {
      // The chat's runs go with its rows, in the same transaction (§4.1).
      // Refused only when both ids hold a live run: logged with both, and the
      // rows still move.
      reportToRuns('rekey', (feed) => feed.rekeyChat(fromId, toId), { fromId, toId });
      const moving = tx
        .select()
        .from(sessionMessageQueue)
        .where(eq(sessionMessageQueue.sessionId, fromId))
        .orderBy(sessionMessageQueue.position)
        .all();
      if (moving.length === 0) return;
      const destinationTail =
        tx
          .select({ value: max(sessionMessageQueue.position) })
          .from(sessionMessageQueue)
          .where(eq(sessionMessageQueue.sessionId, toId))
          .get()?.value ?? 0;
      moving.forEach((row, index) => {
        tx.update(sessionMessageQueue)
          .set({
            sessionId: toId,
            position: destinationTail + (index + 1) * QUEUE_POSITION_STEP,
          })
          .where(eq(sessionMessageQueue.id, row.id))
          .run();
      });
    };
    if (transaction) move(transaction);
    else this.db.transaction(move);
  }

  /**
   * Delete every queued message belonging to any of the named sessions, and
   * report how many rows went. The storage half of session teardown: the sweep
   * that evicts dead sessions calls this so an abandoned session cannot hold
   * queue rows for the life of the install.
   *
   * Chunked at {@link DELETE_CHUNK_SIZE}: every id is one bound SQL variable,
   * and a list past SQLite's compiled-in ceiling would fail the whole delete
   * rather than part of it. The chunking lives here rather than at the caller so
   * no future caller has to remember it.
   *
   * @param sessionIds - The sessions to clear out; an empty list does nothing
   */
  deleteForSessions(sessionIds: string[]): number {
    let removed = 0;
    for (let i = 0; i < sessionIds.length; i += DELETE_CHUNK_SIZE) {
      const chunk = sessionIds.slice(i, i + DELETE_CHUNK_SIZE);
      removed += this.db.transaction((tx) => {
        const ids = tx
          .select({ id: sessionMessageQueue.id })
          .from(sessionMessageQueue)
          .where(inArray(sessionMessageQueue.sessionId, chunk))
          .all()
          .map((row) => row.id);
        if (ids.length > 0)
          reportToRuns('sweep', (feed) => feed.queueRowsLeaving(ids, 'session_gone'));
        // These chats are gone: what each waited on ends with it (spec `one-wake-and-watchers` §6.7).
        for (const chatKey of chunk)
          reportToRuns('gone', (feed) => feed.chatGone(chatKey), { chatKey });
        return tx
          .delete(sessionMessageQueue)
          .where(inArray(sessionMessageQueue.sessionId, chunk))
          .run().changes;
      });
    }
    return removed;
  }

  /**
   * Every session id that holds at least one queued message.
   *
   * The boot reconcile's input (`reconcile-session-rows.ts`): the only way to
   * find rows whose session disappeared while this server was DOWN is to start
   * from the rows themselves, because nothing announced their session's
   * departure to a process that was not running. Distinct ids rather than rows —
   * a thousand-message queue is one question, not a thousand.
   */
  listSessionIds(): string[] {
    return this.db
      .selectDistinct({ sessionId: sessionMessageQueue.sessionId })
      .from(sessionMessageQueue)
      .all()
      .map((row) => row.sessionId);
  }

  /** One session's rows in these states (waiting, unless said), ordered head-first. */
  private rows(
    sessionId: string,
    executor: Db | DbTransaction = this.db,
    states: SessionMessageQueueRow['state'][] = ['waiting']
  ): SessionMessageQueueRow[] {
    return executor
      .select()
      .from(sessionMessageQueue)
      .where(
        and(
          eq(sessionMessageQueue.sessionId, sessionId),
          inArray(sessionMessageQueue.state, states)
        )
      )
      .orderBy(sessionMessageQueue.position)
      .all();
  }

  /** One row by message id. */
  private row(
    messageId: string,
    executor: Db | DbTransaction = this.db
  ): SessionMessageQueueRow | undefined {
    return executor
      .select()
      .from(sessionMessageQueue)
      .where(eq(sessionMessageQueue.id, messageId))
      .get();
  }

  /** The position one full step past a session's current tail. */
  private nextPosition(sessionId: string, executor: Db | DbTransaction = this.db): number {
    const tail =
      executor
        .select({ value: max(sessionMessageQueue.position) })
        .from(sessionMessageQueue)
        .where(eq(sessionMessageQueue.sessionId, sessionId))
        .get()?.value ?? 0;
    return tail + QUEUE_POSITION_STEP;
  }

  /** Respace a whole session's queue to even steps in the order given. */
  private renumber(ordered: SessionMessageQueueRow[]): void {
    this.db.transaction((tx) => {
      ordered.forEach((row, index) => {
        const position = (index + 1) * QUEUE_POSITION_STEP;
        if (position === row.position) return;
        tx.update(sessionMessageQueue)
          .set({ position })
          .where(eq(sessionMessageQueue.id, row.id))
          .run();
      });
    });
  }
}
