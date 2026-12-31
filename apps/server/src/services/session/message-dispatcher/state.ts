/**
 * The message dispatcher's in-memory state: open turns, waiting messages,
 * launches under way, waiting agent compactions and the per-session dispatch
 * mutex, plus the lifecycle listeners and the queued-chat ceiling resolver.
 *
 * Every other dispatcher module reads and writes the same maps through here, so
 * there is exactly one copy of each.
 *
 * @module services/session/message-dispatcher/state
 */
import type {
  AgentRuntime,
  TurnPermissionBound,
  TurnPermissionCeiling,
} from '@dorkos/shared/agent-runtime';
import type { TriggerTurnDeps } from '../trigger-turn.js';
import type { CarriedHoldRead } from '@dorkos/shared/computer-records';
import type { ChainOrigin } from '@dorkos/shared/turn-start-carries';
import { isExtensionClientId } from '@dorkos/shared/extension-id';
import { isChatClientId } from '@dorkos/shared/chat-client-id';
import { limitsKeyOf } from '../turn-port/launch-gate.js';
import { primaryOf } from '../resolution/session-key-registry.js';
import { logger } from '../../../lib/logger.js';
import type {
  DispatchLifecycleEvent,
  DispatchPlan,
  InFlightTurn,
  PendingAgentCompaction,
  PendingDispatch,
} from './types.js';

/**
 * How many times each session's queue has been released — a turn boundary or
 * the runtime's gate release (DOR-2065). A held attempt compares it before and
 * after: a release that landed while the attempt was out (Switch now, the work
 * ending) found nothing parked to release, so the attempt retries at once.
 */
export const releases = new Map<string, number>();
/** Turns open right now, keyed by resolved session id. */
export const inFlight = new Map<string, InFlightTurn>();
/**
 * Each session's open AGENT-started turns: how many are open, and the
 * {@link inFlight} token they claimed the slot under, if they hold it.
 *
 * Kept apart from the slot so {@link noteRuntimeTurnClosed} can tell its own
 * claim from a dispatched turn's — the two race by construction, since a
 * runtime turn opens exactly when the process talks with nothing dispatched.
 * Counted because several can be open at once (DOR-2829), and the slot is
 * theirs until the last one ends.
 *
 * **The count is load-bearing.** While it is above zero no queued message
 * launches on the session, so every open must be matched by exactly one close.
 * `runtime-turns/runtime-turn.ts` guarantees that (one guarded release per
 * turn, on every path), and the last close checks the count against the
 * runtime's own view ({@link noteRuntimeTurnClosed}).
 */
export const runtimeTurns = new Map<string, { open: number; token?: symbol }>();
/** Accepted messages waiting to launch, keyed by message id. */
export const pending = new Map<string, PendingDispatch>();
/**
 * Messages whose launch is under way: out of {@link pending}, still on the
 * queue.
 *
 * The gap between the two is not instantaneous. A launch leaves `pending`
 * synchronously and the row leaves the store at `turn_start`, and between those
 * two moments the turn is awaiting its neutral context bag — real filesystem
 * work. A row seen in that window is on disk with no pending entry behind it,
 * which is precisely what {@link adoptQueuedMessages} takes to mean "a previous
 * process left this", so it would adopt a message that is at this instant being
 * sent — running somebody's words twice and reporting a queue recovery on a
 * server that never restarted.
 */
export const launching = new Set<string>();
/**
 * Queue rows a person is sending into the running turn right now (Send now,
 * DOR-3060). The row keeps its place and its pending entry while the steer is
 * in flight, but nothing launches it: its words reach the model once, either
 * steered or as a turn of their own, never both.
 */
export const steering = new Set<string>();

/**
 * The ceiling a queued message another chat sent launches under (spec
 * `spin-off-chats` §3), read from that chat's own record of the send at the
 * moment the turn LAUNCHES, not when it was accepted: a drain join gains
 * senders just before launch, and a row adopted after a restart has no
 * in-memory plan to carry one. Wired at boot by the chat-message service.
 */
export type QueuedChatCeilingResolver = (messageId: string) => TurnPermissionCeiling | undefined;

