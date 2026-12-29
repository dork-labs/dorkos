/**
 * What a person can do with a message another chat left waiting in this
 * chat's queue (DOR-3060): send it now, into the running turn, or not deliver
 * it at all.
 *
 * Neither changes what the model reads. Send now steers the stored row, which
 * is the fenced envelope, so the words still arrive as another chat's and never
 * as the person's own. And it joins the running turn only when every sender on
 * the row may (`mayChatSteer`: the turn already runs no looser than the
 * sender and carries its marks) and the row carries nothing its sender's turn
 * passed on; otherwise the row moves to the front and runs next, as its own
 * turn.
 *
 * @module services/conversations/chat-messages/queued/queued-chat-actions
 */
import type { ChatMessageRow } from '@dorkos/db';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import type { SteerQueuedChatMessageResponse } from '@dorkos/shared/schemas';
import {
  finishSteer,
  holdForSteer,
  releaseSteerHold,
} from '../../../session/message-dispatcher/pump.js';
import { isQueuedMessageLaunching } from '../../../session/message-dispatcher/state.js';
import { getMessageQueueStore } from '../../../session/message-queue-store.js';
import { queueKeyOf } from '../../../session/resolution/session-key-registry.js';
import { isChatClientId } from '@dorkos/shared/chat-client-id';
import { mayChatSteer, rowsCarryWords, rowsCeiling } from '../chat-message-ceiling.js';
import type { ChatMessageStore } from '../chat-message-store.js';
import { noteSteeredInto } from '../chat-started-turns.js';
import { moveToHead } from '../chat-queue-standing.js';

/** What Send now did, or why it could not act. */
export type QueuedChatSteerResult =
  { outcome: 'not-found' | 'not-chat-row' | 'launching' } | SteerQueuedChatMessageResponse;

/** What queued chat actions need from the chat-messaging composition root. */
export interface QueuedChatActionsDeps {
  /** The chat-message records behind durable queue rows. */
  store: ChatMessageStore;
  /** Whether the receiving chat currently has a running turn. */
  isBusy: (sessionId: string) => Promise<boolean>;
  /** The level a chat's current turn hands on, or unknown. */
  turnLevelOf: (sessionId: string) => TurnPermissionLevel | undefined;
  /** Deliver a fenced row into a running turn; true when it landed. */
  steerInto: (sessionId: string, content: string, messageId: string) => Promise<boolean>;
  /** Tell one chat's windows its messaging changed. */
  emitActivity: (sessionId: string) => void;
  /** The person's display name, or null when none is set. */
  operatorName: () => string | null;
}

let current: QueuedChatActionsDeps | undefined;

/**
 * Wire queued chat actions at boot, or clear them for test isolation.
 *
 * @param deps - The live chat services, or `undefined` to clear them.
 */
export function setQueuedChatActionsDeps(deps: QueuedChatActionsDeps | undefined): void {
  current = deps;
}

/** The queue row another chat sent, or why there is none. */
function chatRowOf(
  sessionId: string,
  queueRowId: string
): { outcome: 'not-found' | 'not-chat-row' } | { content: string } {
  const row = getMessageQueueStore()
    ?.list(queueKeyOf(sessionId))
    .find((candidate) => candidate.id === queueRowId);
  if (!row) return { outcome: 'not-found' };
  // A direct send never goes into the running turn: its caller reads its own run's reply
  // (spec `send-to-an-agent` §18.1 item 7), whatever client id its row carries.
  if (row.packageCommand || row.originKind === 'direct-send' || !isChatClientId(row.enqueuedBy))
    return { outcome: 'not-chat-row' };
  return { content: row.content };
}

/** Why Send now put a row first instead of joining the running turn. */
type MoveReason = 'no-running-turn' | 'steer-not-allowed' | 'steer-did-not-land';

/**
 * Why a row may not join the running turn now, or `null` when it may.
 *
 * A message runs at its receiving agent's own level (DOR-3440), but what its
 * sender's turn carried rides on the row: a teammate's chain, a network hold,
 * outside words, or a hold to the runtime's default. A running turn cannot
 * take those on after it started, so a
 * row that carries any of them never joins one; it runs next, as its own turn,
 * where launch applies them. The rest is the live check the send-time steer
 * makes, for every sender on the row.
 */
