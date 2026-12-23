/**
 * The "Outside text" permission (spec `fewer-asks` §7.1): what happens when an agent reads text
 * DorkOS can't vouch for. One value for everyone in `config.json` (`permissions.outsideText`), and
 * one per agent in its manifest (`permissions.outsideText`) under the person-set floor.
 *
 * - `ask` (the default): the read marks the turn, as it always has.
 * - `record-only`: the read is recorded and joins what the chat's messages carry, but marks
 *   nothing in this turn.
 * - `off`: the read is recorded and marks nothing; what the chat carries is judged as cleared
 *   while the agent's switch is Off.
 *
 * A turn a stranger starts never follows this switch: it has its own row, "Turns a stranger
 * starts", which takes only `ask` until the owner decides otherwise (§11, Q1).
 *
 * Plain Zod, no OpenAPI names: `config-permissions.ts` builds the config section from this, and
 * nothing `config-schema.ts` reaches may register a schema.
 *
 * @module shared/permissions/outside-text
 */
import { z } from 'zod';

/** The three stops, strictest first. */
export const OUTSIDE_TEXT_STOPS = ['ask', 'record-only', 'off'] as const;

/** One of {@link OUTSIDE_TEXT_STOPS}. */
export type OutsideTextStop = (typeof OUTSIDE_TEXT_STOPS)[number];

/** A stored Outside text stop. */
export const OutsideTextStopValueSchema = z.enum(OUTSIDE_TEXT_STOPS);

/**
 * The stops "Turns a stranger starts" takes. Only `ask` today: nothing may loosen what a
 * stranger's turn holds until the owner's call on Q1 lands.
 */
export const STRANGER_TURN_STOPS = ['ask'] as const;

/** One of {@link STRANGER_TURN_STOPS}. */
export type StrangerTurnStop = (typeof STRANGER_TURN_STOPS)[number];

/** A stored "Turns a stranger starts" stop. */
export const StrangerTurnStopValueSchema = z.enum(STRANGER_TURN_STOPS);

/**
 * What people see the "Turns a stranger starts" row called: its row, and any history or Activity
 * line about it, read this one string.
 */
export const STRANGER_TURNS_WORD = 'Messages from outside your team';

/** How strict a stop is: a higher rank holds more. */
export const OUTSIDE_TEXT_RANK: Readonly<Record<OutsideTextStop, number>> = {
  off: 0,
  'record-only': 1,
  ask: 2,
};

/**
 * The stricter of two stops.
 *
 * @param a - One stop.
 * @param b - The other.
 */
export function stricterOutsideText(a: OutsideTextStop, b: OutsideTextStop): OutsideTextStop {
  return OUTSIDE_TEXT_RANK[a] >= OUTSIDE_TEXT_RANK[b] ? a : b;
}

/** What one agent's Outside text stop is worked out from. */
export interface OutsideTextInputs {
  /** The stop everyone has. */
  global: OutsideTextStop;
  /** The agent's own stop, as the stricter-of reader gives it; `undefined` to inherit. */
  own: OutsideTextStop | undefined;
  /**
   * Whether the owner made the agent (spec `fewer-asks` §7.3, the server's record, never a
   * manifest). An agent they didn't make never takes a looser stop from everyone's.
   */
  ownerMade: boolean;
}

/**
 * The stop an agent inherits when it has none of its own: everyone's, or Ask for an agent the
 * owner didn't make (spec `fewer-asks` §7.3).
 *
 * @param global - The stop everyone has.
 * @param ownerMade - Whether the owner made the agent.
 */
export function inheritedOutsideText(global: OutsideTextStop, ownerMade: boolean): OutsideTextStop {
  return ownerMade ? global : 'ask';
}

/**
 * The stop one agent's reads follow: its own when a person set one, otherwise what it inherits.
 *
 * @param inputs - See {@link OutsideTextInputs}.
 */
export function resolveOutsideText(inputs: OutsideTextInputs): OutsideTextStop {
  return inputs.own ?? inheritedOutsideText(inputs.global, inputs.ownerMade);
}

/** How each stop reads in the permission history and the CLI. */
const OUTSIDE_TEXT_WORD: Readonly<Record<OutsideTextStop, string>> = {
  ask: 'Ask first',
  'record-only': 'Flag only',
  off: 'Don’t ask',
};

/**
 * A stop as the permission history says it.
 *
 * @param value - A stop, or `null` for none set.
 * @param inherit - What `null` reads as.
 */
export function outsideTextWord(value: string | null, inherit = 'the default'): string {
  if (value === null) return inherit;
  return OUTSIDE_TEXT_WORD[value as OutsideTextStop] ?? value;
}
