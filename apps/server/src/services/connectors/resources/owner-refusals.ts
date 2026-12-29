/**
 * The refusals a person meets on the connection doors the capability mount
 * serves (`owner-capabilities.ts`, `owner-management-capabilities.ts`,
 * DOR-4978), with the problem codes and fixed sentences the hand routes
 * answered with. `routes/connector-problems.ts`
 * reads the same tables for the routes still served by hand, and
 * `routes/capability-refusals.ts` spreads {@link CONNECTION_OWNER_TOOL_REFUSALS}
 * into its table, so one sentence is said the same way on either.
 *
 * Imports nothing but types, so the refusal table can load it.
 *
 * @module services/connectors/resources/owner-refusals
 */
import type { ProblemCode } from '@dorkos/shared/problem';
import type { ManagedConnectorCloudErrorCode } from '../../core/auth/cloud-link-client.js';
import type { NarrowingRefusal } from '../access/access-narrowing.js';
import type { ConnectorAgentAllowanceErrorCode } from '../access/agent-allowances.js';
import type { ConnectorGrantExclusionErrorCode } from '../access/grant-exclusions.js';
import type { ConnectorAgentRequestError } from '../agent-request-service.js';
import type { ConnectorEventAccessError } from '../events/access-query-service.js';
import type { ConnectorSubscriptionError } from '../events/subscription-store.js';
import type { ConnectorAccessQueryError } from '../execution/access-query-service.js';
import type { ConnectorManagementReviewErrorCode } from '../management-review-service.js';
import type { ConnectorReconciliationErrorCode } from '../reconciliation/reconciliation-error.js';
import type { ConnectorAppActionsError } from './app-actions-service.js';
import type { ConnectorAuthenticationFlowError } from './authentication-flow-service.js';
import type { ConnectorLifecycleError } from './lifecycle-service.js';
import type { ConnectorOperatorQueryError } from './operator-query-service.js';

/** One refusal's answer: its problem code and the sentence the person reads. */
export interface ConnectorProblem {
  readonly code: ProblemCode;
  readonly detail: string;
}

/** A connected account that is gone, or never was this owner's. */
export const CONNECTION_GONE: ConnectorProblem = {
  code: 'not_found',
  detail: 'That app isn’t connected anymore. Pick it again from the list.',
};

/** An agent id this owner doesn't have. */
const AGENT_GONE: ConnectorProblem = { code: 'not_found', detail: 'That agent isn’t here.' };

/** A page cursor that isn't one of ours. */
const BAD_CURSOR: ConnectorProblem = {
  code: 'invalid_request',
  detail: 'That page link has expired. Start the list again.',
};

/** Pausing, resuming, renaming, disconnecting and removing an account. */
export const LIFECYCLE_PROBLEM: Record<ConnectorLifecycleError['code'], ConnectorProblem> = {
  connection_not_found: CONNECTION_GONE,
  managed_sync_unavailable: {
    code: 'temporarily_unavailable',
    detail: 'DorkOS couldn’t reach your account’s apps. Try again soon.',
  },
  connection_not_disconnected: {
    code: 'still_connected',
    detail: 'Disconnect this app before removing it.',
  },
};

/** The owner's reads of accounts, agents and chats. */
export const OPERATOR_QUERY_PROBLEM: Record<ConnectorOperatorQueryError['code'], ConnectorProblem> =
  {
    connection_not_found: CONNECTION_GONE,
    agent_not_found: AGENT_GONE,
    session_not_found: { code: 'session_not_found', detail: 'That chat isn’t here anymore.' },
    invalid_cursor: BAD_CURSOR,
  };

/** What a connection request that failed for no known reason answers. */
const CONNECTION_REQUEST_FAILED: ConnectorProblem = {
  code: 'internal_error',
  detail: 'DorkOS couldn’t finish that for this app. Try again.',
};

/** No working way to reach the app: nothing to sign in to or list. */
const APP_NOT_SET_UP: ConnectorProblem = {
  code: 'app_not_set_up',
  detail: 'DorkOS can’t reach this app right now. Check Settings › Connections.',
};