let queuedChatCeiling: QueuedChatCeilingResolver | undefined;

/**
 * Wire (or clear) how a chat-sent queue row's ceiling is read.
 *
 * @param resolver - Reads a row's ceiling; `undefined` clears it.
 */
export function setQueuedChatCeilingResolver(
  resolver: QueuedChatCeilingResolver | undefined
): void {
  queuedChatCeiling = resolver;
}

/**
 * Whether a chat-sent queue row carries its sender's network hold on (DOR-3561), and the sources
 * it names when they were recorded (spec `fewer-asks` §8.2).
 */
export type QueuedChatHoldResolver = (messageId: string) => CarriedHoldRead;

let queuedChatHold: QueuedChatHoldResolver | undefined;

/**
 * Wire (or clear) how a chat-sent queue row's carried hold is read.
 *
 * @param resolver - Reads whether a row carries a hold; `undefined` clears it.
 */
export function setQueuedChatHoldResolver(resolver: QueuedChatHoldResolver | undefined): void {
  queuedChatHold = resolver;
}

/** What the `HEARTBEAT.md` a beat runs from carries, by the beat's message id. */
export interface BeatFileCarry {
  hold(messageId: string): CarriedHoldRead;
  words(messageId: string): boolean;
  /** The teammate's chain it carries, if any. */
  ceiling(messageId: string): TurnPermissionCeiling | undefined;
}

let beatFileCarry: BeatFileCarry | undefined;

/**
 * Wire (or clear) how what a beat's file carries is read: at launch, as a chat-sent row's is.
 *
 * @param next - Reads it; `undefined` clears it.
 */
export function setBeatFileCarry(next: BeatFileCarry | undefined): void {
  beatFileCarry = next;
}

/**
 * Whether a launching message carries a sender's network hold on, as a mark: read like
 * {@link launchCeiling}, from the chat's own record of the send at launch.
 *
 * @param clientId - Who queued the row.
 * @param messageId - The row's id.
 */
export function launchCarriesHold(clientId: string, messageId: string): boolean {
  return launchCarriedHold(clientId, messageId) !== false;
}

/**
 * {@link launchCarriesHold}, with the sources the hold names when every carrying row recorded
 * them (spec `fewer-asks` §8.2). A row that cannot be found carries a hold with none.
 *
 * @param clientId - Who queued the row.
 * @param messageId - The row's id.
 */
function launchCarriedHold(clientId: string, messageId: string): CarriedHoldRead {
  if (!isChatClientId(clientId)) return beatFileCarry?.hold(messageId) ?? false;
  const key = limitsKeyOf(messageId);
  return key === null ? true : (queuedChatHold?.(key) ?? false);
}

/**
 * Notes, for the turn seam, what a launching message's carried hold read from (spec `fewer-asks`
 * §8.2), by the id the runtime gets. Wired by the space side (`carried-sources.ts`); unwired, no
 * launch is found explained and every carried hold keeps its card.
 */
export type CarriedLaunchNote = (
  runtimeMessageId: string,
  chat: string,
  read: CarriedHoldRead,
  besideHold: boolean
) => void;

let carriedLaunchNote: CarriedLaunchNote | undefined;

/**
 * Wire (or clear) where a launch's carried hold is noted.
 *
 * @param note - Notes a launch's carried hold; `undefined` clears it.
 */
export function setCarriedLaunchNote(note: CarriedLaunchNote | undefined): void {
  carriedLaunchNote = note;
}

/**
 * Note, for the turn seam, what a launching message's carried hold read from (spec `fewer-asks`
 * §8.2), by the id the runtime gets: the one place a start can be found explained by a carried
 * hold. Anything else that marks the same launch leaves it unexplained. Answers whether the
 * launch carries a hold ({@link launchCarriesHold}), so the rows are read once.
 *
 * @param runtimeMessageId - The id the launching turn is sent with.
 * @param plan - The launching message.
 * @param keptOutsider - Whether the row kept a hold of its own (DOR-4350).
 */
