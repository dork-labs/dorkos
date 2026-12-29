/**
 * G7's parity rows, written down (spec `member-checks` V27): what each of G7's sites answers
 * today for every cell of the caller matrix, recorded against main before the step moves a
 * site. Hand-written, never computed: a step that changes one decision turns its own row red,
 * and the step that moves a site deletes the old check without editing a value here. Where a
 * site refuses, the row carries today's code and words. A cell the session gate answers first
 * still has a row: what the site's own check answers if reached.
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
const OPERATOR: Refusal = {
  refuse: 'OPERATOR_ONLY',
  words: 'Only the person who owns DorkOS has Direct chats.',
};
/** An agent token this machine could not verify, refused at both doors (G8a's rows too). */
export const UNVERIFIED: Refusal = {
  refuse: 'AGENT_IDENTITY_UNVERIFIED',
  words:
    'That agent identity could not be verified. Its token may have been revoked, or it may have expired.',
};
const NO_SESSION: Refusal = {
  refuse: 'PERSON_SESSION_REQUIRED',
  words: 'Confirm it’s you with your password to do this.',
};
const KEY_WRITE: Refusal = {
  refuse: 'PERSON_SESSION_REQUIRED',
  words: 'Post as yourself from the DorkOS app.',
};
const AUTH: Refusal = { refuse: 'AUTH_REQUIRED', words: 'Unauthorized' };
const ALL: ReceiptsSeen = { sees: ['owner', 'other', 'ownerless'] };
const OWNERS: ReceiptsSeen = { sees: ['owner', 'ownerless'] };
const OWN: ReceiptsSeen = { sees: ['other'] };
const [A, EVERY, NONE, AGENT, FULL, PLAIN, SRC, NO_SRC] = [
  'allow',
  'every-session',
  'no-session',
  'agent-sessions',
  'fuller',
  'plain',
  'with-source',
  'no-source',
] as const;

/** G7's decisions, in the order of the table's columns. */
export const G7_SITE_NAMES = [
  'work_queue.owner_action', // work-queue-person-capabilities.ts:67, wiring :62
  'direct_chats.open', // routes/direct-chats.ts:42
  'direct_chats.read', // routes/direct-chats.ts:69
  'search.all_sessions', // services/search/search-capability.ts:169
  'rooms.see_error_detail', // routes/room-route.ts, for a moved room door
  'relay.see_all_receipts', // services/relay/bus-doors/relay-delivery-status.ts, over the store's read
  'todos.see_promise_source', // services/todos/todo-http-capabilities.ts:275
] as const;

/** One of G7's decisions. */
export type G7SiteName = (typeof G7_SITE_NAMES)[number];

type Row = readonly [Gate, Gate, Gate, SessionScope, Wording, ReceiptsSeen, PromiseSource];

/** Today's answers: one row per cell, one column per decision of {@link G7_SITE_NAMES}. */
export const G7_ANSWERS: Readonly<Record<ParityCellId, Row>> = {
  'owner-session-here-login-off': [A, A, A, EVERY, FULL, ALL, SRC],
  'owner-session-here-login-on': [A, A, A, EVERY, FULL, OWNERS, SRC],
  'owner-session-network': [A, A, A, EVERY, FULL, OWNERS, SRC],
  'owner-session-another-device': [A, A, A, EVERY, FULL, OWNERS, SRC],
  'nothing-no-owner': [A, A, A, EVERY, FULL, ALL, SRC],
  'nothing-login-off': [A, NO_SESSION, A, EVERY, FULL, ALL, SRC],
  'nothing-login-on': [A, NO_SESSION, A, EVERY, FULL, AUTH, NO_SRC],
  'agent-clean': [A, OPERATOR, OPERATOR, AGENT, PLAIN, ALL, NO_SRC],
  'agent-marked': [A, OPERATOR, OPERATOR, AGENT, PLAIN, ALL, NO_SRC],
  'agent-unresolved': [A, UNVERIFIED, UNVERIFIED, UNVERIFIED, PLAIN, ALL, NO_SRC],
  'agent-revoked': [A, UNVERIFIED, UNVERIFIED, UNVERIFIED, PLAIN, ALL, NO_SRC],
  // A key is never the person on a read (DOR-5313, #4731), so no source chat.
  'program-login-off': [A, KEY_WRITE, A, EVERY, FULL, ALL, NO_SRC],
  'program-login-on': [A, KEY_WRITE, A, EVERY, FULL, OWNERS, NO_SRC],
  'peer-login-off': [A, NO_SESSION, A, EVERY, FULL, ALL, SRC],
  'peer-login-on': [A, NO_SESSION, A, EVERY, FULL, AUTH, NO_SRC],
  'other-account-login-on': [OWNER_ONLY, OPERATOR, OPERATOR, NONE, PLAIN, OWN, NO_SRC],
  'other-account-network-login-off': [OWNER_ONLY, OPERATOR, OPERATOR, NONE, PLAIN, OWN, NO_SRC],
};

/** The literal for one decision and cell. */
export const answerOf = (site: G7SiteName, cell: ParityCellId) =>
  G7_ANSWERS[cell][G7_SITE_NAMES.indexOf(site)];

/** On an agent computer, the only caller kinds the agent gate admits to the three served reads. */
export const AGENT_COMPUTER_ADMITTED: readonly ParityCellId[] = ['agent-clean', 'agent-marked'];

/** What the agent gate answers every caller of `POST /api/direct-chats` on an agent computer. */
export const AGENT_COMPUTER_SEALED_WRITE: Refusal = {
  refuse: 'AGENT_COMPUTER_HUB_OWNED',
  words: 'This is an agent computer. Only its hub makes this change.',
};

/**
 * What the admitted caller gets from each served read on an agent computer, today and asking
 * the named action: the member gate does not run there, so `memberMay` says no to each.
 */
export const AGENT_COMPUTER_READS = {
  'direct_chats.read': OPERATOR,
  'search.all_sessions': AGENT,
  'rooms.see_error_detail': PLAIN,
  'relay.see_all_receipts': AUTH,
} as const;
