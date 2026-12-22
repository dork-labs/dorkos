/**
 * The words the Outside text rows use (spec `fewer-asks` §7.1), from @designer, in one place.
 *
 * @module features/permissions/lib/outside-text-copy
 */
import {
  outsideTextWord,
  STRANGER_TURNS_WORD,
  type OutsideTextStop,
} from '@dorkos/shared/permissions';

/** The row's name. */
export const OUTSIDE_TEXT_LABEL = 'Outside text';

/** The row's one line. */
export const OUTSIDE_TEXT_DESCRIPTION =
  'Text from web pages, connected apps and other tools DorkOS can’t vouch for.';

/**
 * Each stop's label, in the control's order: the same words history, Activity, the CLI and the
 * audit summaries use (`outsideTextWord`), so they can't drift.
 */
export const OUTSIDE_TEXT_STOP_LABEL: Readonly<Record<OutsideTextStop, string>> = {
  ask: outsideTextWord('ask'),
  'record-only': outsideTextWord('record-only'),
  off: outsideTextWord('off'),
};

/** What each stop does, shown under the control. */
export const OUTSIDE_TEXT_STOP_NOTE: Readonly<Record<OutsideTextStop, string>> = {
  ask: 'Some actions after reading it ask you first or are refused.',
  'record-only':
    'Setup, other agents’ settings, spending and outside sends still ask. Messages to agents are flagged.',
  off: 'Setup, other agents’ settings, spending and outside sends still ask. Messages aren’t flagged.',
};

/** The fixed row under it. */
export const STRANGER_TURNS_LABEL = STRANGER_TURNS_WORD;

/** Why the fixed row can't change. */
export const STRANGER_TURNS_NOTE =
  'Always asks first, so someone outside your team can’t steer your agents.';

/** Why an agent the owner didn't make ignores everyone's stop, in its "why?" popover. */
export const NOT_OWNER_MADE_WHY = 'Set it here, or turn on Made by you above.';

/** What an agent the owner didn't make inherits, when everyone's stop is looser. */
export const NOT_OWNER_MADE_INHERITED =
  'Ask first: you didn’t make this agent, so everyone’s setting doesn’t apply.';
