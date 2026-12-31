/**
 * The owner's connection doors the capability mount serves on
 * `/api/connectors` (ADR 261123-170830, DOR-4978): what disconnecting one
 * account would touch, renaming one, removing a disconnected one, and following
 * one sign-in. The owner's management doors (`owner-management-capabilities.ts`)
 * share these deps, this bar and these refusals.
 *
 * **Behind the account-decision bar, every door** (`http.callerBar:
 * 'account-decision'`, `lib/http/account-decision-bar.ts`): the mount runs it before
 * the handler on the REST path and on `/invoke`, and hands the handler the
 * server-owned owner as `context.ownerAuthority`. Person-only, with no MCP
 * surface: no agent reads or changes the owner's accounts here. Each answers
 * the connector store's `503` first (`http.precheck: 'connector-store'`), as
 * the hand group did.
 *
 * The owner's list of accounts, one account, disconnecting and pausing are
 * in `owner-accounts/`, the other paged
 * lists in `owner-lists/`. The rest of the groups stay hand routes for now
 * (`routes/connector-resources.ts`, `routes/connector-management.ts`): the
 * reads that set their own caching, the writes a network sign-in may make, and
 * every write that waits on "Confirm it's you" with more than its input bound.
 *
 * @module services/connectors/resources/owner-capabilities
 */
import { z } from 'zod';
import {
  ACCOUNT_DECISION_OWNER_ONLY,
  PERSON_ONLY_CODE,
  PERSON_ONLY_MESSAGE,
  type HttpSurface,
} from '@dorkos/shared/capabilities';
import {
  ConnectorAuthenticationFlowStateSchema,
  ConnectorConnectionPatchSchema,
  ConnectorDisconnectImpactSchema,
  ConnectorLifecycleResultSchema,
  type ConnectorTeamWritesOffer,
} from '@dorkos/shared/connector-resource-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import type { ConnectorOwnerAuthority } from '../../core/connections-lease/index.js';
import { logger } from '../../../lib/logger.js';
import {
  ConnectorAuthenticationFlowError,
  type ConnectorAuthenticationFlowService,
} from './authentication-flow-service.js';
import { ConnectorLifecycleError, type ConnectorLifecycleService } from './lifecycle-service.js';
import {
  ConnectorOperatorQueryError,
  type ConnectorOperatorQueryService,
} from './operator-query-service.js';
import {
  connectionToolCode,
  lifecycleToolCode,
  ownerQueryToolCode,
  type ConnectionRefusalFamily,
} from './owner-refusals.js';
import type { ConnectionManagementDeps } from './owner-door-types.js';
import type { SignInRefresher } from './sign-in-refresh.js';
import type { AllowanceTeamReadDeps } from '../access/allowance-teams.js';
import type { PullRequestStateReader } from '../pull-request-states/pull-request-states.js';
import { ConnectorGrantExclusionError } from '../access/grant-exclusions.js';
import { ConnectorAgentRequestError } from '../agent-request-service.js';
import { ConnectorSubscriptionError } from '../events/subscription-store.js';
import type { ConnectionEventDoorDeps } from '../events/owner-event-capabilities.js';
import { ConnectorManagementReviewError } from '../management-review-service.js';
import { ConnectorReconciliationError } from '../reconciliation/reconciliation-error.js';
import { logUnknownFailure, throwUnknownFailure } from '../unknown-failure.js';

