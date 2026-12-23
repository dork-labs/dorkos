/**
 * The host's own words about a mini app, shared by every place a person or an
 * agent reads them: its name, cleaned and capped from the copy's own record,
 * and the line that says each build needs its own yes (spec
 * `one-wake-and-watchers` §10.5).
 *
 * @module services/extensions/connections/mini-app-words
 */
import { sanitizeIdentity } from '@dorkos/shared/untrusted-text';

/** The longest mini app name a response, a card or a refusal shows; the schemas allow 512. */
const MINI_APP_NAME_MAX = 80;

/**
 * A mini app's manifest name, cleaned and capped, for the words a person or
 * an agent reads. Its id stands in when the name is gone or cleans to
 * nothing. Pass the name from DorkOS's own record of the copy, never one the
 * extension sends on a call.
 *
 * @param name - The manifest name, from the copy's record.
 * @param extensionId - The mini app's id.
 */
export function miniAppDisplayName(name: string | undefined, extensionId: string): string {
  return sanitizeIdentity(name ?? '', MINI_APP_NAME_MAX) ?? extensionId;
}

/** What a card for an agent-built copy says: a yes covers this build only. */
export const PER_BUILD_LINE = 'Approve this version. A rebuilt version asks again.';
