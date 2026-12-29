/**
 * Editing what is waiting: the queue's mutation API, used by the queue routes
 * (spec `persistent-session-runtime` §3.3, task 2.4).
 *
 * Deliberately NOT in `message-dispatcher.ts`. That module answers one question
 * — when does a message become a turn — and these answer a different one: what a
 * person may do to a message while it waits. They sit on top of the store and
 * the dispatcher rather than inside either, and the routes call nothing else.
 *
 * **The queue belongs to the SESSION, not to a window.** Any client may edit or
 * remove any message on it; that is the whole point of moving the queue off the
 * client (ADR-0104's local FIFO was invisible to a second window). `enqueuedBy`
 * exists so a window can SAY which chips are its own, never so the server can
 * refuse the others. A row this process ADOPTED after a restart is editable on
 * exactly the same terms — it is a real row with a real pending entry behind it.
 *
 * Every mutation here announces the whole queue through `emitQueueUpdate`, like
 * every other queue change, so the other windows learn about it on the same
 * durable stream that carries the turn itself.
 *
 * @module services/session/queued-message-edits
 */
import { isChatClientId } from '@dorkos/shared/chat-client-id';
import type { QueuedMessage } from '@dorkos/shared/schemas';
import { getMessageQueueStore, toQueuedMessage } from './message-queue-store.js';
import type { MoveTarget } from './message-queue-store.js';
import { queueKeyOf } from './resolution/session-key-registry.js';
import { remoteQueueFor } from './remote-queue/remote-queue-seat.js';
import {
  cancelPendingDispatch,
  emitQueueUpdate,
  listQueuedMessages,
} from './message-dispatcher.js';
import { stopStartingTurns } from './message-dispatcher/state.js';
import { stopSlotWaits } from './message-dispatcher/slot-hold.js';

/**
 * Whether `messageId` is waiting on `sessionId` right now.
 *
 * Asked of the SESSION rather than of the message, because a message id alone
 * would let one session's URL edit another session's queue. A message that is
 * not on this session's queue — dispatched, removed, or never here — is simply
 * not found.
 */
function isQueuedOn(sessionId: string, messageId: string): boolean {
  return listQueuedMessages(sessionId).some((row) => row.id === messageId);
}

/** What {@link editQueuedMessage} may change about a waiting message. */
export interface QueuedMessageEdit {
  /** Replacement words, stored pristine. */
  content?: string;
  /** Where to move it, relative to another message on the same queue. */
  move?: MoveTarget;
  /**
   * The new words came from somewhere DorkOS cannot vouch for (a network sign-in,
   * DOR-3037), so the message's turn runs at the runtime's default level at
   * most, whoever queued it first.
   */
  holdToDefault?: boolean;
}

/**
 * Edit a waiting message's words, its place in the queue, or both, and announce
 * the result to every window.
 *
 * The queue belongs to the SESSION, not to whoever typed into it: any window may
 * edit any message on it, which is the whole point of moving the queue to the
 * server. A row this process ADOPTED after a restart is editable on exactly the
 * same terms — it is a real row on the real queue, and the pending entry that
 * runs it is keyed by the same id.
 *
 * `undefined` means nothing on this session's queue has that id, or a move named
 * an anchor that is not on it — both are a `404` at the route. `'not-yours'`
 * means the edit tried to reword a message another chat sent — a `409`.
 * `'launching'` means a message for another computer is being sent, or was: the
 * old words are what went, and the person is told the edit came too late.
 *
 * @param sessionId - The session whose queue holds the message
 * @param messageId - The server-minted message id
 * @param edit - The words to replace, the move to make, or both
 */
export function editQueuedMessage(
  sessionId: string,
  messageId: string,
  edit: QueuedMessageEdit
): QueuedMessage | 'not-yours' | 'package-command' | 'launching' | undefined {
  // A chat bound to another computer keeps its words on the home's remote queue (W15).
  const remote = remoteQueueFor(sessionId);
  if (remote) return announced(sessionId, remote.edit(sessionId, messageId, edit));
  const store = getMessageQueueStore();
  if (!store || !isQueuedOn(sessionId, messageId)) return undefined;
  // Another chat's message is not the person's to reword (DOR-3060). Its row
  // holds the fenced envelope the model gets, and a person only ever sees its
  // words, so a reword would put another agent's words to the model unfenced,
  // as if the person wrote them. Refused out loud, never ignored: a reword that
  // answered "saved" and then vanished is the silent loss DOR-480 forbids. It
  // may still be moved or removed.
  const stored = store.get(messageId);
  // A text-only edit cannot replace a verified command selection; moving it is fine.
  if (edit.content !== undefined && stored?.packageCommand) return 'package-command';
  // A to-do's turn is the same (DOR-3088): its row holds the to-do's fenced prompt, queued in the
  // person's Direct chat at the to-do's own power, so nobody rewords it into something else.
  const notAPersons =
    stored !== undefined && (isChatClientId(stored.enqueuedBy) || stored.enqueuedBy === 'todos');
  if (edit.content !== undefined && notAPersons) {
    return 'not-yours';
  }
  // The move goes FIRST: it is the only half that can be refused (a bogus or
  // cross-session anchor), and the reword cannot fail on a row already
  // confirmed present. Committing the reword before checking the move would
  // answer 404 while silently changing what the message says (DOR-1178).
  let record = edit.move ? store.move(messageId, edit.move) : store.get(messageId);
  if (record && edit.content !== undefined) {
    record = store.updateContent(messageId, edit.content, {
      ...(edit.holdToDefault ? { holdToDefault: true } : {}),
    });
  }
  if (record) emitQueueUpdate(sessionId);
  return record ? toQueuedMessage(record) : undefined;
}

