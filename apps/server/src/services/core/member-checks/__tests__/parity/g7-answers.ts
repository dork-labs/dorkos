/**
 * G7's parity rows, written down (spec `member-checks` V27): what each of G7's sites
 * answers today for every cell of the caller matrix, recorded against main before the
 * step moves a site. Hand-written, never computed: a step that changes one decision turns
 * its own table red, and the step that moves a site deletes the old check without editing
 * a value here.
 *
 * Where a site refuses, the row carries today's code and words. A cell the `/api` session
 * gate answers first (`reachesApi: false` in the matrix) still has a row: it records what
 * the site's own check answers if reached.
 *
 * @module services/core/member-checks/__tests__/parity/g7-answers
 */
import type { ParityCellId } from './caller-matrix.js';

/** A refusal: today's code and words. */
export interface Refusal {
  readonly refuse: string;
  readonly words: string;
}

/** A check that allows or refuses. */
export type Gate = 'allow' | Refusal;

/** What the search covers of the sessions: all, none, or only what the agent may read. */
export type SessionScope = 'every-session' | 'no-session' | 'agent-sessions' | Refusal;

/** Which wording a room refusal gets: the owner's fuller one, or the plain one. */
export type Wording = 'fuller' | 'plain';

/** Whether a promise shows the chat it was made in. */
export type PromiseSource = 'with-source' | 'no-source';

/** The three receipts every cell is asked about, by whose they are. */
export type ReceiptKind = 'owner' | 'other' | 'ownerless';

/** The receipts a caller can read, or the route's refusal before any is read. */
export type ReceiptsSeen = { readonly sees: readonly ReceiptKind[] } | Refusal;

const OWNER_ONLY: Refusal = { refuse: 'OWNER_ONLY', words: 'Only the owner can do this.' };
const OPERATOR_ONLY: Refusal = {
  refuse: 'OPERATOR_ONLY',
  words: 'Only the person who owns DorkOS has Direct chats.',
};
const UNVERIFIED: Refusal = {
  refuse: 'AGENT_IDENTITY_UNVERIFIED',
  words:
    'That agent identity could not be verified. Its token may have been revoked, or it may have expired.',
};
const NO_SESSION_WRITE: Refusal = {
  refuse: 'PERSON_SESSION_REQUIRED',
  words: 'Confirm it’s you with your password to do this.',
};
const KEY_WRITE: Refusal = {
  refuse: 'PERSON_SESSION_REQUIRED',
  words: 'Post as yourself from the DorkOS app.',
};
const AUTH_REQUIRED: Refusal = { refuse: 'AUTH_REQUIRED', words: 'Unauthorized' };
const ALL: ReceiptsSeen = { sees: ['owner', 'other', 'ownerless'] };
const OWNERS: ReceiptsSeen = { sees: ['owner', 'ownerless'] };

/** One site's answer for every cell. */
type Rows<A> = Readonly<Record<ParityCellId, A>>;

/** `work-queue-person-capabilities.ts:79` and its wiring, `work-queue-wiring.ts:268`. */
export const WORK_QUEUE_OWNER_ACTION: Rows<Gate> = {
  'owner-session-here-login-off': 'allow',
  'owner-session-here-login-on': 'allow',
  'owner-session-wifi': 'allow',
  'owner-session-another-device': 'allow',
  'nothing-no-owner': 'allow',
  'nothing-login-off': 'allow',
  'nothing-login-on': 'allow',
  'agent-clean': 'allow',
  'agent-marked': 'allow',
  'agent-unresolved': 'allow',
  'agent-revoked': 'allow',
  'program-login-off': 'allow',
  'program-login-on': 'allow',
  'peer-login-off': 'allow',
  'peer-login-on': 'allow',
  'other-account-login-on': OWNER_ONLY,
};

/** `routes/direct-chats.ts:42`, `POST /api/direct-chats`. */
export const DIRECT_CHATS_OPEN: Rows<Gate> = {
  'owner-session-here-login-off': 'allow',
  'owner-session-here-login-on': 'allow',
  'owner-session-wifi': 'allow',
  'owner-session-another-device': 'allow',
  'nothing-no-owner': 'allow',
  'nothing-login-off': NO_SESSION_WRITE,
  'nothing-login-on': NO_SESSION_WRITE,
  'agent-clean': OPERATOR_ONLY,
  'agent-marked': OPERATOR_ONLY,
  'agent-unresolved': UNVERIFIED,
  'agent-revoked': UNVERIFIED,
  'program-login-off': KEY_WRITE,
  'program-login-on': KEY_WRITE,
  'peer-login-off': NO_SESSION_WRITE,
  'peer-login-on': NO_SESSION_WRITE,
  'other-account-login-on': OPERATOR_ONLY,
};