/** What the owner's connection doors read: the services the hand routes hold. */
export interface ConnectionOwnerDeps extends ConnectionManagementDeps {
  /** The app catalog, and the owner's reads of accounts. */
  readonly query: Pick<
    ConnectorOperatorQueryService,
    | 'catalog'
    | 'disconnectImpact'
    | 'listConnections'
    | 'getConnection'
    | 'everyAgentGrants'
    | 'agentConnections'
    | 'sessionConnections'
    | 'createdAtOf'
  >;
  /** Local lifecycle changes. */
  readonly lifecycle: Pick<ConnectorLifecycleService, 'rename' | 'remove' | 'pause' | 'disconnect'>;
  /** Asks each service whether its sign-ins still hold when the owner looks (debounced). */
  readonly signIns: Pick<SignInRefresher, 'refreshOnDemand'>;
  /** The owner's sign-ins to an app. */
  readonly authentication: Pick<ConnectorAuthenticationFlowService, 'poll'>;
  /**
   * The code of a refused call to DorkOS's managed cloud, or `undefined` for
   * any other error (`routes/managed-cloud-error.ts`), injected so these doors
   * answer it as the hand routes did without reaching into the cloud link.
   */
  readonly cloudRefusalCode: (error: unknown) => string | undefined;
  /** What the person's team picker reads an agent's teams through; absent, none are listed. */
  readonly teamReads?: AllowanceTeamReadDeps;
  /** Pull requests' states for the app's lists (DOR-5458); absent, none are told. */
  readonly pullRequestStates?: Pick<PullRequestStateReader, 'read'>;
  /** A connection's notifications (`events/owner-event-capabilities.ts`); absent, a fault. */
  readonly events?: ConnectionEventDoorDeps;
  /** The accounts waiting for an answer on team writes (`access/team-writes-store.ts`). */
  readonly teamWritesOffers?: (
    owner: ConnectorOwnerAuthority
  ) => ReadonlyMap<string, ConnectorTeamWritesOffer>;
}

/** The services the composition root holds, under the names it holds them by. */
export interface ConnectionOwnerServices {
  readonly connectorOperatorQueries: ConnectionOwnerDeps['query'];
  readonly connectorLifecycle: ConnectionOwnerDeps['lifecycle'];
  readonly connectorSignIns: ConnectionOwnerDeps['signIns'];
  readonly connectorAuthenticationFlows: ConnectionOwnerDeps['authentication'];
  readonly connectorManagementReviews: ConnectionOwnerDeps['reviews'];
  readonly connectorReconciliation: ConnectionOwnerDeps['reconciliation'];
  readonly connectorGrantExclusions: ConnectionOwnerDeps['exclusions'];
  readonly connectorAgentAllowances: ConnectionOwnerDeps['allowances'];
  readonly connectorAccess: ConnectionOwnerDeps['usage'];
  readonly connectorAccessNarrowing: ConnectionOwnerDeps['narrowing'];
  readonly connectorAppActions: ConnectionOwnerDeps['actions'];
  /** Who approved an agent's request, by the request's id (`approvedBy`). */
  readonly connectorAgentApprovals: NonNullable<ConnectionOwnerDeps['agentApprovals']>;
}

/**
 * The doors' deps: the same service instances the hand routes hold.
 *
 * @param services - The composition root's services.
 * @param agentRequests - Agents' requests, absent while agent identity is off.
 * @param cloudRefusalCode - Reads a refused managed-cloud call's code.
 * @param teamReads - What the team picker reads an agent's teams through.
 */
