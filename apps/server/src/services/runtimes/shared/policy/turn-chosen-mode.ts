/**
 * A runtime's "what the chat is set to" mode for one turn, read from the turn's
 * rules object (spec `computer-side-starts-alone` §5.2).
 *
 * There is no fallback (Security's condition Q1): every turn is refused at the
 * registration seam unless its rules object is held, so a reader that finds
 * no object for this turn refuses the call it was asked about. It never asks
 * and never allows by default.
 *
 * The holder lives in the turn port (`session/turn-port/turn-rules/holder.ts`);
 * startup hands its reader in through {@link setTurnRulesReader}, so runtimes
 * import nothing new from `session/`.
 *
 * @module services/runtimes/shared/policy/turn-chosen-mode
 */
import { isDeepStrictEqual } from 'node:util';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { ceilingBounds, type DeclaredModes } from '@dorkos/shared/permission-semantics';
import {
  chosenModeWithinCarriedBound,
  chosenModeWithinRules,
  type TurnRules,
} from '@dorkos/shared/turn-rules';

/** Reads the rules object one run in a chat holds, if any. */
export type TurnRulesReader = (sessionId: string, runId: string) => TurnRules | undefined;

let readRules: TurnRulesReader = () => undefined;

/**
 * Hand in the holder's reader. Called once at boot; `null` puts back the
 * reader that finds nothing, after which every read refuses.
 *
 * @param reader - The turn port holder's `turnRulesOf`.
 */
export function setTurnRulesReader(reader: TurnRulesReader | null): void {
  readRules = reader ?? (() => undefined);
}

/**
 * The rules object a turn holds right now, for a check that reads its marks: found under any id the
 * chat goes by. Read at each call, never kept.
 *
 * @param ids - The ids the chat may be known by.
 * @param runId - The turn's run record.
 */
export function heldRulesOf(
  ids: readonly (string | undefined)[],
  runId: string | undefined
): TurnRules | undefined {
  if (runId === undefined) return undefined;
  for (const id of ids) {
    const rules = id ? readRules(id, runId) : undefined;
    if (rules) return rules;
  }
  return undefined;
}

/** One turn, as the chosen-mode read needs it. */
export interface ChosenModeTurn {
  /** The chat the turn runs in, when the runtime knows it. */
  sessionId: string | undefined;
  /** The run record the turn belongs to (`MessageOpts.runId`), when the runtime knows it. */
  runId?: string;
  /** The bound the turn was sent with. */
  ceiling: TurnPermissionCeiling | undefined;
}

/**
 * The answer a matching rules object gives, or `undefined` when none matches,
 * which means refuse.
 */
export type ChosenModeRead = { readonly chosenMode: string | undefined } | undefined;

/**
 * Whether a held object may answer for this turn: it is for the turn's chat
 * and the same run record (both known), still good, and at a level the turn's
 * own bound holds it to. Checked here as well as in the holder, so a reader handed in without
 * those checks is never trusted.
 */
function matchesTurn(rules: TurnRules, turn: ChosenModeTurn, now: number): boolean {
  return (
    rules.sessionId === turn.sessionId &&
    turn.runId !== undefined &&
    rules.runId === turn.runId &&
    now < rules.notAfter &&
    heldToLevel(rules.level, turn.ceiling)
  );
}

/**
 * Whether a turn runs under every bound its rules object names. On a Mac the
 * two are the same. A computer apart from its home sends a turn at the object's
 * level and its own ceiling together, so the turn may carry more bounds, never
 * fewer.
 */
function heldToLevel(level: TurnRules['level'], ceiling: TurnPermissionCeiling | undefined) {
  if (level === null) return true;
  if (ceiling === undefined) return false;
  const sentUnder = ceilingBounds(ceiling);
  return ceilingBounds(level).every((bound) =>
    sentUnder.some((sent) => isDeepStrictEqual(sent, bound))
  );
}

/**
 * The active mode within the turn's own bounds, from its rules object. An
 * object for another chat or run, one at another bound, or past its
 * `notAfter`, matches nothing, and neither does a turn with no chat or run:
 * the answer is then `undefined`, and the caller refuses.
 *
 * @param declared - The runtime's own mode descriptors.
 * @param mode - The mode the turn runs in, before any bound.
 * @param turn - The chat, the run and the bound.
 * @param now - The time to check `notAfter` against, as epoch milliseconds.
 */
export function chosenModeOfTurn(
  declared: DeclaredModes,
  mode: string | undefined,
  turn: ChosenModeTurn,
  now: number = Date.now()
): ChosenModeRead {
  if (!turn.sessionId || turn.runId === undefined) return undefined;
  const rules = readRules(turn.sessionId, turn.runId);
  if (!rules || !matchesTurn(rules, turn, now)) return undefined;
  const chosenMode = chosenModeWithinRules(declared, mode, rules);
  if (isDeepStrictEqual(rules.level, turn.ceiling ?? null)) return { chosenMode };
  // A bound the object does not name still holds what the chat is set to.
  return { chosenMode: chosenModeWithinCarriedBound(declared, chosenMode, turn.ceiling) };
}
