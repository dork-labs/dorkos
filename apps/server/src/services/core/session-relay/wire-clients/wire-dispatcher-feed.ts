/**
 * The facts sink's dispatcher half on an agent computer whose home is
 * another computer (spec `space-computer-contract` §7.1, step W20, the plan's
 * ruling 4).
 *
 * On a Mac this half is the dispatcher's bookkeeping on the run record. Here
 * the home holds the run record and learns every moment from the run facts
 * the outbox sends, so this half keeps only what this computer needs to
 * answer its own questions, in memory:
 *
 * - **Only the home starts turns** (§7.1). A message this computer's own
 *   dispatcher would accept, or a queue row it would adopt, gets no run: this
 *   half throws, which the dispatcher logs. What then keeps its turn from
 *   running is the rules step, which refuses a send that names no run
 *   (`runtime-seam/attach-turn-rules.ts`).
 * - **Stop marks are local.** The turn taker (S2) records a stop the home
 *   asked for with {@link WireDispatcherFeed.askStop}; the turn reads it last
 *   before its runtime is called, as on a Mac.
 * - **Live runs come from the held set** ({@link HeldRuns}): the runs the home
 *   handed this computer this boot. A launch for a run it does not hold is
 *   `gone`. The held set hears how a chat's turn ended, a rename, and a run
 *   the dispatcher let go of before it started.
 *
 * Every other moment writes nothing.
 *
 * @module services/core/session-relay/wire-clients/wire-dispatcher-feed
 */
import type { DispatcherRunFeed, ObservedTurnEnd } from '../../../session/turn-port/facts.js';

/** The runs the home handed this computer this boot (the turn taker's held set, S2). */
export interface HeldRuns {
  /** Whether the home handed this computer the run this boot. */
  holds(runId: string): boolean;
  /** The chat a held run is in, by the id its queue rows would be kept under. */
  chatOf(runId: string): string | undefined;
  /** A chat's `turn_end` was read: how its turn ended, before the turn settles. */
  turnEnded?(chatKey: string, observed: ObservedTurnEnd): void;
  /** The dispatcher let go of a run that never started: nothing here will run it. */
  letGo?(runId: string): void;
  /** A run's `started` could not be saved, so its turn was refused: nothing here runs it. */
  startNotSaved?(runId: string): void;
  /** A chat's rows moved to a new id. */
  rekeyed?(from: string, to: string): void;
}

/** A held set that holds nothing: until the turn taker, no run is this computer's. */
const NO_HELD_RUNS: HeldRuns = { holds: () => false, chatOf: () => undefined };

/** The most runs whose stop is remembered, far past the turns one computer holds; the oldest goes first. */
const STOPS_REMEMBERED = 1_024;

/** Thrown for a moment only the home's dispatcher may have. */
class HomeStartsTurnsError extends Error {
  constructor() {
    super('Only this computer’s home starts turns here.');
    this.name = 'HomeStartsTurnsError';
  }
}

/** The dispatcher half, and the stop the turn taker records. */
export interface WireDispatcherFeed extends DispatcherRunFeed {
  /**
   * Record that the home asked a run held here to stop.
   *
   * @param runId - The run.
   */
  askStop(runId: string): void;
}

/**
 * The dispatcher half over the wire.
 *
 * @param held - The runs the home handed this computer this boot.
 */
export function wireDispatcherFeed(held: HeldRuns = NO_HELD_RUNS): WireDispatcherFeed {
  /** Each run's stops, counted; a run with none has no entry. */
  const stops = new Map<string, number>();
  /** Runs whose launch began, by chat. */
  const live = new Map<string, string>();
  /** Runs whose launch began and whose turn has not started yet. */
  const starting = new Set<string>();

  const forget = (runId: string) => {
    starting.delete(runId);
    stops.delete(runId);
    for (const [chat, run] of live) if (run === runId) live.delete(chat);
  };
  const forgetChat = (chatKey: string) => {
    const runId = live.get(chatKey);
    if (runId !== undefined) forget(runId);
  };
  const letGo = (runId: string) => {
    forget(runId);
    held.letGo?.(runId);
  };
  const refuse = (): never => {
    throw new HomeStartsTurnsError();
  };
  const nothing = (): void => undefined;

  return {
    accept: refuse,
    runOfQueueRow: refuse,
    // No queue row here belongs to a run: it must not stay.
    queueRowTaken: () => false,
    handBack: letGo,
    runStarting: (runId) => starting.has(runId),
    liveRunOf: (chatKey) => live.get(chatKey),
    askStop: (runId) => {
      if (!held.holds(runId)) return;
      stops.set(runId, (stops.get(runId) ?? 0) + 1);
      if (stops.size > STOPS_REMEMBERED) stops.delete(stops.keys().next().value!);
    },
    stopAsked: (runId) => (stops.get(runId) ?? 0) > 0,
    anyStopAsked: (runId, since = 0) => (stops.get(runId) ?? 0) > since,
    stopMark: (runId) => stops.get(runId) ?? 0,
    waiting: nothing,
    launchBegins: (runId) => {
      const chat = held.holds(runId) ? held.chatOf(runId) : undefined;
      if (chat === undefined) return { kind: 'gone' };
      const other = live.get(chat);
      if (other !== undefined && other !== runId) return { kind: 'busy' };
      live.set(chat, runId);
      starting.add(runId);
      return { kind: 'starting' };
    },
    backInLine: forget,
    cancel: (runId, why) => {
      if (why !== 'start_not_saved') return letGo(runId);
      forget(runId);
      held.startNotSaved?.(runId);
    },
    outcomeUnknownAfterDeadBoot: () => false,
    outcomeUnknown: letGo,
    moveQueued: nothing,
    supersedeRow: nothing,
    landedWithoutTurn: letGo,
    queueRowsLeaving: nothing,
    queueRowMoved: nothing,
    queueReordered: nothing,
    turnEnded: (chatKey, observed) => {
      held.turnEnded?.(chatKey, observed);
      forgetChat(chatKey);
    },
    turnActed: (runId) => {
      starting.delete(runId);
    },
    pauseCut: nothing,
    rekeyChat: (from, to) => {
      held.rekeyed?.(from, to);
      const runId = live.get(from);
      if (runId === undefined) return;
      live.delete(from);
      live.set(to, runId);
    },
    chatCarried: nothing,
    chatGone: forgetChat,
  };
}