export function connectionOwnerDepsFor(
  services: ConnectionOwnerServices,
  agentRequests: ConnectionOwnerDeps['agentRequests'],
  cloudRefusalCode: ConnectionOwnerDeps['cloudRefusalCode'],
  teamReads?: AllowanceTeamReadDeps
): ConnectionOwnerDeps {
  return {
    query: services.connectorOperatorQueries,
    lifecycle: services.connectorLifecycle,
    signIns: services.connectorSignIns,
    authentication: services.connectorAuthenticationFlows,
    reviews: services.connectorManagementReviews,
    reconciliation: services.connectorReconciliation,
    exclusions: services.connectorGrantExclusions,
    allowances: services.connectorAgentAllowances,
    usage: services.connectorAccess,
    narrowing: services.connectorAccessNarrowing,
    actions: services.connectorAppActions,
    agentApprovals: services.connectorAgentApprovals,
    cloudRefusalCode,
    ...(agentRequests && { agentRequests }),
    ...(teamReads && { teamReads }),
  };
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The owner's connection doors on `/api/connectors` (DOR-4978). */
    connectionOwnerDeps?: ConnectionOwnerDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
export function connectionOwnerDepsOf(deps: CapabilityDeps): ConnectionOwnerDeps {
  if (!deps.connectionOwnerDeps) throw new Error('Connection owner doors are unavailable.');
  return deps.connectionOwnerDeps;
}

/**
 * The owner the mount's bar resolved. The registry refuses the call before
 * the handler when there is none, so this never throws in practice.
 *
 * @param context - The handler's context.
 */
export function ownerOf(context: CapabilityHandlerContext): ConnectorOwnerAuthority {
  const owner = context.ownerAuthority;
  if (!owner) throw new CapabilityToolError({ code: PERSON_ONLY_CODE, error: PERSON_ONLY_MESSAGE });
  return owner;
}

/** An error class a door maps, with the family its codes are thrown under. */
export type RefusalFamilyOf = readonly [
  new (...args: never[]) => Error & { code: string },
  ConnectionRefusalFamily,
];

/**
 * A service refusal of a known family, or a refused managed-cloud call, as a
 * tool refusal with the hand routes' code and sentence, logging only its code;
 * or `undefined` for anything else.
 *
 * @param deps - The registry's deps, for the managed-cloud reader.
 * @param error - What the service threw.
 * @param families - The error classes this door maps, each with its family.
 */
export function knownConnectionRefusal(
  deps: CapabilityDeps,
  error: unknown,
  families: readonly RefusalFamilyOf[]
): CapabilityToolError | undefined {
  const refusal = (family: ConnectionRefusalFamily, code: string) => {
    logger.info('[connectors] a request was refused', { code });
    return new CapabilityToolError({ code: connectionToolCode(family, code), error: code });
  };
  for (const [type, family] of families) {
    if (error instanceof type) return refusal(family, error.code);
  }
  const cloud = connectionOwnerDepsOf(deps).cloudRefusalCode(error);
  return cloud === undefined ? undefined : refusal('CLOUD', cloud);
}

/**
 * A service refusal as a tool refusal with the hand routes' code and sentence.
 * Only the code is logged; anything unknown is answered as a generic failure,
 * as the hand routes did, and logs only the door and the error's class: a
 * connected service's error can hold other people's words, its `code` included.
 * A schema error is thrown on, so the mount answers it as the hand routes did
 * (`invalid_request`).
 *
 * @param deps - The registry's deps, for the managed-cloud reader.
 * @param id - The door's capability id, for the log.
 * @param error - What the service threw.
 */
export function connectionRefusal(deps: CapabilityDeps, id: string, error: unknown): never {
  if (error instanceof z.ZodError) throw error;
  if (error instanceof ConnectorLifecycleError) {
    logger.info('[connectors] a request was refused', { code: error.code });
    throw new CapabilityToolError({ code: lifecycleToolCode(error.code), error: error.code });
  }
  if (error instanceof ConnectorOperatorQueryError) {
    logger.info('[connectors] a request was refused', { code: error.code });
    throw new CapabilityToolError({ code: ownerQueryToolCode(error.code), error: error.code });
  }
  const known = knownConnectionRefusal(deps, error, [
    [ConnectorAuthenticationFlowError, 'SIGN_IN'],
  ]);
  if (known) throw known;
  logUnknownFailure({ id }, error);
  throw new CapabilityToolError({ code: 'CONNECTION_REQUEST_FAILED', error: 'failed' });
}

/** The bar every door declares, with the connections' own `owner_only` sentence. */
export const OWNER_BAR = {
  audience: 'person',
  callerBar: 'account-decision',
  ownerOnly: ACCOUNT_DECISION_OWNER_ONLY[0],
  precheck: 'connector-store',
} as const satisfies Partial<HttpSurface>;

/** Why these doors are closed to agents, for the catalog. */
export const PERSON_ONLY_NOTE =
  'the owner’s own connected accounts; agents use the connector tools';

/** The account a path names. */
export const ConnectionId = z.string().min(1).describe('The connected account’s id.');

/** `connectors.disconnect_impact`: what disconnecting one account would touch. */
const disconnectImpactCapability = defineCapability({
  id: 'connectors.disconnect_impact',
  title: 'See what disconnecting an account would touch',
  description:
    'How many agents, chats and notification choices use one connected account, so the owner ' +
    'sees what disconnecting it would end. Only the owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ connectionId: ConnectionId }),
  output: ConnectorDisconnectImpactSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/connectors/connections/{connectionId}/disconnect-impact',
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, { connectionId }, context) => {
    try {
      return connectionOwnerDepsOf(deps).query.disconnectImpact(ownerOf(context), connectionId);
    } catch (error) {
      connectionRefusal(deps, 'connectors.disconnect_impact', error);
    }
  },
});