/** Signing in to an app (`POST /authentication-flows`, its poll). */
export const AUTHENTICATION_FLOW_PROBLEM: Record<
  ConnectorAuthenticationFlowError['code'],
  ConnectorProblem
> = {
  provider_not_found: APP_NOT_SET_UP,
  authentication_unavailable: APP_NOT_SET_UP,
  flow_not_found: { code: 'not_found', detail: 'That sign-in isn’t here anymore. Start again.' },
  idempotency_conflict: {
    code: 'conflict',
    detail: 'That sign-in was already used for other details. Start again.',
  },
  connection_not_found: CONNECTION_GONE,
  connection_cleanup_pending: {
    code: 'account_cleanup_pending',
    detail: 'DorkOS is still ending this account’s earlier access. Try again soon.',
  },
};

/** A program's reads of what an agent may use. */
export const ACCESS_QUERY_PROBLEM: Record<ConnectorAccessQueryError['code'], ConnectorProblem> = {
  agent_not_owned: AGENT_GONE,
  connection_not_found: CONNECTION_GONE,
  invalid_cursor: BAD_CURSOR,
  runtime_authority_expired: {
    code: 'expired',
    detail: 'This agent’s access ended. Start a new turn, then try again.',
  },
};

/** A program's reads of an agent's notifications. */
const EVENT_ACCESS_PROBLEM: Record<ConnectorEventAccessError['code'], ConnectorProblem> = {
  credential_unavailable: {
    code: 'unauthenticated',
    detail: 'That API key isn’t valid anymore. Use another key.',
  },
  agent_not_owned: AGENT_GONE,
  invalid_cursor: BAD_CURSOR,
};

/** Notifications from an app: choosing, setting up and removing them. */
export const SUBSCRIPTION_PROBLEM: Record<ConnectorSubscriptionError['code'], ConnectorProblem> = {
  not_found: { code: 'not_found', detail: 'That notification isn’t set up anymore.' },
  definition_changed: {
    code: 'updates_changed',
    detail: 'These updates changed since you looked. Choose them again.',
  },
  invalid_filter: { code: 'invalid_filter', detail: 'Check the filter values, then try again.' },
  destination_unavailable: {
    code: 'destination_unavailable',
    detail: 'That place can’t take notifications now. Pick another.',
  },
  events_unavailable: {
    code: 'updates_unavailable',
    detail: 'Notifications aren’t available right now. Try again later.',
  },
  review_conflict: {
    code: 'updates_changed',
    detail: 'Those updates changed while you chose them. Pick them again.',
  },
};

/** An agent's request for an app, as its owner answers it. */
export const AGENT_REQUEST_PROBLEM: Record<ConnectorAgentRequestError['code'], ConnectorProblem> = {
  principal_required: {
    code: 'forbidden',
    detail: 'Only an agent answering in a chat can ask for access.',
  },
  authority_expired: {
    code: 'expired',
    detail: 'This request can’t go on anymore. Ask the agent to ask again.',
  },
  service_unavailable: {
    code: 'temporarily_unavailable',
    detail: 'Signing in isn’t available right now. Try again soon.',
  },
  request_not_found: { code: 'not_found', detail: 'That request isn’t here anymore.' },
  request_expired: {
    code: 'expired',
    detail: 'This request expired. Ask the agent to ask again.',
  },
  request_already_resolved: {
    code: 'already_resolved',
    detail: 'This request was already answered.',
  },
  // A retry can work once the account is ready, so not `updates_unavailable`.
  selection_invalid: {
    code: 'conflict',
    detail: 'That account isn’t ready for this request yet. Try again.',
  },
  event_selection_unavailable: {
    code: 'updates_unavailable',
    detail: 'Those updates can’t be set up. Choose again, or answer without them.',
  },
  authority_sync_failed: {
    code: 'temporarily_unavailable',
    detail: 'This agent’s access is still being applied. Try again in a moment.',
  },
  session_access_off: {
    code: 'app_off_in_chat',
    detail: 'This app is turned off for this chat. Turn it on first.',
  },
  request_open_elsewhere: {
    code: 'request_open_elsewhere',
    detail: 'Signing in already started another way. Finish or close that first.',
  },
  request_rate_limited: {
    code: 'rate_limited',
    detail: 'This agent asked for too many apps lately. Try again later.',
  },
};

