/**
 * G10's parity rows, written down (spec `member-checks` V14, V18, V19, V27): what each of the
 * local browser's thirteen owner checks answers today through its real route, for every cell of
 * the caller matrix and G10's extra cells. Written by reading the routes and the functions they
 * call, never by calling them. G10's move deletes no row and edits no value here. A refusal
 * carries its status, code and words; `allow` means the request got past the check, which each
 * site's request in `g10-sites.ts` tells apart from every refusal by its status.
 *
 * @module services/core/member-checks/__tests__/parity/g10-answers
 */
import type { G10CellId } from './caller-matrix.js';

/** A refusal: today's status, code and words. */
export interface G10Refusal {
  readonly status: number;
  readonly code: string;
  readonly words: string;
}
/** What one site answers one cell. */
export type G10Answer = 'allow' | G10Refusal;

const no = (status: number, code: string, words: string): G10Refusal => ({ status, code, words });
const A = 'allow';
const WATCH = no(403, 'operator_only', 'Watch from DorkOS on this computer.');
const SIGN = no(403, 'person_only', 'Turn on the computer password to watch the agent’s browser.');
const USE = no(403, 'operator_only', 'Use DorkOS on this computer to control its browser.');
const OWN = no(403, 'owner_only', 'Only this DorkOS owner can choose its browser.');
const PER = no(403, 'person_only', 'Only you can do this, from DorkOS.');
const SHR = no(403, 'person_only', 'Only you can share a browser.');
const UNS = no(403, 'person_only', 'Only you can change browser sharing.');
const CMT = no(
  403,
  'owner_only',
  'Only this DorkOS owner, on this computer, can change who uses a profile.'
);
const VIEW = no(403, 'forbidden', 'Open the browser view again.');
const FIND = no(403, 'person_only', 'Only you can find your browsers, from DorkOS.');
// The chain's person-session step answers a write the app's person could make with a session.
const STEP = no(401, 'person_session_required', 'Confirm it’s you, then try again.');

/** G10's sites, in the order of the table's columns; a name stands for its line on main. */
export const G10_SITE_NAMES = [
  'viewers.gate', // routes/browser-viewers.ts:66, the router's use('*'), after the place at :62
  'viewers.principal', // routes/browser-viewers.ts:96
  'viewers.still_person', // routes/browser-viewers.ts:106
  'profile_removal.person', // routes/local-browser-profile-removal.ts:20
  'profiles.share', // local-browser.share_profile, lib/http/local-browser-bar.ts
  'profiles.unshare', // local-browser.stop_profile_share, lib/http/local-browser-bar.ts
  'profiles.share_commit', // local-browser.share_profile's http.refusedConfirm, one answer for all three
  'local_browser.owner_read', // local-browser.get_modes, lib/http/local-browser-bar.ts on a read
  'local_browser.owner_write', // routes/local-browser.ts:153 on a write
  'local_browser.person_only', // routes/local-browser.ts:135
  'local_browser.viewer', // routes/local-browser.ts:181
  'local_browser.viewer_fresh', // routes/local-browser.ts:200
  'your_browser.scan', // routes/your-browser.ts:25
] as const;

/** One of G10's sites. */
export type G10SiteName = (typeof G10_SITE_NAMES)[number];

type Row = readonly G10Answer[];

const ALL: Row = [A, A, A, A, A, A, A, A, A, A, A, A, A];
const NETWORK: Row = [WATCH, WATCH, WATCH, USE, USE, USE, CMT, USE, USE, USE, USE, USE, FIND];
// An encrypted connection passes the scan's own place half; the browser routers stay at the desk.
const TLS: Row = [WATCH, WATCH, WATCH, USE, USE, USE, CMT, USE, USE, USE, USE, USE, A];
// A second account there: the scan's place half passes, and its identity test refuses.
const TLS_OTHER: Row = [WATCH, WATCH, WATCH, USE, USE, USE, CMT, USE, USE, USE, USE, USE, FIND];
const NOT_A_PERSON: Row = [SIGN, SIGN, SIGN, OWN, OWN, OWN, CMT, OWN, OWN, OWN, OWN, OWN, FIND];
// No owner yet: the open gate at this computer stands for the person (finding its browsers too,
// ADR 261215-195850), but no viewer has a session.
const NO_OWNER: Row = [SIGN, SIGN, SIGN, A, A, A, A, A, A, A, VIEW, VIEW, A];
// A read asks for no session at this computer; a write asks the app to step up.
const NO_SESSION: Row = [SIGN, SIGN, SIGN, STEP, STEP, STEP, CMT, A, STEP, STEP, VIEW, VIEW, STEP];
// With login off, the owner check asks a read for no session, and the person checks refuse.
const READ_ONLY: Row = [SIGN, SIGN, SIGN, OWN, OWN, OWN, CMT, A, OWN, OWN, VIEW, VIEW, FIND];
// If reached: only the person check refuses a program before an owner exists.
const PROGRAM: Row = [SIGN, SIGN, SIGN, PER, SHR, UNS, CMT, A, A, PER, VIEW, VIEW, FIND];

