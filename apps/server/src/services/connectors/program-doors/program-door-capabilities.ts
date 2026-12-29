/**
 * A program's own reads of the connected apps, by its API key, which the capability mount serves
 * on `/api/connectors`: the accounts one agent may use, the actions on one of them, the
 * notifications it may receive, how it used them, and how a change the program asked for stands.
 *
 * **Behind the `connector-program` bar, every door** (`http.callerBar: 'connector-program'`,
 * `lib/http/connector-program-bar.ts`): the check the hand route for running an action runs, on the REST path and on `/invoke` alike. No person, agent or browser
 * session passes, and there is no MCP tool: an agent has its own tools for each. The handler reads
 * the program the bar resolved from `context.connectorProgram`, never from the input. Each answers
 * the connector store's `503` first (`http.precheck: 'connector-store'`).
 *
 * Asking for an account change, which the owner may do too, has a bar of its own
 * (`review-request-capability.ts`). Running an action (`POST /executions`, `/cli/executions`)
 * stays a hand route (`routes/connector-execution.ts`).
 *
 * @module services/connectors/program-doors/program-door-capabilities
 */
import { z } from 'zod';
import type { ConnectorProgramDoor, HttpSurface } from '@dorkos/shared/capabilities';
import {
  ConnectorAccessibleConnectionsPageSchema,
  ConnectorAccessibleOperationsPageSchema,
  ConnectorAccessibleQuerySchema,
} from '@dorkos/shared/connector-accessible-schemas';
import {
  ConnectorAgentEventSubscriptionPageSchema,
  ConnectorAgentEventSubscriptionQuerySchema,
} from '@dorkos/shared/connector-event-schemas';
import {
  ConnectorProgramReviewStatusSchema,
  ConnectorUsagePageSchema,
} from '@dorkos/shared/connector-schemas';

import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  ownRefusals,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { UNEXPECTED_FAILURE } from '../../../lib/http/unexpected-failure.js';
import { logUnknownFailure } from '../unknown-failure.js';
import { assertPageCursor, pageInOwnOrder } from '../../../lib/paging/keyset-page.js';
import { ConnectorEventAccessError } from '../events/access-query-service.js';
import { ConnectorAccessQueryError } from '../execution/access-query-service.js';
import { ConnectorManagementReviewError } from '../management-review-service.js';
import {
  ConnectionId,
  connectionOwnerDepsOf,
  knownConnectionRefusal,
  type RefusalFamilyOf,
} from '../resources/owner-capabilities.js';
import { requestReviewCapability } from './review-request-capability.js';

/** Why these doors are closed to agents, for the catalog. */
const PROGRAM_ONLY_NOTE = 'a program’s own reads, by its API key; agents use the connector tools';

/** What a failure nobody expected answers. */
const refusals = ownRefusals(UNEXPECTED_FAILURE);

/** What every door shares: its bar and precheck, and that its answer is a stable one. */
const programDoor = (door: ConnectorProgramDoor) =>
  ({
    callerBar: 'connector-program',
    connectorProgramDoor: door,
    precheck: 'connector-store',
    stability: 'stable',
  }) as const satisfies Partial<HttpSurface>;

/**
 * The program an `access` door's bar resolved. The registry refuses the call before the handler
 * when there is none, so this never throws in practice.
 */
function principalOf(context: CapabilityHandlerContext) {
  const program = context.connectorProgram;
  if (program?.door !== 'access') throw new Error('No program was resolved for this call.');
  return program.principal;
}

/** The program a `review` door's bar resolved, as {@link principalOf}. */
function requesterOf(context: CapabilityHandlerContext) {
  const program = context.connectorProgram;
  if (program?.door !== 'review') throw new Error('No program was resolved for this call.');
  return program.requester;
}

/**
 * Throw a read's failure as its refusal: a service's own code with the connection doors' sentence,
 * and anything unexpected as the server's own `500`, logged by its class alone.
 *
 * @param deps - The registry's deps, for the managed-cloud reader.
 * @param id - The capability, for the log.
 * @param error - What was thrown.
 * @param families - The service errors this door knows.
 */
