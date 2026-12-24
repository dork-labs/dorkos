/**
 * A runtime's "what the chat is set to" mode for one turn, read from the turn's
 * rules object (spec `computer-side-starts-alone` §5.2) when the holder has one
 * for this chat at this bound, and from the runtime's old reader otherwise.
 *
 * The fallback covers a runtime driven without the registration seam (a test,
 * or a boot that handed in no builder), a re-keyed chat id, and a newer send in
 * the same chat whose bound differs from this turn's. Either path gives the same
 * answer, so no decision changes while readers move over.
 *
 * The holder lives in the turn port (`session/turn-port/turn-rules/holder.ts`);
 * startup hands its reader in through {@link setTurnRulesReader}, so runtimes
 * import nothing new from `session/`.
 *
 * @module services/runtimes/shared/policy/turn-chosen-mode
 */
import { isDeepStrictEqual } from 'node:util';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { DeclaredModes } from '@dorkos/shared/permission-semantics';
import { chosenModeWithinRules, type TurnRules } from '@dorkos/shared/turn-rules';

/** Reads the rules object of a chat's current run, if one is held. */
export type TurnRulesReader = (sessionId: string) => TurnRules | undefined;

let readRules: TurnRulesReader = () => undefined;

/**
 * Hand in the holder's reader. Called once at boot; `null` puts back the
 * reader that finds nothing (a test seam).
 *
 * @param reader - The turn port holder's `turnRulesOf`.
 */
export function setTurnRulesReader(reader: TurnRulesReader | null): void {
  readRules = reader ?? (() => undefined);
}

/** The old reader: the mode within the bounds a person or the agent's level set. */
type ChosenModeReader = (
  declared: DeclaredModes,
  mode: string | undefined,
  ceiling: TurnPermissionCeiling | undefined
) => string | undefined;

/** One turn, as the chosen-mode read needs it. */
export interface ChosenModeTurn {
  /** The chat the turn runs in, when the runtime knows it. */
  sessionId: string | undefined;
  /**
   * The run record the turn belongs to (`MessageOpts.runId`), when the runtime
   * knows it. A held object answers only for its own run: with no run id, or
   * another run's, the old reader answers.
   */
  runId?: string;
  /** The bound the turn was sent with. */
  ceiling: TurnPermissionCeiling | undefined;
  /** The reader to fall back on when no rules object matches this turn. */
  fallback: ChosenModeReader;
}

/**
 * Whether a held object may answer for this turn: it is for the turn's chat
 * and the same run record (both known), still good, and at the turn's own
 * bound. Checked here as well as in the holder, so a reader handed in without
 * those checks is never trusted.
 */
function matchesTurn(rules: TurnRules, turn: ChosenModeTurn, now: number): boolean {
  return (
    rules.sessionId === turn.sessionId &&
    turn.runId !== undefined &&
    rules.runId === turn.runId &&
    now < rules.notAfter &&
    isDeepStrictEqual(rules.level, turn.ceiling ?? null)
  );
}

/**
 * The active mode within the turn's own bounds, from its rules object when one
 * matches, else from the old reader. An object for another chat or run, one
 * with no run id or for a turn with none, or past its `notAfter`, is refused
 * and the old reader answers.
 *
 * @param declared - The runtime's own mode descriptors.
 * @param mode - The mode the turn runs in, before any bound.
 * @param turn - The chat, the run, the bound, and the fallback reader.
 * @param now - The time to check `notAfter` against, as epoch milliseconds.
 */
export function chosenModeOfTurn(
  declared: DeclaredModes,
  mode: string | undefined,
  turn: ChosenModeTurn,
  now: number = Date.now()
): string | undefined {
  const rules = turn.sessionId ? readRules(turn.sessionId) : undefined;
  if (rules && matchesTurn(rules, turn, now)) {
    return chosenModeWithinRules(declared, mode, rules);
  }
  return turn.fallback(declared, mode, turn.ceiling);
}