/**
 * Take a waiting message off the queue, announce it, and hand it back.
 *
 * The pending dispatch goes with the row. Leaving it armed would fire the
 * message anyway one wait-bound later — the person removed it and it would run
 * regardless, which is the worst possible reading of a Remove — and an adopted
 * row's entry has to go the same way, since it is the same kind of entry.
 * `'launching'`: a message for another computer already being sent stays.
 *
 * @param sessionId - The session whose queue holds the message
 * @param messageId - The server-minted message id
 */
export function cancelQueuedMessage(
  sessionId: string,
  messageId: string
): QueuedMessage | 'launching' | undefined {
  const remote = remoteQueueFor(sessionId);
  if (remote) return announced(sessionId, remote.remove(sessionId, messageId));
  const store = getMessageQueueStore();
  if (!store || !isQueuedOn(sessionId, messageId)) return undefined;
  cancelPendingDispatch(messageId);
  const removed = store.remove(messageId);
  if (removed) emitQueueUpdate(sessionId);
  return removed ? toQueuedMessage(removed) : undefined;
}

/**
 * Whether {@link cancelQueuedMessage} took the message off the queue.
 *
 * @param removed - Its answer.
 */
export function tookOff(removed: ReturnType<typeof cancelQueuedMessage>): boolean {
  return typeof removed === 'object';
}

/**
 * Empty a session's queue and hand every removed message back, in order.
 *
 * This is what a Stop does to the queue (spec `persistent-session-runtime` §3.5,
 * D4): "stop means stop everything queued." A person who pressed Stop and then
 * watched the next queued message fire has been lied to, so the whole queue goes
 * — but nothing they typed is destroyed. The returned rows travel back to the
 * composer as a draft, the same promise {@link cancelQueuedMessage}'s single-row
 * remove keeps (DOR-480).
 *
 * Two removals in lock-step, exactly as the single-row path pairs them:
 *
 * - **The in-memory pending dispatch of every waiting message is disarmed
 *   first.** `MessageQueueStore.clear` only deletes the durable rows; an armed
 *   pending entry runs from the plan it captured regardless of whether its row
 *   still exists, so clearing the store alone would still let the head fire one
 *   turn boundary later — precisely the "watched the next queued message fire"
 *   lie. Disarm before delete, never after.
 * - **A booting first turn's row is swept here too.** Such a row retires only on
 *   `turn_start` (`message-dispatcher.ts` `onTurnStart` → `store.remove`), which
 *   a boot stopped before it opens never reaches. Left in place it is re-adopted
 *   and re-run on the next dispatch (DOR-1192). Clearing the store row retires
 *   it, and `returnToQueue`'s own guard (it re-parks nothing whose row is
 *   already gone) keeps the interrupted launch from resurrecting it.
 *
 * Call this BEFORE the interrupt, so the turn ending there cannot let the pump
 * release the head of the queue on its way out.
 *
 * @param sessionId - The session whose queue to empty (request uuid or canonical)
 * @returns The removed messages the person wrote, head first; empty when no store is wired or the
 *   queue was already empty
 */
export function clearQueuedMessages(sessionId: string): QueuedMessage[] {
  const remote = remoteQueueFor(sessionId);
  if (remote) {
    const { removed, own } = remote.clear(sessionId);
    if (removed > 0) emitQueueUpdate(sessionId);
    return own;
  }
  // A turn still starting has nothing in its runtime to interrupt yet.
  stopStartingTurns(sessionId);
  // Nor has one still waiting for an agent program, whose words have no row here.
  stopSlotWaits(sessionId);
  const store = getMessageQueueStore();
  if (!store) return [];
  const queueKey = queueKeyOf(sessionId);
  for (const row of store.list(queueKey)) cancelPendingDispatch(row.id);
  const removed = store.clear(queueKey);
  if (removed.length > 0) emitQueueUpdate(sessionId);
  // Only the person's own words go back to their composer. Another chat's
  // message is cancelled with the rest, but handing it back as a draft would let
  // a Send put that agent's words to the model as the person's own (DOR-3060).
  return removed.filter((row) => !isChatClientId(row.enqueuedBy)).map(toQueuedMessage);
}

/** A remote queue's change, announced to every window like this Mac's. */
function announced<T extends string>(
  sessionId: string,
  message: QueuedMessage | T | undefined
): QueuedMessage | T | undefined {
  if (typeof message === 'object') emitQueueUpdate(sessionId);
  return message;
}