function refuseRead(
  deps: CapabilityDeps,
  id: string,
  error: unknown,
  families: readonly RefusalFamilyOf[]
): never {
  // A cursor this list did not give, refused before the list was read.
  if (error instanceof CapabilityToolError) throw error;
  const known = knownConnectionRefusal(deps, error, families);
  if (known) throw known;
  logUnknownFailure({ id }, error);
  throw refusals.refuse('UNEXPECTED_FAILURE');
}

/** {@link refuseRead} for the reads of what an agent may use; a schema failure stays a `400`. */
function refuseAccess(deps: CapabilityDeps, id: string, error: unknown): never {
  if (error instanceof z.ZodError) throw error;
  return refuseRead(deps, id, error, [
    [ConnectorEventAccessError, 'EVENT_ACCESS'],
    [ConnectorAccessQueryError, 'USAGE'],
  ]);
}

const PAGING =
  'A page at a time: pass `nextCursor` back as `cursor` for the next. A cursor works only for ' +
  'the agent (and account) it was given for.';

const KEY_ONLY = 'Takes a personal API key only.';

/** `connectors.list_accessible_connections`: the accounts one agent may use. */
const accessibleConnectionsCapability = defineCapability({
  id: 'connectors.list_accessible_connections',
  title: 'List connections accessible to one owned agent',
  description:
    `By account name, then id. ${PAGING} An account granted, removed or renamed while paging ` +
    `can repeat or be missed; drop repeats by \`connectionId\`. ${KEY_ONLY}`,
  tier: 'observe',
  area: null,
  areaNote: PROGRAM_ONLY_NOTE,
  input: ConnectorAccessibleQuerySchema,
  output: ConnectorAccessibleConnectionsPageSchema,
  httpErrors: refusals.httpErrors,
  surfaces: {
    http: { method: 'get', path: '/api/connectors/accessible', ...programDoor('access') },
  },
  invoke: async (deps, query, context) => {
    const { owner } = principalOf(context).claims;
    const { agentId } = query;
    // Bound to the agent, so another agent's cursor is refused, before the list is read.
    const list = JSON.stringify(['accessible', agentId]);
    try {
      assertPageCursor(list, query.cursor, invalidCursor);
      const all = await connectionOwnerDepsOf(deps).usage.listConnections(owner, agentId);
      const idOf = (row: (typeof all.connections)[number]) => row.connectionId;
      const page = pageInOwnOrder(list, all.connections, idOf, query, invalidCursor);
      return { connections: page.items, nextCursor: page.nextCursor };
    } catch (error) {
      return refuseAccess(deps, 'connectors.list_accessible_connections', error);
    }
  },
});

/** `connectors.list_accessible_operations`: the actions one agent may run on one account. */
const accessibleOperationsCapability = defineCapability({
  id: 'connectors.list_accessible_operations',
  title: 'List the actions one agent may run on one account',
  description:
    `By operation slug, then revision id. ${PAGING} An operation granted or taken back while ` +
    `paging can repeat or be missed; drop repeats by \`operationRevisionId\`. ${KEY_ONLY}`,
  tier: 'observe',
  area: null,
  areaNote: PROGRAM_ONLY_NOTE,
  input: ConnectorAccessibleQuerySchema.extend({ connectionId: ConnectionId }),
  output: ConnectorAccessibleOperationsPageSchema,
  httpErrors: refusals.httpErrors,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/connectors/accessible/{connectionId}/operations',
      ...programDoor('access'),
    },
  },
  invoke: async (deps, { connectionId, ...query }, context) => {
    const { owner } = principalOf(context).claims;
    const { agentId } = query;
    // Bound to the agent and the account, so another list's cursor is refused.
    const list = JSON.stringify(['accessible-operations', agentId, connectionId]);
    try {
      assertPageCursor(list, query.cursor, invalidCursor);
      const reads = connectionOwnerDepsOf(deps).usage;
      const all = await reads.listOperations(owner, agentId, connectionId);
      const idOf = (row: (typeof all.operations)[number]) => row.operationRevisionId;
      const page = pageInOwnOrder(list, all.operations, idOf, query, invalidCursor);
      return {
        connectionId: all.connectionId,
        operations: page.items,
        nextCursor: page.nextCursor,
      };
    } catch (error) {
      return refuseAccess(deps, 'connectors.list_accessible_operations', error);
    }
  },
});

