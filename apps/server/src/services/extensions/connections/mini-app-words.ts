/**
 * The host's own words about a mini app, shared by every place a person or an
 * agent reads them: its name, cleaned and capped from the copy's own record,
 * and the line that says each build needs its own yes (spec
 * `one-wake-and-watchers` §10.5).
 *
 * @module services/extensions/connections/mini-app-words
 */
// The name's cleaner lives in shared, so the connection notifications use the same one.
export { miniAppDisplayName } from '@dorkos/shared/untrusted-text';

/** What a card for an agent-built copy says: a yes covers this build only. */
export const PER_BUILD_LINE = 'Approve this version. A rebuilt version asks again.';