export function noteLaunchCarriedHold(
  runtimeMessageId: string,
  plan: Pick<DispatchPlan, 'clientId' | 'messageId' | 'sessionId' | 'turn'>,
  keptOutsider: boolean
): boolean {
  const besideHold =
    keptOutsider || plan.turn.carriedMarks?.outsider === true || isExtensionClientId(plan.clientId);
  const read = launchCarriedHold(plan.clientId, plan.messageId);
  carriedLaunchNote?.(runtimeMessageId, primaryOf(plan.sessionId), read, besideHold);
  return read !== false;
}

/** Whether a chat-sent queue row carries its sender's outside words on (DOR-4029). */
export type QueuedChatWordsResolver = (messageId: string) => boolean;

let queuedChatWords: QueuedChatWordsResolver | undefined;

/**
 * Wire (or clear) how a chat-sent queue row's carried outside words are read.
 *
 * @param resolver - Reads whether a row carries them; `undefined` clears it.
 */
export function setQueuedChatWordsResolver(resolver: QueuedChatWordsResolver | undefined): void {
  queuedChatWords = resolver;
}

/**
 * Whether a launching message carries a sender's outside words on: read like
 * {@link launchCarriesHold}, from the chat's own record of the send at launch, so a row
 * adopted after a restart still carries them.
 *
 * @param clientId - Who queued the row.
 * @param messageId - The row's id.
 */
export function launchCarriesWords(clientId: string, messageId: string): boolean {
  if (!isChatClientId(clientId)) return beatFileCarry?.words(messageId) ?? false;
  const key = limitsKeyOf(messageId);
  return key === null || queuedChatWords?.(key) === true;
}

/**
 * Who started the chain of the chats behind a chat-sent queue row, from the origin each sender's
 * record held when it sent; `undefined` for a row no chat sent.
 */
export type QueuedChatOriginResolver = (messageId: string) => ChainOrigin | undefined;

let queuedChatOrigin: QueuedChatOriginResolver | undefined;

/**
 * Wire (or clear) how a chat-sent queue row's chain origin is read.
 *
 * @param resolver - Reads a row's origin; `undefined` clears it.
 */
export function setQueuedChatOriginResolver(resolver: QueuedChatOriginResolver | undefined): void {
  queuedChatOrigin = resolver;
}

/**
 * Notes, for the turn seam, who started the chain of a message on its way into a chat, by the id
 * the runtime gets; `undefined` drops the note. Wired by the space side (`message-origins.ts`);
 * unwired, nothing is noted and the message's chain is not known.
 */
export type MessageOriginNote = (
  runtimeMessageId: string,
  sessionId: string,
  origin: ChainOrigin | undefined
) => void;

let messageOriginNote: MessageOriginNote | undefined;

/**
 * Wire (or clear) where a message's chain origin is noted.
 *
 * @param note - Notes a message's origin; `undefined` clears it.
 */
export function setMessageOriginNote(note: MessageOriginNote | undefined): void {
  messageOriginNote = note;
}

/**
 * Note a message's chain origin through the wired {@link MessageOriginNote}.
 *
 * @param runtimeMessageId - The id the runtime is handed the message with.
 * @param sessionId - The chat it goes to.
 * @param origin - Who started its chain; `undefined` when nothing recorded one.
 */
export function noteChainOriginOf(
  runtimeMessageId: string,
  sessionId: string,
  origin: ChainOrigin | undefined
): void {
  messageOriginNote?.(runtimeMessageId, sessionId, origin);
}

/**
 * Note, for the turn seam, who started the chain of a launching message, by the id the runtime
 * gets: read afresh from the senders' rows at every launch, so a joined row and one adopted after
 * a restart count. `unknown` when they cannot be found or read.
 *
 * @param runtimeMessageId - The id the launching turn is sent with.
 * @param plan - The launching message.
 */
export function noteLaunchChainOrigin(
  runtimeMessageId: string,
  plan: Pick<DispatchPlan, 'clientId' | 'messageId' | 'sessionId'>
): void {
  noteChainOriginOf(runtimeMessageId, plan.sessionId, launchChainOrigin(plan));
}