/** `connectors.list_accessible_subscriptions`: the notifications one agent may receive. */
const accessibleSubscriptionsCapability = defineCapability({
  id: 'connectors.list_accessible_subscriptions',
  title: 'List notifications one agent is allowed to receive',
  description:
    'The notifications one agent was approved to receive, a page at a time. A grant to run an ' +
    'app’s actions does not imply receive access. No event content or private service ' +
    `references are returned. ${KEY_ONLY}`,
  tier: 'observe',
  area: null,
  areaNote: PROGRAM_ONLY_NOTE,
  input: ConnectorAgentEventSubscriptionQuerySchema,
  output: ConnectorAgentEventSubscriptionPageSchema,
  httpErrors: refusals.httpErrors,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/connectors/accessible/subscriptions',
      ...programDoor('access'),
    },
  },
  invoke: async (deps, query, context) => {
    const principal = principalOf(context);
    try {
      const reads = connectionOwnerDepsOf(deps).eventAccess;
      if (!reads) throw new Error('Notification access reads are unavailable.');
      // The service rechecks the key around each await, so it takes the principal itself.
      return await reads.listSubscriptions(principal, query);
    } catch (error) {
      return refuseAccess(deps, 'connectors.list_accessible_subscriptions', error);
    }
  },
});

/** `connectors.list_agent_usage`: how one agent used the connected apps. */
const agentUsageCapability = defineCapability({
  id: 'connectors.list_agent_usage',
  title: 'List how one agent used the connected apps',
  description:
    'Every action one agent ran in a connected app, newest first, a page at a time: from where, ' +
    `and how it ended. ${KEY_ONLY}`,
  tier: 'observe',
  area: null,
  areaNote: PROGRAM_ONLY_NOTE,
  input: z
    .object({
      agentId: z.string().min(1).describe('The agent.'),
      cursor: z.string().min(1).optional().describe('Where the last page ended.'),
      limit: z.coerce.number().int().min(1).max(100).optional().describe('How many to return.'),
    })
    .strict(),
  output: ConnectorUsagePageSchema,
  httpErrors: refusals.httpErrors,
  surfaces: {
    http: { method: 'get', path: '/api/connectors/usage/agent', ...programDoor('access') },
  },
  invoke: async (deps, query, context) => {
    const { owner } = principalOf(context).claims;
    try {
      return await connectionOwnerDepsOf(deps).usage.listAgentUsage(owner, query.agentId, query);
    } catch (error) {
      return refuseAccess(deps, 'connectors.list_agent_usage', error);
    }
  },
});

/** `connectors.get_program_review`: how a change this program asked for stands. */
const programReviewCapability = defineCapability({
  id: 'connectors.get_program_review',
  title: 'Read requester-safe status for one program review',
  description:
    'How one account change this program asked for stands: waiting, answered or expired, and ' +
    `where the owner reviews it. Only the API key that asked can read it. ${KEY_ONLY}`,
  tier: 'observe',
  area: null,
  areaNote: PROGRAM_ONLY_NOTE,
  input: z.object({
    reviewRequestId: z.string().min(1).describe('The requested change’s id.'),
  }),
  output: ConnectorProgramReviewStatusSchema,
  httpErrors: refusals.httpErrors,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/connectors/program/reviews/{reviewRequestId}',
      ...programDoor('review'),
    },
  },
  invoke: async (deps, { reviewRequestId }, context) => {
    const requester = requesterOf(context);
    try {
      return connectionOwnerDepsOf(deps).reviews.getProgramStatus(requester, reviewRequestId);
    } catch (error) {
      return refuseRead(deps, 'connectors.get_program_review', error, [
        [ConnectorManagementReviewError, 'REVIEW'],
      ]);
    }
  },
});

/** A program's own reads and its requests, served on `/api/connectors` by the mount. */
export const connectionProgramDomain: CapabilityDomain = {
  name: 'connectors',
  assertDeps: connectionOwnerDepsOf,
  capabilities: [
    accessibleConnectionsCapability,
    accessibleOperationsCapability,
    accessibleSubscriptionsCapability,
    agentUsageCapability,
    programReviewCapability,
    requestReviewCapability,
  ],
};
