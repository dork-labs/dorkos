/**
 * The refusals the `/api/session-relay` doors on the capability mount answer
 * with (`session-relay-capabilities.ts`, DOR-4978): each tool code with the
 * problem code and the fixed sentences the hand routes answered with.
 * `routes/capability-refusals.ts` spreads them into its table, so a sentence
 * listed here is sent as it is and any other gets the code's own sentence.
 *
 * Imports nothing but types and the `/api` 404's sentence, so the
 * refusal table can load it.
 *
 * @module services/core/session-relay-doors/session-relay-refusals
 */
import type { ProblemCode } from '@dorkos/shared/problem';
import type { SessionRelayLinkRefusal } from '@dorkos/shared/session-relay-link';
import { API_NOT_FOUND_DETAIL } from '../../../http/problems/api-not-found.js';

/** One refusal: its problem code, its sentence, and the other sentences it may say. */
export interface SessionRelayToolRefusal {
  /** The problem code; its status comes with it. */
  readonly code: ProblemCode;
  /** The sentence for a refusal whose own sentence is not on `alsoSays`. */
  readonly detail: string;
  /** Every other sentence these doors refuse with under this code, each sent as it is. */
  readonly alsoSays?: readonly string[];
}

/** The sentences these doors refuse with, as the hand routes said them. */
export const SESSION_RELAY_SAYS = {
  /** The whole group on a hub, or with the experiment off: the `/api` 404's own sentence. */
  off: API_NOT_FOUND_DETAIL,
  /** The person bar, for a request from somewhere these can't be changed from. */
  elsewhere: 'Change this on the computer DorkOS runs on.',
  /** The person bar, for a caller who is not the owner in the app. */
  notTheOwner: 'Only you can change this, in the app on this computer.',
  /** A change to a link that is not there. */
  notLinked: 'This computer isn’t linked.',
  /** Full control before this computer has an owner. */
  noOwner: 'Create an owner account first.',
  /** Linking before this computer has an owner. */
  noOwnerToLink: 'Create an owner account first, then link.',
  /** A confirmed link once the group is off here. */
  unavailable: 'Chat from the web is unavailable.',
  /** A link replaced since the change was asked for. */
  linkChanged: 'The link changed. Try again.',
} as const;

/** Every refusal these doors answer with, by tool code. */
export const SESSION_RELAY_TOOL_REFUSALS: Readonly<Record<string, SessionRelayToolRefusal>> = {
  SESSION_RELAY_OFF: { code: 'not_found', detail: SESSION_RELAY_SAYS.off },
  SESSION_RELAY_PERSON_HERE: {
    code: 'operator_only',
    detail: SESSION_RELAY_SAYS.notTheOwner,
    alsoSays: [SESSION_RELAY_SAYS.elsewhere],
  },
  SESSION_RELAY_NOT_LINKED: { code: 'conflict', detail: SESSION_RELAY_SAYS.notLinked },
  SESSION_RELAY_NO_OWNER: {
    code: 'conflict',
    detail: SESSION_RELAY_SAYS.noOwner,
    alsoSays: [SESSION_RELAY_SAYS.noOwnerToLink],
  },
  SESSION_RELAY_UNAVAILABLE: { code: 'conflict', detail: SESSION_RELAY_SAYS.unavailable },
  SESSION_RELAY_LINK_CHANGED: { code: 'conflict', detail: SESSION_RELAY_SAYS.linkChanged },
};

/** One way linking can fail: its problem code, its status and its sentence. */
interface SessionRelayLinkProblem {
  /** The problem code. */
  readonly code: ProblemCode;
  /** The status, which a hub's own trouble sets apart from the code's default. */
  readonly status: 400 | 409 | 502;
  /** The sentence. */
  readonly detail: string;
}

/** The tool code of every {@link SESSION_RELAY_LINK_REFUSALS} refusal; `reason` says which. */
export const SESSION_RELAY_LINK_REFUSED = 'SESSION_RELAY_LINK_REFUSED';

/** Each way linking can fail, with the sentence that says what to do. */
export const SESSION_RELAY_LINK_REFUSALS: Readonly<
  Record<SessionRelayLinkRefusal, SessionRelayLinkProblem>
> = {
  'bad-code': {
    code: 'invalid_request',
    status: 400,
    detail: 'That isn’t a link code. Copy it again from your hub.',
  },
  'hub-unreachable': {
    code: 'temporarily_unavailable',
    status: 502,
    detail: 'Couldn’t reach your hub. Try again.',
  },
  'hub-refused': {
    code: 'conflict',
    status: 409,
    detail: 'Your hub didn’t accept that code. Make a new one.',
  },
  'signature-failed': {
    code: 'temporarily_unavailable',
    status: 502,
    detail: 'Your hub couldn’t be verified. Nothing was linked.',
  },
  'different-account': {
    code: 'conflict',
    status: 409,
    detail: 'That hub isn’t owned by your DorkOS account.',
  },
  'not-public': {
    code: 'invalid_request',
    status: 400,
    detail: 'That code points to a private address. Use your hub’s code.',
  },
  'already-linked': {
    code: 'conflict',
    status: 409,
    detail: 'This computer is already linked. Remove it on your hub first.',
  },
  'account-unreadable': {
    code: 'temporarily_unavailable',
    status: 502,
    detail: 'Couldn’t check your DorkOS account. Try again.',
  },
  'hub-too-old': {
    code: 'conflict',
    status: 409,
    detail: 'Your hub needs a newer DorkOS for this. Update it, then link again.',
  },
  'folder-has-home': {
    code: 'conflict',
    status: 409,
    detail: 'This data folder belongs to another DorkOS. Link with a new, empty data folder.',
  },
  'folder-has-home-code-spent': {
    code: 'conflict',
    status: 409,
    detail: 'This data folder belongs to another DorkOS. Use a new code and empty data folder.',
  },
};

/**
 * The problem for one refused link, from the refusal's own `reason`.
 *
 * @param payload - The tool error.
 */
export function linkProblem(payload: unknown): SessionRelayLinkProblem | undefined {
  const { reason } = payload as { reason?: unknown };
  return typeof reason === 'string' && Object.hasOwn(SESSION_RELAY_LINK_REFUSALS, reason)
    ? SESSION_RELAY_LINK_REFUSALS[reason as SessionRelayLinkRefusal]
    : undefined;
}