/** A program's request for an account change, as the owner reviews it. */
export const MANAGEMENT_REVIEW_PROBLEM: Record<
  ConnectorManagementReviewErrorCode,
  ConnectorProblem
> = {
  review_not_found: { code: 'not_found', detail: 'That review isn’t here anymore.' },
  review_expired: { code: 'expired', detail: 'This review expired. Ask for the change again.' },
  review_resolving: {
    code: 'review_resolving',
    detail: 'This review is being settled now. Check it again shortly.',
  },
  idempotency_conflict: {
    code: 'conflict',
    detail: 'That request id was already used for another change.',
  },
  target_not_found: CONNECTION_GONE,
  action_failed: {
    code: 'conflict',
    detail: 'The change didn’t go through. Check the app, then try again.',
  },
};

/** Agents left out of a connection's every-agent share. */
export const GRANT_EXCLUSION_PROBLEM: Record<ConnectorGrantExclusionErrorCode, ConnectorProblem> = {
  connection_not_found: CONNECTION_GONE,
  agent_not_found: AGENT_GONE,
};

/** A person's yes for one agent to change things in one app unasked (DOR-5645). */
const AGENT_ALLOWANCE_PROBLEM: Record<ConnectorAgentAllowanceErrorCode, ConnectorProblem> = {
  connection_not_found: CONNECTION_GONE,
  agent_not_found: AGENT_GONE,
  app_not_supported: {
    code: 'app_not_supported',
    detail: 'Agents always ask before changing things in this app.',
  },
};

/** Saving which agents may use what. */
export const RECONCILIATION_PROBLEM: Record<ConnectorReconciliationErrorCode, ConnectorProblem> = {
  connection_not_found: CONNECTION_GONE,
  operations_unsupported: {
    code: 'app_not_supported',
    detail: 'This app doesn’t offer those actions. Choose again.',
  },
  catalog_incomplete: {
    code: 'temporarily_unavailable',
    detail: 'The app’s full list of actions isn’t loaded yet. Try again soon.',
  },
  preview_stale: {
    code: 'precondition_failed',
    detail: 'Access changed since you looked. Review it again.',
  },
  invalid_selection: {
    code: 'invalid_request',
    detail: 'Those choices don’t fit this app. Choose again.',
  },
  every_agent_unavailable: {
    code: 'app_not_supported',
    detail: 'This app can’t be shared with every agent.',
  },
};

/** What agents can do in an app. */
const APP_ACTIONS_PROBLEM: Record<ConnectorAppActionsError['code'], ConnectorProblem> = {
  provider_not_found: APP_NOT_SET_UP,
  actions_unavailable: {
    code: 'upstream_unavailable',
    detail: 'Couldn’t load what agents can do in this app. Try again.',
  },
};

/** Undoing an agent's change to another agent's access. */
const NARROWING_PROBLEM: Record<NarrowingRefusal, ConnectorProblem> = {
  UNDO_STALE: {
    code: 'precondition_failed',
    detail: 'Access changed since then. Set it on the Connections page.',
  },
  UNDO_NOT_FOUND: { code: 'not_found', detail: 'Nothing to undo there.' },
  GRANT_NOT_FOUND: { code: 'not_found', detail: 'That app or agent isn’t here.' },
  GRANT_MANAGED_UNAVAILABLE: {
    code: 'temporarily_unavailable',
    detail: 'This app’s DorkOS account isn’t linked right now.',
  },
  GRANT_REASON_REQUIRED: { code: 'invalid_request', detail: 'Say why, in one line.' },
  GRANT_NARROW_RATE: {
    code: 'rate_limited',
    detail: 'Too many access changes this hour. Try again later.',
  },
  GRANT_NOT_A_NARROWING: { code: 'invalid_request', detail: 'That would add access.' },
  GRANT_NOTHING_TO_NARROW: {
    code: 'invalid_request',
    detail: 'That agent has no access of its own on this app.',
  },
  GRANT_MARKS_UNREADABLE: {
    code: 'forbidden',
    detail: 'This turn can’t change access. Ask a person.',
  },
  GRANT_MARKED_TURN: { code: 'forbidden', detail: 'This turn can’t change access. Ask a person.' },
  GRANT_AGENT_STARTED: {
    code: 'forbidden',
    detail: 'This turn can’t change access. Ask a person.',
  },
};