function launchChainOrigin(
  plan: Pick<DispatchPlan, 'clientId' | 'messageId'>
): ChainOrigin | undefined {
  try {
    const key = limitsKeyOf(plan.messageId);
    const found = key === null ? 'unknown' : queuedChatOrigin?.(key);
    // A chat sent it, but no row says so: its chain is not known.
    return found ?? (isChatClientId(plan.clientId) ? 'unknown' : undefined);
  } catch (err) {
    logger.warn('[MessageDispatcher] could not read who started a message’s chain', {
      messageId: plan.messageId,
      error: err instanceof Error ? err.message : String(err),
    });
    return 'unknown';
  }
}

/**
 * The ceiling a launching message runs under: the caller's own, plus a bound
 * read from who queued the row.
 *
 * - A row another chat sent adds a teammate's chain its sender carried, if any, and a beat the
 *   one its file carries.
 * - A row marked held to the default (a network sign-in's words, DOR-3037) adds
 *   the runtime's default, for the same reason: after a restart, or after
 *   somebody on the network rewords a row a person queued here, no plan carries it.
 *
 * @param clientId - Who queued the row.
 * @param messageId - The row's id.
 * @param own - The ceiling the launching plan carries, if any.
 * @param heldToDefault - Whether the row is marked held to the default.
 */
export function launchCeiling(
  clientId: string,
  messageId: string,
  own: TurnPermissionCeiling | undefined,
  heldToDefault = false
): TurnPermissionCeiling | undefined {
  const list = (c: TurnPermissionCeiling): readonly TurnPermissionBound[] =>
    Array.isArray(c) ? (c as readonly TurnPermissionBound[]) : [c as TurnPermissionBound];
  const bounds: TurnPermissionBound[] = [];
  const key = isChatClientId(clientId) ? limitsKeyOf(messageId) : undefined;
  // A key nobody could find holds the message to the default (fail closed).
  const fromChat: TurnPermissionCeiling | undefined =
    key === null
      ? 'runtime-default'
      : key === undefined
        ? beatFileCarry?.ceiling(messageId)
        : queuedChatCeiling?.(key);
  if (fromChat !== undefined) bounds.push(...list(fromChat));
  const ownBounds = own === undefined ? [] : list(own);
  if (heldToDefault && ![...ownBounds, ...bounds].includes('runtime-default')) {
    bounds.push('runtime-default');
  }
  if (bounds.length === 0) return own;
  if (own === undefined) return bounds.length === 1 ? bounds[0]! : bounds;
  return [...ownBounds, ...bounds];
}

/**
 * Whether a queued message is being launched right now: its words are being
 * read into a turn, so it may no longer be edited, removed, or drain-joined
 * into another row.
 *
 * @param messageId - The queue row's id.
 */
export function isQueuedMessageLaunching(messageId: string): boolean {
  return launching.has(messageId);
}

/**
 * Whether this process holds a live entry that will run a queue row: one
 * waiting in line, or one on its way out. A row on disk with neither (a restart
 * left it) runs only once something adopts it.
 *
 * @param messageId - The queue row's id.
 * @internal Exported for testing.
 */
export function isQueuedMessageArmed(messageId: string): boolean {
  return pending.has(messageId) || launching.has(messageId);
}

/**
 * Whether a person is sending this queued message into the running turn right
 * now (Send now, DOR-3060): it may not be removed until that ends.
 *
 * @param messageId - The queue row's id.
 */
export function isQueuedMessageSteering(messageId: string): boolean {
  return steering.has(messageId);
}

/** Re-points the chat-message records of a drain-joined row to its surviving row. */
export type QueuedChatJoiner = (fromRowId: string, toRowId: string) => void;

let queuedChatJoiner: QueuedChatJoiner | undefined;

/**
 * Wire (or clear) how a drain join re-points chat-message records.
 *
 * @param joiner - Moves records between queue row ids; `undefined` clears it.
 */
export function setQueuedChatJoiner(joiner: QueuedChatJoiner | undefined): void {
  queuedChatJoiner = joiner;
}

/** Whether chat messaging has wired record re-pointing for drain joins. */
export function queuedChatJoinIsWired(): boolean {
  return queuedChatJoiner !== undefined;
}

