/**
 * Joining adjacent agent messages only when the queue drains.
 *
 * Every send keeps its own durable row while it waits. Just before the head is
 * read into a turn, this folds the contiguous chat rows behind it into that
 * head. A person's row, a direct send's row, a non-queue disposition, a launch
 * already under way, or the size ceiling ends the join.
 *
 * A direct send (`direct-send`) is never joined, from either end: its caller
 * reads the reply of its own run, and the marks and the ceiling were decided
 * for that one caller (spec `send-to-an-agent` §18.1 item 7). A folded run
 * would end `superseded` with no reply of its own.
 *
 * @module services/session/message-dispatcher/join-chat-rows
 */
import { CHAT_MESSAGE_MAX, isChatClientId } from '@dorkos/shared/chat-client-id';
import { getMessageQueueStore, setQueuedWaitingOn } from '../message-queue-store.js';
import { emitQueueUpdate } from '../queue-stream-events.js';
import { queueKeyOf } from '../resolution/session-key-registry.js';
import { turnFacts } from '../turn-port/facts.js';
import {
  launching,
  pending,
  queuedChatJoinIsWired,
  repointQueuedChatJoin,
  steering,
} from './state.js';
import { toRuns } from './run-feed.js';

/**
 * The largest combined prompt a drain join may build.
 *
 * @internal Exported for testing.
 */
export const CHAT_DRAIN_JOIN_MAX = 5 * CHAT_MESSAGE_MAX;

/** Whether a row's own sender may no longer send, or nobody can tell: it launches alone, and is asked there. */
function senderGone(messageId: string): boolean {
  const runId = pending.get(messageId)?.runId;
  if (runId === undefined || !turnFacts()?.dispatcher) return false;
  return toRuns('joining sender', (feed) => feed.callerGone?.(runId) === true, true);
}

/**
 * Fold contiguous waiting chat rows behind the launching head into its turn.
 *
 * The joined rows' timers are disarmed without a lifecycle drop, and their
 * callers are settled as answered, not abandoned. Their chat-message records
 * move to the head first, so the head's normal start and settlement events
 * settle all of them together, and the head's launch reads every sender's
 * ceiling, hold and words from them.
 *
 * @param sessionId - The session whose queue is draining.
 * @param headRowId - The chat row about to launch.
 */
export function joinWaitingChatRows(sessionId: string, headRowId: string): void {
  const store = getMessageQueueStore();
  if (!store) return;
  const rows = store.list(queueKeyOf(sessionId));
  const headIndex = rows.findIndex((row) => row.id === headRowId);
  const head = rows[headIndex];
  if (
    headIndex !== 0 ||
    !head ||
    head.packageCommand ||
    head.originKind === 'direct-send' ||
    !isChatClientId(head.enqueuedBy) ||
    !queuedChatJoinIsWired()
  ) {
    return;
  }

  let content = head.content;
  let joined = false;
  for (const next of rows.slice(headIndex + 1)) {
    if (
      !isChatClientId(next.enqueuedBy) ||
      next.originKind === 'direct-send' ||
      next.packageCommand ||
      next.disposition !== 'queue' ||
      launching.has(next.id) ||
      steering.has(next.id) ||
      // A row held to the default joins only a head held the same way: the
      // head's flag is the one the joined turn launches under.
      (next.heldToDefault === true && head.heldToDefault !== true) ||
      // And only a head that kept the same limits (DOR-4350): the joined turn launches under
      // the head's, and a row's mark, ceiling or unattended answer must not be dropped.
      JSON.stringify(next.carriedLimits) !== JSON.stringify(head.carriedLimits) ||
      senderGone(next.id)
    ) {
      break;
    }
    const combined = `${content}\n\n${next.content}`;
    if (combined.length > CHAT_DRAIN_JOIN_MAX) break;
    // One transaction: a process that dies mid-fold must never leave the
    // head holding these words while their own row still waits to run them.
    if (!store.get(headRowId) || !store.get(next.id)) break;
    // Its run is `superseded` in the same transaction (transition 6): a join
    // starts only from the head and stops at a launching row, so the folded
    // run is always one still waiting (spec `turns-survive-restarts` §4.7).
    store.atomically(() => {
      store.updateContent(headRowId, combined);
      repointQueuedChatJoin(next.id, headRowId);
      toRuns('join', (feed) => feed.supersedeRow(next.id), undefined);
      store.remove(next.id);
    });
    const waiting = pending.get(next.id);
    if (waiting) clearTimeout(waiting.timer);
    pending.delete(next.id);
    setQueuedWaitingOn(next.id, undefined);
    // Its words go out with the head's turn: whatever its caller holds until
    // the turn settles (a launch-cap slot, a debug-buffer entry) is released.
    waiting?.folded();
    content = combined;
    joined = true;
  }
  if (joined) emitQueueUpdate(sessionId);
}

// The person first (spec `spin-off-chats` §3): a message a person (or anything
// but another chat) queues goes ahead of every row another chat sent, so a busy
// agent answers its person before its peers. Kept here, beside the join, so the
// computer side reaches no new file for it.
/**
 * Move a just-accepted row ahead of the first row another chat sent, unless
 * another chat sent it too. Done as a real move, so the queue a window shows
 * is the order it runs in, and a person can still reorder by hand afterwards.
 *
 * @param queueKey - The queue the row waits in.
 * @param rowId - The row just accepted.
 * @param clientId - Who sent it.
 */
export function putPersonFirst(queueKey: string, rowId: string, clientId: string): void {
  if (isChatClientId(clientId)) return;
  const store = getMessageQueueStore();
  const firstChatRow = store
    ?.list(queueKey)
    .find((row) => row.id !== rowId && isChatClientId(row.enqueuedBy));
  if (store && firstChatRow) store.move(rowId, { before: firstChatRow.id });
}