/** A refused call to DorkOS's managed cloud; the cloud's own reason stays in the log. */
const CLOUD_UNAVAILABLE: ConnectorProblem = {
  code: 'cloud_unavailable',
  detail: 'DorkOS’s servers aren’t answering. Nothing changed. Try again soon.',
};

const CLOUD_REFUSED: ConnectorProblem = {
  code: 'cloud_refused',
  detail: 'DorkOS’s servers couldn’t finish this. Nothing changed here. Try again later.',
};

/** Every refused managed-cloud call (`routes/managed-cloud-error.ts`). */
export const MANAGED_CLOUD_PROBLEM: Record<ManagedConnectorCloudErrorCode, ConnectorProblem> = {
  unauthorized: {
    code: 'cloud_link_required',
    detail: 'This computer isn’t linked to your DorkOS account. Link it again in Settings.',
  },
  permission_upgrade_required: {
    code: 'cloud_link_required',
    detail: 'This computer’s link to your DorkOS account needs updating. Link it again.',
  },
  unavailable: CLOUD_UNAVAILABLE,
  network_error: CLOUD_UNAVAILABLE,
  request_failed: CLOUD_REFUSED,
  invalid_response: CLOUD_REFUSED,
  not_found: CLOUD_REFUSED,
  conflict: CLOUD_REFUSED,
};

/** An agent's request read while agent identity is off. */
const AGENT_REQUESTS_OFF: ConnectorProblem = {
  code: 'temporarily_unavailable',
  detail: 'Agents’ requests aren’t available while agent identity is off.',
};

/** The tool code {@link AGENT_REQUESTS_OFF} is thrown with. */
export const AGENT_REQUESTS_OFF_TOOL_CODE = 'CONNECTION_AGENT_REQUESTS_OFF';

/**
 * A write that only lowers a connection's power, from a network device that
 * doesn't prove the owner: one they did not let run agents (DOR-4977). The
 * hand routes say the same sentence (`routes/network-owner-lowers.ts`).
 */
export const NOT_FROM_THIS_DEVICE: ConnectorProblem = {
  code: 'not_from_network',
  detail: 'Do this at this computer, or on a device you let run agents.',
};

/** A write that raises an agent's power, from the network, as every raise from there answers. */
export const RAISE_NOT_FROM_NETWORK: ConnectorProblem = {
  code: 'not_from_network',
  detail: 'Raising permissions works only at this computer.',
};

/** A write no caller of its kind may run from the network, as the mount answers one. */
export const WRITE_NOT_FROM_NETWORK: ConnectorProblem = {
  code: 'not_from_network',
  detail: 'Do this at this computer.',
};

/** The tool code {@link NOT_FROM_THIS_DEVICE} is thrown with. */
export const NOT_FROM_THIS_DEVICE_TOOL_CODE = 'CONNECTION_NOT_FROM_THIS_DEVICE';

/** The tool code a notification door's bad page link or field is thrown with (DOR-4978). */
export const EVENTS_INVALID_TOOL_CODE = 'CONNECTION_EVENTS_INVALID';

/** The tool code a notification door's unknown failure is thrown with (DOR-4978). */
export const EVENTS_UNAVAILABLE_TOOL_CODE = 'CONNECTION_EVENTS_UNAVAILABLE';

/** The tool code a mini app that can't read the connection it would get updates from meets. */
export const MINI_APP_CANNOT_READ_TOOL_CODE = 'CONNECTION_MINI_APP_CANNOT_READ';

/** The tool code a mini app's updates meet with no DorkBot here (spec `send-to-an-agent` §13.1). */
export const MINI_APP_NEEDS_DORKBOT_TOOL_CODE = 'CONNECTION_MINI_APP_NEEDS_DORKBOT';

