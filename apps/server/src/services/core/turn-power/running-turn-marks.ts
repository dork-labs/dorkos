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
 * none held, it is kept here and the chat's next turn starts marked ({@link lateMarksOf}).
 *
 * @module services/core/turn-power/running-turn-marks
 */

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

/** Chats (by first id) that held a rules object in this process: a mark after it is let go is late. */
const heldBefore = new Set<string>();

/** What landed on a chat after its turn let go, for its next turn. */
export interface LateMarks {
  /** The marks a read or a teammate's words raised. */
  readonly marks: TurnMarks;
  /** Whether the "Outside text" switch let a read through. */
  readonly letThrough: boolean;
}

/** Chat (by first id) → what landed on it with no object held. */
const late = new Map<string, LateMarks>();

/**
 * Follow the stores for one turn whose rules object was just built and held. Whatever landed late on
 * its chat is in that object, so it is forgotten here.
 *
 * @param sessionId - The id the turn was sent under.
 * @param primary - The chat's first id.
 * @param refresh - Raises the held object ({@link RefreshHeld}).
 */
export function followRunningTurn(sessionId: string, primary: string, refresh: RefreshHeld): void {
  // Drop what is no longer held, so an idle server keeps no list of ended turns.
  marksRose();
  followed.add({ ids: new Set([sessionId, primary]), refresh });
  heldBefore.delete(primary);
  heldBefore.add(primary);
  if (heldBefore.size > MEMORY) heldBefore.delete(heldBefore.values().next().value!);
  late.delete(primary);
}

/** A followed turn's chat goes by a new id too: marks under either one raise it. */
export function followTurnRename(from: string, to: string): void {
  for (const turn of followed) if (turn.ids.has(from)) turn.ids.add(to);
}

/**
 * Raise every followed turn to what the stores say now. Called by a store after each write that can
 * mark a turn. Never throws: a turn that could not be read is told so by its own refresh.
 */
export function marksRose(): void {
  raiseFollowed();
}

/** Raise every followed turn, with what landed on one chat handed to that chat's own turns. */
function raiseFollowed(primary?: string, landed?: LateMarks): void {
  for (const turn of [...followed]) {
    try {
      const own = primary !== undefined && turn.ids.has(primary) ? landed : undefined;
      if (!turn.refresh([...turn.ids], own)) followed.delete(turn);
    } catch (err) {
      logger.warn('[turn-power] a running turn could not take a mark', {
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

let lateListener: ((primary: string) => void) | undefined;

/**
 * Hand in who hears that a chat with no object held was marked (the holder, for a message staged
 * between two turns). Called once at boot.
 *
 * @param next - Told the chat's first id; `undefined` for nobody.
 */
export function setLateMarkListener(next: ((primary: string) => void) | undefined): void {
  lateListener = next;
}

/**
 * {@link marksRose} for a mark that names its chat: when that chat held an object in this process
 * and holds none now, the mark came too late for it, and the chat's next turn starts marked.
 *
 * @param primary - The chat's first id.
 * @param raised - What landed.
 * @param merge - Adds one set of marks to another.
 */
export function chatMarkRose(
  primary: string,
  raised: { marks?: TurnMarks; letThrough?: boolean },
  merge: (a: TurnMarks, b: TurnMarks) => TurnMarks = (a, b) => ({ ...a, ...b })
): void {
  const marks = raised.marks ?? {};
  const letThrough = raised.letThrough === true;
  raiseFollowed(primary, { marks, letThrough });
  if (!heldBefore.has(primary)) return;
  for (const turn of followed) if (turn.ids.has(primary)) return;
  const had = late.get(primary) ?? { marks: {}, letThrough: false };
  late.delete(primary);
  late.set(primary, {
    marks: merge(had.marks, marks),
    letThrough: had.letThrough || letThrough,
  });
  if (late.size > MEMORY) late.delete(late.keys().next().value!);
  if (marks.outsider === true) lateListener?.(primary);
}

/**
 * What landed on a chat after its last turn let go, for its next turn to start with; `undefined`
 * when nothing did. Kept until that turn holds its own object, so a send that is refused loses
 * nothing.
 *
 * @param primary - The chat's first id.
 */
export function lateMarksOf(primary: string): LateMarks | undefined {
  return late.get(primary);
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
