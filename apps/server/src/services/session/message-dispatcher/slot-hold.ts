/**
 * A message waits for an agent program in its queue, before its turn is built.
 *
 * A computer runs only so many agent programs at once. A turn gets its program
 * first and is built after, so everything it runs with is read when it starts:
 * {@link takeTurnSlot} asks the runtime first. With none free the message keeps
 * its row and its place, and the launch runs again from the top once one is,
 * holding it.
 *
 * Only messages somebody wrote to an agent wait here, for up to a day
 * ({@link waitsForSlot}). A room's turn, a schedule, a beat, an outside sender's
 * message and anything else keep the shorter wait inside the turn: late is worth
 * nothing for them, or their source has its own limit.
 *
 * @module services/session/message-dispatcher/slot-hold
 */
import { decodeTime } from 'ulidx';
import { RunIdSchema, type TurnOrigin } from '@dorkos/shared/turn-port';
import type { QueuedWaitingOn } from '@dorkos/shared/types';
import { SESSIONS } from '../../../config/constants.js';
import { logError, logger } from '../../../lib/logger.js';
import { getMessageQueueStore, setQueuedWaitingOn } from '../message-queue-store.js';
import { emitQueueUpdate } from '../queue-stream-events.js';
import { primaryOf } from '../resolution/session-key-registry.js';
import { holdInQueue } from './park.js';
import { pumpLocked, schedulePump } from './pump.js';
import { feedRun } from './run-feed.js';
import {
  emitLifecycle,
  inFlight,
  launching,
  pending,
  tellGivenUp,
  withDispatchMutex,
} from './state.js';
import type { DispatchPlan } from './types.js';

/** How soon a message whose ending could not be saved is tried again. */
const GIVE_UP_RETRY_MS = 60_000;

/** One wait for a program. */
interface Ticket {
  plan: DispatchPlan;
  cancel(): void;
}

/** Messages waiting for a program, by message id. */
const tickets = new Map<string, Ticket>();
/** Programs held for a message until its launch is over, by message id. */
const held = new Map<string, () => void>();
/** When each waiting message first asked in this process. */
const firstAsked = new Map<string, number>();

/** Kinds a person typed. */
const PERSON_KINDS: ReadonlySet<TurnOrigin['kind']> = new Set(['interactive', 'session-relay']);

/** What started a message: its plan says, or its row once a restart rebuilt the plan. */
function kindOf(plan: DispatchPlan): TurnOrigin['kind'] | undefined {
  const row = getMessageQueueStore()?.get(plan.messageId);
  return row?.originKind ?? plan.turn.origin?.kind;
}

/** Whether a person of this space typed it: known to DorkOS, not held as somebody it can't vouch for. */
function personTyped(plan: DispatchPlan): boolean {
  const kind = kindOf(plan);
  if (kind === undefined || !PERSON_KINDS.has(kind)) return false;
  return getMessageQueueStore()?.get(plan.messageId)?.heldToDefault === false;
}

/**
 * Whether a message waits for a program in its queue, for up to a day. A named
 * list, by the origin the server stamped: one chat's message or report to
 * another, a chat one agent starts for another, words a signed-in person typed,
 * and DorkOS saying such a message was given up. Anything new or unknown is not
 * on it.
 *
 * @param plan - The message about to start
 */
function waitsForSlot(plan: DispatchPlan): boolean {
  if (plan.transient || plan.whenBusy !== 'queue' || plan.turn.protectedTurn) return false;
  const kind = kindOf(plan);
  // A chat's first message stays at its source; an agent's own post over HTTP has a row.
  if (plan.wordsAtSource) {
    const { origin } = plan.turn;
    if (origin?.kind === 'resume') return origin.about !== undefined;
    return kind === 'agent-launch' || kind === 'chat-message';
  }
  if (!getMessageQueueStore()?.get(plan.messageId)) return false;
  return kind === 'chat-message' || personTyped(plan);
}

/** When a message was sent: its run's own time, or its row's, whichever is earlier. */
function sentAt(plan: DispatchPlan): number {
  const times = [Date.now()];
  const row = getMessageQueueStore()?.get(plan.messageId);
  if (row) times.push(row.enqueuedAt);
  if (plan.runId !== undefined && RunIdSchema.safeParse(plan.runId).success) {
    times.push(decodeTime(plan.runId));
  }
  return Math.min(...times);
}