/** The tool code a lifecycle refusal is thrown with. */
export function lifecycleToolCode(code: ConnectorLifecycleError['code']): string {
  return `CONNECTION_LIFECYCLE_${code.toUpperCase()}`;
}

/** The tool code an owner-read refusal is thrown with. */
export function ownerQueryToolCode(code: ConnectorOperatorQueryError['code']): string {
  return `CONNECTION_QUERY_${code.toUpperCase()}`;
}

/**
 * The families of refusals the account doors throw, each with its tool-code
 * prefix: `CONNECTION_<FAMILY>_<CODE>`.
 */
const REFUSAL_FAMILIES = {
  REVIEW: MANAGEMENT_REVIEW_PROBLEM,
  AGENT_REQUEST: AGENT_REQUEST_PROBLEM,
  SUBSCRIPTION: SUBSCRIPTION_PROBLEM,
  EXCLUSION: GRANT_EXCLUSION_PROBLEM,
  ALLOWANCE: AGENT_ALLOWANCE_PROBLEM,
  RECONCILIATION: RECONCILIATION_PROBLEM,
  SIGN_IN: AUTHENTICATION_FLOW_PROBLEM,
  USAGE: ACCESS_QUERY_PROBLEM,
  EVENT_ACCESS: EVENT_ACCESS_PROBLEM,
  APP_ACTIONS: APP_ACTIONS_PROBLEM,
  NARROWING: NARROWING_PROBLEM,
  CLOUD: MANAGED_CLOUD_PROBLEM,
} as const;

/** One family of {@link REFUSAL_FAMILIES}. */
export type ConnectionRefusalFamily = keyof typeof REFUSAL_FAMILIES;

/**
 * The tool code a service refusal of one family is thrown with.
 *
 * @param family - Which table the code is a row of.
 * @param code - The service's own refusal code.
 */
export function connectionToolCode(family: ConnectionRefusalFamily, code: string): string {
  return `CONNECTION_${family}_${code.toUpperCase()}`;
}

/** One table's rows, by tool code. */
function byToolCode<C extends string>(
  table: Readonly<Record<C, ConnectorProblem>>,
  toolCode: (code: C) => string
): [string, ConnectorProblem][] {
  return Object.entries<ConnectorProblem>(table).map(([code, problem]) => [
    toolCode(code as C),
    problem,
  ]);
}

/** Every refusal the connection doors answer with, by tool code. */
export const CONNECTION_OWNER_TOOL_REFUSALS: Readonly<Record<string, ConnectorProblem>> = {
  ...Object.fromEntries([
    ...byToolCode(LIFECYCLE_PROBLEM, lifecycleToolCode),
    ...byToolCode(OPERATOR_QUERY_PROBLEM, ownerQueryToolCode),
    ...Object.entries(REFUSAL_FAMILIES).flatMap(([family, table]) =>
      byToolCode<string>(table, (code) =>
        connectionToolCode(family as ConnectionRefusalFamily, code)
      )
    ),
  ]),
  CONNECTION_REQUEST_FAILED,
  [AGENT_REQUESTS_OFF_TOOL_CODE]: AGENT_REQUESTS_OFF,
  [NOT_FROM_THIS_DEVICE_TOOL_CODE]: NOT_FROM_THIS_DEVICE,
  // A notification route's own answers for a bad input and an unknown failure (DOR-4978).
  [EVENTS_INVALID_TOOL_CODE]: {
    code: 'invalid_request',
    detail: 'Check the notification settings and try again.',
  },
  [EVENTS_UNAVAILABLE_TOOL_CODE]: {
    code: 'temporarily_unavailable',
    detail: 'Notifications aren’t available right now. Try again later.',
  },
  [MINI_APP_CANNOT_READ_TOOL_CODE]: {
    code: 'destination_unavailable',
    detail: 'That mini app can’t read this app yet. Give it access first.',
  },
  [MINI_APP_NEEDS_DORKBOT_TOOL_CODE]: {
    code: 'destination_unavailable',
    detail: 'A mini app’s updates need DorkBot, and this server has no DorkBot.',
  },
};