/** `routes/direct-chats.ts:69`, `GET /api/direct-chats/by-session/:sessionId`. */
export const DIRECT_CHATS_READ: Rows<Gate> = {
  'owner-session-here-login-off': 'allow',
  'owner-session-here-login-on': 'allow',
  'owner-session-wifi': 'allow',
  'owner-session-another-device': 'allow',
  'nothing-no-owner': 'allow',
  'nothing-login-off': 'allow',
  'nothing-login-on': 'allow',
  'agent-clean': OPERATOR_ONLY,
  'agent-marked': OPERATOR_ONLY,
  'agent-unresolved': UNVERIFIED,
  'agent-revoked': UNVERIFIED,
  'program-login-off': 'allow',
  'program-login-on': 'allow',
  'peer-login-off': 'allow',
  'peer-login-on': 'allow',
  'other-account-login-on': OPERATOR_ONLY,
};

/** `routes/search.ts:110`, the session scope (`search.all_sessions`). */
export const SEARCH_ALL_SESSIONS: Rows<SessionScope> = {
  'owner-session-here-login-off': 'every-session',
  'owner-session-here-login-on': 'every-session',
  'owner-session-wifi': 'every-session',
  'owner-session-another-device': 'every-session',
  'nothing-no-owner': 'every-session',
  'nothing-login-off': 'every-session',
  'nothing-login-on': 'every-session',
  'agent-clean': 'agent-sessions',
  'agent-marked': 'agent-sessions',
  'agent-unresolved': UNVERIFIED,
  'agent-revoked': UNVERIFIED,
  'program-login-off': 'every-session',
  'program-login-on': 'every-session',
  'peer-login-off': 'every-session',
  'peer-login-on': 'every-session',
  'other-account-login-on': 'no-session',
};

/** `routes/search.ts:120`, the refusal's wording (`rooms.see_error_detail`). */
export const SEARCH_ERROR_DETAIL: Rows<Wording> = {
  'owner-session-here-login-off': 'fuller',
  'owner-session-here-login-on': 'fuller',
  'owner-session-wifi': 'fuller',
  'owner-session-another-device': 'fuller',
  'nothing-no-owner': 'fuller',
  'nothing-login-off': 'fuller',
  'nothing-login-on': 'fuller',
  'agent-clean': 'plain',
  'agent-marked': 'plain',
  'agent-unresolved': 'plain',
  'agent-revoked': 'plain',
  'program-login-off': 'fuller',
  'program-login-on': 'fuller',
  'peer-login-off': 'fuller',
  'peer-login-on': 'fuller',
  'other-account-login-on': 'plain',
};

/** `routes/relay-delivery-receipts.ts:125` over the store's read (`relay.see_all_receipts`). */
export const RELAY_SEE_ALL_RECEIPTS: Rows<ReceiptsSeen> = {
  'owner-session-here-login-off': ALL,
  'owner-session-here-login-on': OWNERS,
  'owner-session-wifi': OWNERS,
  'owner-session-another-device': OWNERS,
  'nothing-no-owner': ALL,
  'nothing-login-off': ALL,
  'nothing-login-on': AUTH_REQUIRED,
  'agent-clean': ALL,
  'agent-marked': ALL,
  'agent-unresolved': ALL,
  'agent-revoked': ALL,
  'program-login-off': ALL,
  'program-login-on': OWNERS,
  'peer-login-off': ALL,
  'peer-login-on': AUTH_REQUIRED,
  'other-account-login-on': { sees: ['other'] },
};

/** `services/todos/todo-http-capabilities.ts:275` in `todos.view_promises`. */
export const TODOS_SEE_PROMISE_SOURCE: Rows<PromiseSource> = {
  'owner-session-here-login-off': 'with-source',
  'owner-session-here-login-on': 'with-source',
  'owner-session-wifi': 'with-source',
  'owner-session-another-device': 'with-source',
  'nothing-no-owner': 'with-source',
  'nothing-login-off': 'with-source',
  'nothing-login-on': 'no-source',
  'agent-clean': 'no-source',
  'agent-marked': 'no-source',
  'agent-unresolved': 'no-source',
  'agent-revoked': 'no-source',
  'program-login-off': 'with-source',
  'program-login-on': 'no-source',
  'peer-login-off': 'with-source',
  'peer-login-on': 'no-source',
  'other-account-login-on': 'no-source',
};