/** `connectors.rename_connection`: give one account a new name. */
const renameConnectionCapability = defineCapability({
  id: 'connectors.rename_connection',
  title: 'Rename a connected account',
  description: 'Give one connected account a new name in DorkOS. Only the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: ConnectorConnectionPatchSchema.extend({ connectionId: ConnectionId }),
  output: ConnectorLifecycleResultSchema,
  surfaces: {
    http: { method: 'patch', path: '/api/connectors/connections/{connectionId}', ...OWNER_BAR },
  },
  invoke: async (deps, { connectionId, label }, context) => {
    try {
      return connectionOwnerDepsOf(deps).lifecycle.rename(ownerOf(context), connectionId, label);
    } catch (error) {
      connectionRefusal(deps, 'connectors.rename_connection', error);
    }
  },
});

/** `connectors.remove_connection`: take a disconnected account off the list. */
const removeConnectionCapability = defineCapability({
  id: 'connectors.remove_connection',
  title: 'Remove a disconnected account',
  description:
    'Take a disconnected account off the list, keeping its history. Only the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ connectionId: ConnectionId }).strict(),
  // Nothing: the route answers 204 with no body.
  output: z.unknown(),
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/connectors/connections/{connectionId}/listing',
      success: 204,
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, { connectionId }, context) => {
    try {
      connectionOwnerDepsOf(deps).lifecycle.remove(ownerOf(context), connectionId);
    } catch (error) {
      connectionRefusal(deps, 'connectors.remove_connection', error);
    }
  },
});

/** `connectors.get_sign_in`: where one sign-in to an app stands. */
const signInCapability = defineCapability({
  id: 'connectors.get_sign_in',
  title: 'Check a sign-in to an app',
  description:
    'Where one sign-in to an app stands: still waiting, connected, or ended. Only the owner of ' +
    'this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ flowId: z.string().min(1).describe('The sign-in’s id.') }),
  output: ConnectorAuthenticationFlowStateSchema,
  surfaces: {
    http: { method: 'get', path: '/api/connectors/authentication-flows/{flowId}', ...OWNER_BAR },
  },
  invoke: async (deps, { flowId }, context) => {
    try {
      return await connectionOwnerDepsOf(deps).authentication.poll(ownerOf(context), flowId);
    } catch (error) {
      connectionRefusal(deps, 'connectors.get_sign_in', error);
    }
  },
});

/** The owner's connection doors, served on `/api/connectors` by the mount. */
export const connectionOwnerDomain: CapabilityDomain = {
  name: 'connectors',
  assertDeps: connectionOwnerDepsOf,
  capabilities: [
    disconnectImpactCapability,
    renameConnectionCapability,
    removeConnectionCapability,
    signInCapability,
  ],
};

/**
 * A management refusal as the hand routes answered it; anything else is a
 * fault (a 500). A fault leaves here as a fixed sentence, with only the door
 * and the error's class logged. A service's own schema error is a fault too,
 * never a 400 naming its internal fields.
 *
 * @param deps - The registry's deps.
 * @param id - The door's capability id, for the log.
 * @param error - What the service threw.
 */
export function managementRefusal(deps: CapabilityDeps, id: string, error: unknown): never {
  if (error instanceof z.ZodError) throw new Error('A connection service failed a schema check.');
  const known = knownConnectionRefusal(deps, error, [
    [ConnectorAgentRequestError, 'AGENT_REQUEST'],
    [ConnectorSubscriptionError, 'SUBSCRIPTION'],
    [ConnectorManagementReviewError, 'REVIEW'],
    [ConnectorGrantExclusionError, 'EXCLUSION'],
    [ConnectorReconciliationError, 'RECONCILIATION'],
  ]);
  if (known) throw known;
  // A refusal passes: a door reads its owner inside the same `try` (`ownerOf`).
  throwUnknownFailure(id, error);
}

/**
 * The answer, held to its schema as the hand route held it; a mismatch is a fault, not a 400.
 *
 * @param schema - The answer's schema.
 * @param answer - What the service answered.
 */
export function heldTo<T>(schema: z.ZodType<T>, answer: unknown): T {
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new Error('A connection answer did not match its schema.');
  return parsed.data;
}
