/**
 * What a key with `own` reach hears at a door that is the person's only: where
 * its owner widens it, or, where no key may call at any reach, to use the app.
 *
 * @module lib/program-reach/no-key-doors
 */
import { KEY_REACH_REFUSAL } from '@dorkos/shared/capabilities';

/** What a key reads for what no key may do, whatever its reach or level. */
export const NO_KEY_REFUSAL = 'A key can’t do this, whatever its level. Do it in the DorkOS app.';

/** The doors no key may use, by path (as `chat-doors.ts` writes it) and by id. */
const NO_KEY_DOORS: ReadonlySet<string> = new Set(['POST /api/feedback', 'feedback.create']);

/**
 * The sentence a person-only door gives a key with `own` reach.
 *
 * @param door - `METHOD /path` or a capability id.
 */
export function ownReachRefusal(door: string): string {
  return NO_KEY_DOORS.has(door) ? NO_KEY_REFUSAL : KEY_REACH_REFUSAL;
}
