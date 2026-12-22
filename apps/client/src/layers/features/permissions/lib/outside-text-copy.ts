/**
 * The words the Outside text rows use (spec `fewer-asks` §7.1), from @designer, in one place.
 *
 * @module features/permissions/lib/outside-text-copy
 */
import type { OutsideTextStop } from '@dorkos/shared/permissions';

/** The row's name. */
export const OUTSIDE_TEXT_LABEL = 'Outside text';

/** The row's one line. */
export const OUTSIDE_TEXT_DESCRIPTION =
  'Text from web pages, connected apps and other tools DorkOS can’t vouch for.';

/** Each stop's label, in the control's order. */
export const OUTSIDE_TEXT_STOP_LABEL: Readonly<Record<OutsideTextStop, string>> = {
  ask: 'Ask first',
  'record-only': 'Flag only',
  off: 'Don’t ask',
};

/** What each stop does, shown under the control. */
export const OUTSIDE_TEXT_STOP_NOTE: Readonly<Record<OutsideTextStop, string>> = {
  ask: 'Some actions after reading it ask you first or are refused.',
  'record-only': 'Asks less. Messages it sends to other agents still say it read outside text.',
  off: 'Asks less. Setup, spending and outside sends still ask.',
};

/** The fixed row under it. */
export const STRANGER_TURNS_LABEL = 'Messages from outside your team';

/** Why the fixed row can't change. */
export const STRANGER_TURNS_NOTE =
  'Always asks first, so someone outside your team can’t steer your agents.';

/** What an agent the owner didn't make inherits, when everyone's stop is looser. */
export const NOT_OWNER_MADE_INHERITED =
  'Ask first: you didn’t make this agent, so everyone’s setting doesn’t apply.';