/** Today's answers: one row per cell, one column per site of {@link G10_SITE_NAMES}. */
export const G10_ANSWERS: Readonly<Record<G10CellId, Row>> = {
  'owner-session-here-login-off': ALL,
  'owner-session-here-login-on': ALL,
  'owner-session-network': NETWORK,
  'owner-session-another-device': TLS,
  'nothing-no-owner': NO_OWNER,
  'nothing-login-off': NO_SESSION,
  'nothing-login-on': NOT_A_PERSON,
  'agent-clean': NOT_A_PERSON,
  'agent-marked': NOT_A_PERSON,
  'agent-unresolved': NOT_A_PERSON,
  'agent-revoked': NOT_A_PERSON,
  'program-login-off': NOT_A_PERSON,
  'program-login-on': NOT_A_PERSON,
  // If reached: a credential header with no account, which the owner check lets read.
  'peer-login-off': READ_ONLY,
  'peer-login-on': NOT_A_PERSON,
  'other-account-login-on': NOT_A_PERSON,
  'other-account-network-login-off': NETWORK,
  'owner-session-network-login-on': NETWORK,
  'owner-session-another-device-login-on': TLS,
  'program-no-owner-login-off': PROGRAM,
  'program-no-owner-login-on': NOT_A_PERSON,
  // A second account: only the identity test tells it from the owner at the viewer's state.
  'other-account-here-login-off': READ_ONLY,
  'other-account-another-device-login-off': TLS_OTHER,
  'other-account-another-device-login-on': TLS_OTHER,
};

/** The literal for one site and cell. */
export const g10AnswerOf = (site: G10SiteName, cell: G10CellId): G10Answer =>
  G10_ANSWERS[cell][G10_SITE_NAMES.indexOf(site)];

/**
 * On an agent computer every router here is mounted (the local browser is wired on every role).
 * The front door admits no person and a live agent only to a read: these three. Every other
 * request, and every one from a caller that is not a live agent, stops at the front door.
 */
export const AGENT_COMPUTER_SERVED_READS: readonly G10SiteName[] = [
  'local_browser.owner_read',
  'local_browser.viewer',
  'local_browser.viewer_fresh',
];

/** What the front door answers a live agent's write on an agent computer. */
export const AGENT_COMPUTER_HUB_OWNED = {
  refuse: 'AGENT_COMPUTER_HUB_OWNED',
  words: 'This is an agent computer. Only its hub makes this change.',
} as const;

/**
 * What each site answers on an agent computer for every cell, the served live agent's reads and
 * every other cell if reached: nothing there is at this computer, so the place half refuses all
 * of them before any owner test, and no hold for the share's commit can be made.
 */
export const AGENT_COMPUTER_ANSWERS: Readonly<Record<G10SiteName, G10Refusal>> = {
  'viewers.gate': WATCH,
  'viewers.principal': WATCH,
  'viewers.still_person': WATCH,
  'profile_removal.person': USE,
  'profiles.share': USE,
  'profiles.unshare': USE,
  'profiles.share_commit': USE,
  'local_browser.owner_read': USE,
  'local_browser.owner_write': USE,
  'local_browser.person_only': USE,
  'local_browser.viewer': USE,
  'local_browser.viewer_fresh': USE,
  'your_browser.scan': FIND,
};
