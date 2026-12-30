/**
 * The one feed from the space side's mark stores to every running turn's rules object (Security's
 * ruling A on C23b part 3): each store that can raise a turn's marks (`turn-levels.ts`,
 * `live-outsider-turns.ts`, `outside-words.ts`, `mark-record/switch-reads.ts`) calls
 * {@link marksRose} after it wrote, whoever its caller was. So a mark's writer never has to know
 * that a turn holds an object: `__tests__/mark-feed-census.test.ts` checks the stores, not a list
 * of callers.
 *
 * Every followed turn is read again from the stores on each rise, not only the chat a mark landed
 * on: a read the "Outside text" switch let through counts for every chat of its agent. What a turn
 * then holds only ever rises (`raisedRules`).
 *
 * A mark that lands once its turn is over goes into the object its background work still holds. With
 * none held, it is kept here and the chat's next turn starts marked ({@link lateMarksOf}). An
 * outsider mark is also told to whoever watches the chat, object or not: a turn whose object lapsed
 * while the computer slept may still be running.
 *
 * And one DorkOS tool call decided as a marked turn's, whatever its turn's own record says
 * ({@link runAsMarkedCall}, spec `space-computer-contract` §5.3). The home uses it for a call from an
 * agent computer that says nothing about its marks, and for every call from a computer someone other
 * than the owner linked, whatever it says about them: every gate that reads the calling
 * chat's marks inside the call reads the outsider mark ({@link callIsMarked}, through `marksOf`),
 * and where that mark came from is unknown. It lives with the call alone. Nothing is added to the
 * run, the chat's read record or the agent's other turns, no read is logged, and it ends when the
 * call does, even for work the call started that is still running.
 *
 * @module services/core/turn-power/running-turn-marks
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { logger } from '../../../lib/logger.js';
import type { TurnMarks } from './turn-marks.js';

/** How many chats are remembered, oldest dropped first (as `turn-levels.ts`). */
const MEMORY = 10_000;

/** One turn whose rules object follows the stores. */
interface FollowedTurn {
  /** Every id its chat goes by, the one it was sent under first. */
  readonly ids: Set<string>;
  /** Raises the held object to what the stores say now; `false` once nothing is held. */
  readonly refresh: RefreshHeld;
}

/**
 * Raises one turn's held object to what the stores say now, for every id given, and to what just
 * landed on its own chat, whether or not a store could keep it; `false` once nothing is held.
 */
export type RefreshHeld = (ids: readonly string[], landed: LateMarks | undefined) => boolean;

const followed = new Set<FollowedTurn>();

/** Every id of a chat that held a rules object here → its first id: a mark after it is let go is late. */
const heldBefore = new Map<string, string>();

/** What landed on a chat after its turn let go, for its next turn. */
export interface LateMarks {
  /** The marks a read or a teammate's words raised. */
  readonly marks: TurnMarks;
  /** Whether the "Outside text" switch let a read through. */
  readonly letThrough: boolean;
  /** Whether the chat was noted as holding words from outside the team. */
  readonly note?: boolean;
}

/** Chat (by first id) → what landed on it with no object held. */
const late = new Map<string, LateMarks>();

/**
 * Follow the stores for one turn whose rules object was just built and held. Whatever landed late on
 * its chat is in that object, so it is forgotten here.
 *
 * @param ids - Every id the turn's chat goes by.
 * @param primary - The chat's first id, one of them.
 * @param refresh - Raises the held object ({@link RefreshHeld}).
 */
export function followRunningTurn(
  ids: readonly string[],
  primary: string,
  refresh: RefreshHeld
): void {
  const known = late.get(primary);
  // Drop what is no longer held, so an idle server keeps no list of ended turns.
  marksRose();
  followed.add({ ids: new Set(ids), refresh });
  for (const id of ids) noteHeld(id, primary);
  const now = late.get(primary);
  late.delete(primary);
  // One dropped just now gave its chat a mark back, which the object built before that is without.
  if (now !== undefined && now !== known) raiseFollowed(primary, now);
}

/** Remember one id of a chat that held an object, newest last. */
function noteHeld(id: string, primary: string): void {
  heldBefore.delete(id);
  heldBefore.set(id, primary);
  if (heldBefore.size > MEMORY) heldBefore.delete(heldBefore.keys().next().value!);
}

/** A chat goes by a new id too: marks under either one raise its turn, or its next one. */
export function followTurnRename(from: string, to: string): void {
  for (const turn of followed) if (turn.ids.has(from)) turn.ids.add(to);
  const primary = heldBefore.get(from);
  if (primary !== undefined) noteHeld(to, primary);
}

/**
 * Raise every followed turn to what the stores say now. Called by a store after each write that can
 * mark a turn. Never throws: a turn that could not be read is told so by its own refresh.
 */
export function marksRose(): void {
  raiseFollowed();
}

/**
 * Raise every followed turn, with what landed on one chat handed to that chat's own turns. Outside
 * any {@link runAsMarkedCall}: a mark that is one call's alone never reaches a turn.
 */
function raiseFollowed(chatId?: string, landed?: LateMarks): void {
  outsideMarkedCall(() => raiseEach(chatId, landed));
}