async function joinRefusal(
  deps: QueuedChatActionsDeps,
  sessionId: string,
  queueRowId: string,
  records: readonly ChatMessageRow[]
): Promise<MoveReason | null> {
  if (!(await deps.isBusy(sessionId).catch(() => false))) return 'no-running-turn';
  // A row held to the runtime's default (a pause kept limits only its plan
  // knew, DOR-3037) launches at that default; a running turn may be above it.
  const heldToDefault = getMessageQueueStore()?.get(queueRowId)?.heldToDefault === true;
  const carries = heldToDefault || rowsCeiling(records) !== undefined || rowsCarryWords(records);
  if (records.length === 0 || carries) return 'steer-not-allowed';
  return records.every((record) => mayChatSteer(deps, record.fromSessionId, sessionId))
    ? null
    : 'steer-not-allowed';
}

/**
 * Send a queued message from another chat into the receiving chat's running
 * turn, or put it first when it may not join that turn.
 *
 * The row is held before the first await: from then on no turn launches it
 * and no drain join folds it, so its words reach the model once, steered or as
 * a turn of their own.
 *
 * @param sessionId - The receiving chat.
 * @param queueRowId - The durable queue row.
 */
export async function steerQueuedChatMessage(
  sessionId: string,
  queueRowId: string
): Promise<QueuedChatSteerResult> {
  const deps = current;
  if (!deps) return { outcome: 'not-found' };
  const row = chatRowOf(sessionId, queueRowId);
  if ('outcome' in row) return row;
  if (!holdForSteer(queueRowId)) return { outcome: 'launching' };
  const records = deps.store.listByQueueMessage(queueRowId);
  let refusal: MoveReason | null;
  try {
    refusal = await joinRefusal(deps, sessionId, queueRowId, records);
    if (refusal === null) {
      const landed = await deps.steerInto(sessionId, row.content, queueRowId).catch(() => false);
      if (!landed) refusal = 'steer-did-not-land';
    }
  } catch (err) {
    releaseSteerHold(sessionId, queueRowId);
    throw err;
  }
  if (refusal !== null) {
    releaseSteerHold(sessionId, queueRowId);
    // Stop may have cleared the queue while this waited.
    if (!getMessageQueueStore()?.get(queueRowId)) return { outcome: 'not-found' };
    moveToHead(sessionId, queueRowId);
    return { outcome: 'moved-to-front', reason: refusal };
  }

  const senders = [...new Set(records.map((record) => record.fromSessionId))];
  noteSteeredInto(sessionId, senders);
  for (const record of records) {
    deps.store.update(record.id, { status: 'steered', queueMessageId: null });
  }
  finishSteer(sessionId, queueRowId);
  for (const sender of senders) deps.emitActivity(sender);
  deps.emitActivity(sessionId);
  return { outcome: 'steered' };
}

/**
 * The chat messages a queue row carries, read before it is removed, so
 * {@link noteRemovedBeforeDelivery} can name who removed them once it is gone.
 *
 * @param sessionId - The receiving chat.
 * @param queueRowId - The row about to be removed.
 * @returns The records, or an empty list for a row the person wrote, or one
 *   already starting: removing that one does not stop its turn.
 */
export function queuedChatRecordsOf(sessionId: string, queueRowId: string): ChatMessageRow[] {
  const deps = current;
  if (!deps || isQueuedMessageLaunching(queueRowId)) return [];
  const row = chatRowOf(sessionId, queueRowId);
  if ('outcome' in row) return [];
  return deps.store.listByQueueMessage(queueRowId);
}

/**
 * Tell each sender who took its message off the queue: its record says so
 * by name, which is what its Sent card and `chat_read` show.
 *
 * Called after the removal succeeded, so a row that started running in the
 * meantime is never called undelivered.
 *
 * @param records - What {@link queuedChatRecordsOf} read before the removal.
 * @param agentName - The agent that removed it; absent when the person did.
 */
export function noteRemovedBeforeDelivery(
  records: readonly ChatMessageRow[],
  agentName?: string
): void {
  const deps = current;
  if (!deps || records.length === 0) return;
  const name = agentName ?? deps.operatorName() ?? 'Someone';
  for (const record of records) {
    deps.store.update(record.id, {
      status: 'failed',
      failureReason: `${name} removed it before it was delivered.`,
    });
    deps.emitActivity(record.fromSessionId);
  }
}