/**
 * Re-point one joined row's chat-message records to the row that will launch.
 *
 * @param fromRowId - The queue row being folded away.
 * @param toRowId - The queue row whose turn will carry both envelopes.
 * @returns False when chat messaging has not wired the joiner.
 */
export function repointQueuedChatJoin(fromRowId: string, toRowId: string): boolean {
  if (!queuedChatJoiner) return false;
  queuedChatJoiner(fromRowId, toRowId);
  return true;
}

/** Agent-requested summaries waiting to run, one per session at most, keyed by primary id. */
export const pendingCompactions = new Map<string, PendingAgentCompaction>();
/** Tail of each session's dispatch mutex chain; dropped when it drains. */
export const dispatchMutex = new Map<string, Promise<void>>();
/** Sessions the fleet has reported gone, awaiting the next sweep. */
export const orphanedSessions = new Set<string>();

/** Everyone listening through {@link onDispatchLifecycle}. */
export const lifecycleListeners = new Set<(event: DispatchLifecycleEvent) => void>();
/**
 * Messages whose rows the orphan sweep deleted while their launch was under
 * way. If that launch then starts no turn, the drop is the session's going,
 * not a person's Remove, and is reported as such.
 */
export const sweptWhileLaunching = new Set<string>();

/**
 * Hear every accepted message start, settle or drop, whoever sent it and
 * however it got here — including rows {@link adoptQueuedMessages} recovered
 * after a restart, whose original caller's callbacks died with the old process.
 * That is what this exists for: a sender that has to learn, by message id, what
 * became of a message it was told was accepted (`ctx.agent.send`, DOR-2683).
 *
 * Listeners run synchronously inside the dispatcher's own bookkeeping, so they
 * must be quick and must not throw; a throw is logged and swallowed.
 *
 * @param listener - Receives each {@link DispatchLifecycleEvent}
 * @returns A function that stops listening
 */
export function onDispatchLifecycle(listener: (event: DispatchLifecycleEvent) => void): () => void {
  lifecycleListeners.add(listener);
  return () => {
    lifecycleListeners.delete(listener);
  };
}

/**
 * Tell every lifecycle listener about one event, logging and swallowing a throw.
 *
 * @param event - What happened to the message
 */