/**
 * Whether typed words were sent over a day ago, the longest they wait for a
 * program. After a restart such words start only on the person's next Send.
 *
 * @param row - The queue row holding the words
 */
export function sentOverADayAgo(row: { enqueuedAt: number }): boolean {
  return Date.now() - row.enqueuedAt > SESSIONS.MESSAGE_SLOT_WAIT_MS;
}

/** How long a person's words wait before their turn says when they were sent. */
const SENT_LONG_AGO_MS = 60 * 60_000;

/**
 * When a person sent words that waited over an hour, for the note the agent
 * reads beside them. Another chat's message says it in its own header.
 *
 * @param plan - The message about to start
 */
export function sentLongAgo(plan: DispatchPlan): { sentAt?: string } {
  const kind = kindOf(plan);
  if (kind === undefined || !PERSON_KINDS.has(kind)) return {};
  const at = sentAt(plan);
  return Date.now() - at > SENT_LONG_AGO_MS ? { sentAt: new Date(at).toISOString() } : {};
}

/** What every window is told a waiting message waits on. */
function waitingOnComputer(since: number, until: number): QueuedWaitingOn {
  return {
    reason: 'computer-busy',
    holding: { agents: 0, shells: 0, other: 0 },
    pins: [],
    since,
    releaseAt: until,
  };
}

/**
 * Get the program a message's turn needs, or make the message wait for one.
 * Called first in a launch, so every check after it is made with the program in
 * hand. {@link releaseTurnSlot} gives it back once the launch is over.
 *
 * @param plan - The message about to start
 * @returns True to go on with the launch; false when it waits, or was given up
 */
export function takeTurnSlot(plan: DispatchPlan): boolean {
  const { messageId, runtime } = plan;
  if (held.has(messageId)) return true;
  // An earlier wait is replaced, never doubled. Its place is kept: that is when it was sent.
  tickets.get(messageId)?.cancel();
  tickets.delete(messageId);
  if (!runtime.claimTurnSlot || !waitsForSlot(plan)) return true;
  const now = Date.now();
  const asked = firstAsked.get(messageId) ?? now;
  const since = sentAt(plan);
  // Never less than the ordinary wait, so a message found past its day after a
  // long shutdown still gets one real try.
  const until = Math.max(since + SESSIONS.MESSAGE_SLOT_WAIT_MS, asked + SESSIONS.WARM_SLOT_WAIT_MS);
  let parked = false;
  const ticket: Ticket = { plan, cancel: () => undefined };
  const answer = runtime.claimTurnSlot(plan.sessionId, {
    since,
    until,
    goesFirst: personTyped(plan),
    // Taken off the queue, or another turn of its chat runs: that turn's end asks again.
    isWanted: () => !parked || (pending.has(messageId) && !inFlight.has(plan.sessionKey)),
    onAnswer: (release) => onAnswer(plan, ticket, release),
  });
  if (answer.ready) {
    firstAsked.delete(messageId);
    held.set(messageId, answer.release);
    return true;
  }
  if (now >= until) {
    answer.cancel();
    giveUp(plan);
    return false;
  }
  ticket.cancel = answer.cancel;
  tickets.set(messageId, ticket);
  firstAsked.set(messageId, asked);
  feedRun(plan, 'wait for a program', (feed, runId) => feed.waiting(runId, 'machine_full'));
  holdInQueue(plan, waitingOnComputer(since, until));
  parked = true;
  if (asked === now) sayStillWaiting(messageId);
  return false;
}

/** Tell the message's sender, once, that it still waits. */
function sayStillWaiting(messageId: string): void {
  const timer = setTimeout(() => {
    if (slotWaitOf(messageId)) emitLifecycle({ phase: 'waiting', messageId });
  }, SESSIONS.STILL_WAITING_MS);
  timer.unref?.();
}

/**
 * Give back the program a launch held. Safe to call for a message that held none.
 *
 * @param messageId - The message whose launch is over
 */
export function releaseTurnSlot(messageId: string): void {
  const release = held.get(messageId);
  held.delete(messageId);
  release?.();
}

/**
 * Whether a chat's next message waits for a program, so a person's message
 * sent now may go ahead of it.
 *
 * @param sessionKey - The resolved session id
 */
export function chatWaitsForSlot(sessionKey: string): boolean {
  for (const entry of pending.values()) {
    if (entry.sessionKey === sessionKey && entry.held?.reason === 'computer-busy') return true;
  }
  return false;
}