function raiseEach(chatId: string | undefined, landed: LateMarks | undefined): void {
  for (const turn of [...followed]) {
    try {
      const own = chatId !== undefined && turn.ids.has(chatId) ? landed : undefined;
      if (!turn.refresh([...turn.ids], own)) followed.delete(turn);
    } catch (err) {
      logger.warn('[turn-power] a running turn could not take a mark', {
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/** Who hears that an outsider mark landed on a chat, by the id it landed under. */
export interface OutsiderMarkListener {
  /** Every one, whether or not the chat holds an object: what watches a turn that is running. */
  landed(chatId: string): void;
  /** One on a chat with no object held: what a message staged between two turns reads. */
  late(chatId: string): void;
}

let outsiderListener: OutsiderMarkListener | undefined;

/**
 * Hand in who hears of each outsider mark (the holder). Called once at boot.
 *
 * @param next - The listener; `undefined` for nobody.
 */
export function setOutsiderMarkListener(next: OutsiderMarkListener | undefined): void {
  outsiderListener = next;
}

/**
 * {@link marksRose} for a mark that names its chat: when that chat held an object in this process
 * and holds none now, the mark came too late for it, and the chat's next turn starts marked.
 *
 * @param chatId - The chat, by its first id or any other its last turn went by.
 * @param raised - What landed.
 * @param merge - Adds one set of marks to another.
 */
export function chatMarkRose(
  chatId: string,
  raised: { marks?: TurnMarks; letThrough?: boolean; note?: boolean },
  merge: (a: TurnMarks, b: TurnMarks) => TurnMarks = (a, b) => ({ ...a, ...b })
): void {
  const marks = raised.marks ?? {};
  const letThrough = raised.letThrough === true;
  raiseFollowed(chatId, { marks, letThrough });
  if (marks.outsider === true) outsiderListener?.landed(chatId);
  const primary = heldBefore.get(chatId);
  if (primary === undefined) return;
  for (const turn of followed) if (turn.ids.has(chatId)) return;
  keepLate(primary, { marks, letThrough, note: raised.note === true }, merge);
  if (marks.outsider === true) outsiderListener?.late(primary);
}

/** Add what landed on a chat to what its next turn starts with. */
function keepLate(
  primary: string,
  landed: LateMarks,
  merge: (a: TurnMarks, b: TurnMarks) => TurnMarks
): void {
  const had = late.get(primary) ?? { marks: {}, letThrough: false };
  late.delete(primary);
  late.set(primary, {
    marks: merge(had.marks, landed.marks),
    letThrough: had.letThrough || landed.letThrough,
    note: had.note === true || landed.note === true,
  });
  if (late.size > MEMORY) late.delete(late.keys().next().value!);
}

/**
 * Give a chat back what landed on a turn of it that is over before it started: to every turn it
 * holds now, and always to its next one too, since what it holds may be only the work an earlier
 * turn left running. No new mark: a store took each of these when it landed.
 *
 * @param chatId - The chat.
 * @param landed - What the turn had taken.
 * @param merge - Adds one set of marks to another.
 */
export function giveBackMarks(
  chatId: string,
  landed: LateMarks,
  merge: (a: TurnMarks, b: TurnMarks) => TurnMarks
): void {
  raiseFollowed(chatId, landed);
  keepLate(heldBefore.get(chatId) ?? chatId, landed, merge);
  if (landed.marks.outsider === true) outsiderListener?.late(heldBefore.get(chatId) ?? chatId);
}

/**
 * What landed on a chat after its last turn let go, for its next turn to start with; `undefined`
 * when nothing did. Kept until that turn holds its own object, so a send that is refused loses
 * nothing.
 *
 * @param chatId - The chat, by its first id or any other its last turn went by.
 */
export function lateMarksOf(chatId: string): LateMarks | undefined {
  return late.get(heldBefore.get(chatId) ?? chatId);
}

/**
 * How many turns are followed now.
 *
 * @internal Exported for testing.
 */
export function followedTurnCount(): number {
  return followed.size;
}

/**
 * Forget every followed turn and late mark.
 *
 * @internal Exported for testing.
 */
export function resetRunningTurnMarks(): void {
  followed.clear();
  heldBefore.clear();
  late.clear();
}

/** The marked call running now, and whether it still is. */
interface MarkedCall {
  /** The calling chat, by its first id. */
  readonly chat: string;
  /** The calling agent's home. */
  readonly agentPath: string;
  /** The id a chat's state is filed under, for any of its ids. */
  readonly primaryOf: (id: string) => string;
  live: boolean;
}

const scope = new AsyncLocalStorage<MarkedCall>();

/**
 * Run one call with its chat read as marked, until the call ends.
 *
 * @param caller - The calling chat and its agent's home, as the home knows them, and how to read
 *   any id's primary.
 * @param call - The call.
 */
export async function runAsMarkedCall<T>(
  caller: { sessionId: string; agentPath: string; primaryOf: (id: string) => string },
  call: () => Promise<T>
): Promise<T> {
  const marked: MarkedCall = {
    chat: caller.primaryOf(caller.sessionId),
    agentPath: caller.agentPath,
    primaryOf: caller.primaryOf,
    live: true,
  };
  try {
    return await scope.run(marked, call);
  } finally {
    marked.live = false;
  }
}

/**
 * Run something as if no {@link runAsMarkedCall} were going on: what it reads outlasts the call, so
 * a mark that is the call's alone is not in it.
 *
 * @param read - What to run.
 */
export function outsideMarkedCall<T>(read: () => T): T {
  return scope.exit(read);
}

/**
 * Whether this code runs inside a call {@link runAsMarkedCall} is running for the named chat, or,
 * for a reader that names no chat, for the named agent. Any other chat is read as itself.
 *
 * @param sessionId - The chat being read, by any id it answers to.
 * @param agentPath - The agent being read, for a reader that names no chat.
 */
export function callIsMarked(
  sessionId: string | null | undefined,
  agentPath?: string | undefined
): boolean {
  const marked = scope.getStore();
  if (!marked?.live) return false;
  return sessionId ? marked.primaryOf(sessionId) === marked.chat : agentPath === marked.agentPath;
}