export function emitLifecycle(event: DispatchLifecycleEvent): void {
  for (const listener of lifecycleListeners) {
    try {
      listener(event);
    } catch (err) {
      logger.warn('[MessageDispatcher] a lifecycle listener threw', {
        messageId: event.messageId,
        phase: event.phase,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/**
 * Run `fn` with this session's dispatch mutex held.
 *
 * Every decision that starts or ends a turn goes through here, so two of them
 * cannot interleave on one session. The mutex is released as soon as the
 * decision is made — it is never held for the turn's duration, which is the
 * write-lock's job.
 *
 * **What it does NOT serialize: the warm-process reaper.** An earlier note here
 * said the reaper shared this mutex, and the code was written trusting it — a
 * reap landing between the router reading `canStageSession` and
 * {@link deliverStage} taking this lock was therefore reported as an adapter bug
 * (DOR-1325). The reaper is a timer inside the claude-code session registry and
 * takes nothing from this module; every holder of this mutex is in this file.
 * Anything that must survive a reap has to re-ask after the fact rather than
 * assume the lock froze the world.
 *
 * @param sessionKey - The resolved session id to serialize on
 * @param fn - The critical section
 */
export async function withDispatchMutex<T>(
  sessionKey: string,
  fn: () => T | Promise<T>
): Promise<T> {
  const previous = dispatchMutex.get(sessionKey) ?? Promise.resolve();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => held);
  dispatchMutex.set(sessionKey, chained);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    // Only the CURRENT tail may drop the entry; a later waiter has already
    // chained onto ours and must keep its place.
    if (dispatchMutex.get(sessionKey) === chained) dispatchMutex.delete(sessionKey);
  }
}

/**
 * Builds the runtime-neutral port `triggerTurn` needs from a resolved runtime.
 *
 * The builder itself lives in `turn-deps.ts`, inside the dispatcher boundary
 * (`dispatcher-single-ingress.test.ts`). `message-dispatcher.ts` registers it
 * here when that module loads, before any message can be launched.
 */
let turnDepsBuilder: ((runtime: AgentRuntime) => TriggerTurnDeps) | undefined;

/**
 * Register the builder {@link buildTurnDeps} calls.
 *
 * @param builder - The dispatcher-owned `turnDeps` port
 */
export function setTurnDepsBuilder(builder: (runtime: AgentRuntime) => TriggerTurnDeps): void {
  turnDepsBuilder = builder;
}

/**
 * Build the runtime-neutral port `triggerTurn` needs, through the registered builder.
 *
 * @param runtime - The runtime the launching message's session resolves to
 */
export function buildTurnDeps(runtime: AgentRuntime): TriggerTurnDeps {
  if (!turnDepsBuilder) throw new Error('The message dispatcher has not been loaded.');
  return turnDepsBuilder(runtime);
}

// Turns whose words the runtime has not taken yet, so a Stop pressed while one
// starts sends nothing (DOR-5295). A runtime can take seconds to get ready, and
// until it sends the words there is nothing in it to interrupt: the Stop is
// noted here and read at each step of the start, last by the runtime itself.

/** One launch, from its beginning until its turn is over. */
interface StartingTurn {
  readonly sessionKey: string;
  stopped: boolean;
  /** The runtime has the words, or may have: a Stop is the runtime's from here. */
  sent: boolean;
}

/** Launches under way, by message id. */
const starting = new Map<string, StartingTurn>();

/** What a launch reads and tells about its own start. */
export interface StartWatch {
  /** Whether a Stop landed before the words went out. */
  stopped(): boolean;
  /** Ask for the last time: false means the words go out now. */
  lastAsk(): boolean;
  /** The launch is over, whichever way it ended. */
  done(): void;
}

/**
 * Watch one launch for a Stop.
 *
 * @param messageId - The launching message.
 * @param sessionKey - Its chat.
 */
export function watchStart(messageId: string, sessionKey: string): StartWatch {
  const turn: StartingTurn = { sessionKey, stopped: false, sent: false };
  starting.set(messageId, turn);
  return {
    stopped: () => turn.stopped,
    lastAsk: () => {
      if (!turn.stopped) turn.sent = true;
      return turn.stopped;
    },
    done: () => {
      if (starting.get(messageId) === turn) starting.delete(messageId);
    },
  };
}

/**
 * A person pressed Stop: every turn of the chat still starting sends nothing.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function stopStartingTurns(sessionId: string): void {
  for (const turn of turnsStarting(sessionId)) turn.stopped = true;
}

/**
 * Whether a Stop caught a turn of the chat before its words went out.
 *
 * @param sessionId - The chat, by any id it answers to.
 */
export function stopCaughtAStart(sessionId: string): boolean {
  return turnsStarting(sessionId).some((turn) => turn.stopped);
}

/** The chat's launches whose words have not gone out. */
function turnsStarting(sessionId: string): StartingTurn[] {
  const key = primaryOf(sessionId);
  return [...starting.values()].filter((turn) => !turn.sent && primaryOf(turn.sessionKey) === key);
}

/**
 * Forget every launch.
 *
 * @internal Exported for testing only, through `resetMessageDispatcher`.
 */
export function forgetStartingTurns(): void {
  starting.clear();
}

/**
 * Tells whoever sent a message that it was given up. Called inside the write that ends it, so what
 * it saves commits with that ending; it throws to undo both.
 */
export type GivenUpTeller = (messageId: string) => void;

let givenUpTeller: GivenUpTeller | undefined;

/**
 * Wire (or clear) how the sender of a message that waited too long is told.
 *
 * @param teller - Saves what the sender is told; `undefined` clears it.
 */
export function setGivenUpTeller(teller: GivenUpTeller | undefined): void {
  givenUpTeller = teller;
}

/**
 * Save what a given-up message's sender is told, inside the write that ends it.
 *
 * @param messageId - The message
 */
export function tellGivenUp(messageId: string): void {
  givenUpTeller?.(messageId);
}