/**
 * What a message waiting for a program waits on, or `undefined` when it does not.
 *
 * @param messageId - The message
 */
export function slotWaitOf(messageId: string): QueuedWaitingOn | undefined {
  const held = pending.get(messageId)?.held;
  return held?.reason === 'computer-busy' ? held : undefined;
}

/**
 * Stop waiting for a program for one message, which left its queue.
 *
 * @param messageId - The message
 */
export function forgetSlotWait(messageId: string): void {
  tickets.get(messageId)?.cancel();
  tickets.delete(messageId);
  firstAsked.delete(messageId);
}

/**
 * End the waits of a chat's turns whose words stay at their source (a chat's
 * first message, say): a stop of the chat stops them for good. Rows in the
 * chat's queue are the stop's own to clear.
 *
 * @param sessionId - The chat, by any id it is known by
 * @returns How many were waiting
 */
export function stopSlotWaits(sessionId: string): number {
  const sessionKey = primaryOf(sessionId);
  let ended = 0;
  for (const [messageId, { plan }] of [...tickets]) {
    if (!plan.wordsAtSource || primaryOf(plan.sessionKey) !== sessionKey) continue;
    const entry = pending.get(messageId);
    if (!entry) continue;
    forgetSlotWait(messageId);
    clearTimeout(entry.timer);
    pending.delete(messageId);
    feedRun(plan, 'stopped', (feed, runId) => feed.cancel(runId, 'stopped'));
    emitLifecycle({ phase: 'dropped', messageId, reason: 'removed' });
    plan.turn.onSettled?.('failed');
    ended += 1;
  }
  if (ended > 0) schedulePump(sessionKey);
  return ended;
}

/** A program is free for a waiting message, or none came: run its chat's queue again. */
function onAnswer(plan: DispatchPlan, ticket: Ticket, release: (() => void) | undefined): void {
  const { messageId } = plan;
  const sessionKey = primaryOf(plan.sessionKey);
  void withDispatchMutex(sessionKey, async () => {
    const entry = pending.get(messageId);
    if (tickets.get(messageId) !== ticket || !entry) return release?.();
    tickets.delete(messageId);
    if (release) held.set(messageId, release);
    entry.held = undefined;
    pumpLocked(sessionKey);
    // Its chat launched something else, or nothing may start there now.
    if (!launching.has(messageId)) releaseTurnSlot(messageId);
  }).catch((err: unknown) => {
    releaseTurnSlot(messageId);
    logger.warn('[MessageDispatcher] a message could not start with its program', {
      sessionId: sessionKey,
      messageId,
      ...logError(err),
    });
  });
}

/**
 * No program came free in a day: the message will not run. Its row, its run and
 * what its sender is told change in one write, so a restart neither loses nor
 * repeats that.
 */
function giveUp(plan: DispatchPlan): void {
  const { messageId, sessionKey } = plan;
  const store = getMessageQueueStore();
  const end = (): void => {
    feedRun(plan, 'computer busy', (feed, runId) => feed.cancel(runId, 'computer_busy'));
    // A person's words come back to them as a draft; anybody else's row goes.
    if (personTyped(plan)) store?.markUnsent(messageId);
    else store?.remove(messageId, undefined, 'cancelled');
    tellGivenUp(messageId);
  };
  try {
    if (store) store.atomically(end);
    else end();
  } catch (err) {
    logger.error('[MessageDispatcher] could not end a message that waited too long', {
      sessionId: sessionKey,
      messageId,
      ...logError(err),
    });
    const now = Date.now();
    holdInQueue(plan, waitingOnComputer(now, now + GIVE_UP_RETRY_MS));
    return;
  }
  firstAsked.delete(messageId);
  pending.delete(messageId);
  setQueuedWaitingOn(messageId, undefined);
  emitLifecycle({ phase: 'dropped', messageId, reason: 'computer_busy' });
  emitQueueUpdate(sessionKey);
  logger.warn('[MessageDispatcher] a message was given up: every agent program stayed busy', {
    sessionId: sessionKey,
    messageId,
  });
  plan.turn.onSettled?.('failed');
  schedulePump(sessionKey);
}

/**
 * Forget every wait and every held program.
 *
 * @internal Exported for testing only, through `resetMessageDispatcher`.
 */
export function forgetTurnSlots(): void {
  for (const ticket of tickets.values()) ticket.cancel();
  tickets.clear();
  for (const id of [...held.keys()]) releaseTurnSlot(id);
  firstAsked.clear();
}
