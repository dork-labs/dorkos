/**
 * The owner's doors over agents' requests for an app, a preview of who may use
 * what, Undo of an agent's access change, and what an app lets agents do, as
 * capabilities the mount serves on `/api/connectors` (ADR 261123-170830,
 * DOR-4978):
 *
 * - `connectors.list_agent_requests`: `GET /api/connectors/agent-requests`
 * - `connectors.get_agent_request`: `GET /api/connectors/agent-requests/{requestId}`
 * - `connectors.preview_reconciliation`: `POST /api/connectors/reconciliation/previews`
 * - `connectors.reverse_access_change`: `POST /api/connectors/access-changes/{changeId}/reversal`
 * - `connectors.list_app_actions`: `GET /api/connectors/apps/{toolkit}/actions`
 *
 * Behind the account-decision bar like the other owner doors
 * (`resources/owner-capabilities.ts`), whose deps, bar and refusals they share:
 * person-only, with no MCP surface, and the connector store's `503` first.
 * Each answers the codes and sentences its hand route did
 * (`routes/connector-management.ts`, the deleted `routes/connector-access-changes.ts`,
 * `routes/connector-resources.ts`).
 *
 * Undo gives an agent back the access it gave up, so it waits for the owner to
 * confirm it's them behind the `front-door` confirm-first hold, binding what its
 * hand route bound (DOR-4355). A preview stops when its client goes away, as
 * its hand route did (`FOLLOWS_CLIENT` in `routes/capability-dispatch.ts`).
 *
 * @module services/connectors/owner-requests/owner-request-capabilities
 */
import { z } from 'zod';
import { PageQuerySchema } from '@dorkos/shared/paging';
import {
  ConnectorAgentRequestStatusSchema,
  ConnectorReconciliationPreviewRequestSchema,
  ConnectorReconciliationPreviewSchema,
  type ConnectorAgentRequestItem,
} from '@dorkos/shared/connector-schemas';
import {
  ConnectorAgentApprovalSchema,
  ConnectorAccessChangeUndoSchema,
} from '@dorkos/shared/connector-exclusion-schemas';
import {
  ConnectorAppActionsQuerySchema,
  ConnectorAppActionsSchema,
} from '@dorkos/shared/connector-resource-schemas';

import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { keysetPage } from '../../../lib/paging/keyset-page.js';
import { AccessNarrowingError } from '../access/access-narrowing.js';
import { ConnectorAppActionsError } from '../resources/app-actions-service.js';
import {
  OWNER_BAR,
  PERSON_ONLY_NOTE,
  connectionOwnerDepsOf,
  connectionRefusal,
  heldTo,
  knownConnectionRefusal,
  managementRefusal,
  ownerOf,
} from '../resources/owner-capabilities.js';
import { AGENT_REQUESTS_OFF_TOOL_CODE, connectionToolCode } from '../resources/owner-refusals.js';
import { orUnknownFailure, throwUnknownFailure } from '../unknown-failure.js';

/** What the owner reads beside the agent's own view of a request. */
const OWNER_FIELDS = {
  agent: z.object({ id: z.string().min(1), displayName: z.string().min(1) }).strict(),
  sessionId: z.string().min(1).describe('The chat whose turn asked.'),
  roomId: z
    .string()
    .min(1)
    .optional()
    .describe('The room whose turn asked, when a room’s agent asked.'),
  approvedBy: ConnectorAgentApprovalSchema.optional().describe(
    'Another agent that approved it for reading, when one did.'
  ),
};

const [firstStatus, ...otherStatuses] = ConnectorAgentRequestStatusSchema.options.map((variant) =>
  variant.extend(OWNER_FIELDS)
);

/**
 * One agent's request, as its owner reads it: one shape per `status`. The
 * contract's own item joins its status union to the owner's fields with an
 * intersection of two closed objects, which no answer could satisfy as JSON
 * Schema, and it leaves out `approvedBy`, which this app adds.
 */
const AgentRequestOwnerItemSchema = z
  .discriminatedUnion('status', [firstStatus!, ...otherStatuses])
  .openapi('ConnectorAgentRequestOwnerItem');

/** Agents' requests, or the refusal their hand routes answered while agent identity is off. */
function agentRequestsOf(deps: CapabilityDeps) {
  const requests = connectionOwnerDepsOf(deps).agentRequests;
  if (!requests) {
    throw new CapabilityToolError({ code: AGENT_REQUESTS_OFF_TOOL_CODE, error: 'unavailable' });
  }
  return requests;
}

/**
 * An owner's request item, with who approved it when another agent did: read by
 * the request's own id, so a card never depends on a window of recent ledger rows
 * (Security M1 on #3575).
 */
function withApproval(deps: CapabilityDeps, item: ConnectorAgentRequestItem) {
  return { ...item, ...connectionOwnerDepsOf(deps).agentApprovals?.(item.requestId) };
}

/** `connectors.list_agent_requests`: agents' requests for an app, a page at a time. */
const listAgentRequestsCapability = defineCapability({
  id: 'connectors.list_agent_requests',
  title: 'See agents’ requests for an app',
  description:
    'Agents’ requests for a connected app, newest first, a page at a time: pass `nextCursor` ' +
    'back as `cursor` for the next. `state` keeps the ones still waiting (`pending`) or the ' +
    'ones settled (`resolved`); `sessionId` keeps one chat’s. One answered while paging with ' +
    '`state` can repeat or be missed. Only the owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: PageQuerySchema.extend({
    state: z
      .enum(['pending', 'resolved'])
      .optional()
      .describe('Only waiting (`pending`) or only settled (`resolved`) ones; both when left out.'),
    sessionId: z.string().min(1).optional().describe('Only this chat’s requests.'),
  }).strict(),
  output: z.object({
    requests: z.array(AgentRequestOwnerItemSchema),
    nextCursor: z.string().nullable(),
  }),
  surfaces: {
    http: {
      method: 'get',
      path: '/api/connectors/agent-requests',
      stability: 'stable',
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, { state, sessionId, ...query }, context) => {
    const owner = ownerOf(context);
    const requests = agentRequestsOf(deps);
    let all: ConnectorAgentRequestItem[] = [];
    try {
      all = requests.listForOwner(owner, state, sessionId);
    } catch (error) {
      managementRefusal(deps, 'connectors.list_agent_requests', error);
    }
    const page = keysetPage(
      `agent-requests:${state ?? 'all'}:${sessionId ?? ''}`,
      all,
      (row) => [row.createdAt, row.requestId],
      query,
      invalidCursor
    );
    return orUnknownFailure('connectors.list_agent_requests', () => ({
      requests: page.items.map((item) => withApproval(deps, item)),
      nextCursor: page.nextCursor,
    }));
  },
});

/** `connectors.get_agent_request`: one agent's request for an app. */
const getAgentRequestCapability = defineCapability({
  id: 'connectors.get_agent_request',
  title: 'See one agent’s request for an app',
  description:
    'One agent’s request for a connected app and where it stands. A `granted` request also ' +
    'names the account and what access it got; one that ran out reads `expired`. Only the ' +
    'owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ requestId: z.string().min(1).describe('The agent’s request.') }),
  output: AgentRequestOwnerItemSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/connectors/agent-requests/{requestId}',
      stability: 'stable',
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, { requestId }, context) => {
    const owner = ownerOf(context);
    const requests = agentRequestsOf(deps);
    try {
      return withApproval(deps, requests.getForOwner(owner, requestId));
    } catch (error) {
      managementRefusal(deps, 'connectors.get_agent_request', error);
    }
  },
});

/** `connectors.preview_reconciliation`: what an account's access looks like, ready to change. */
const previewReconciliationCapability = defineCapability({
  id: 'connectors.preview_reconciliation',
  title: 'Preview who may use a connected account',
  description:
    'A snapshot of one connected account: every action it offers, every agent, and what each ' +
    'may do now, for the owner to change and save. Changes nothing. Only the owner of this ' +
    'DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: ConnectorReconciliationPreviewRequestSchema,
  output: ConnectorReconciliationPreviewSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/connectors/reconciliation/previews',
      stability: 'stable',
      success: 201,
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, input, context) => {
    const owner = ownerOf(context);
    try {
      return await connectionOwnerDepsOf(deps).reconciliation.preview(
        owner,
        input,
        context.signal ?? new AbortController().signal
      );
    } catch (error) {
      managementRefusal(deps, 'connectors.preview_reconciliation', error);
    }
  },
});

/** `connectors.reverse_access_change`: give an agent back the access it gave up. */
const reverseAccessChangeCapability = defineCapability({
  id: 'connectors.reverse_access_change',
  title: 'Undo an agent’s change to an agent’s access',
  description:
    'Put back the access an agent’s change took away, including letting an agent back into a ' +
    'share. Refused when access changed since, so a later choice is never overwritten. Waits ' +
    'for the owner to confirm it’s them. Only the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ changeId: z.string().min(1).describe('The agent’s access change.') }),
  output: ConnectorAccessChangeUndoSchema,
  confirmFirst: {
    bar: 'front-door',
    kind: 'connection.grant',
    subject: 'connected apps',
    sheet: (_deps, { changeId }) => ({
      target: changeId,
      reason: 'Give an agent back the access it gave up.',
      bound: { op: 'undo-access-change', changeId },
    }),
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/connectors/access-changes/{changeId}/reversal',
      stability: 'stable',
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, { changeId }, context) => {
    const owner = ownerOf(context);
    let undone: { undoId: string };
    try {
      undone = await connectionOwnerDepsOf(deps).narrowing.undo(owner, changeId);
    } catch (error) {
      const known = knownConnectionRefusal(deps, error, [[AccessNarrowingError, 'NARROWING']]);
      throwUnknownFailure('connectors.reverse_access_change', known ?? error);
    }
    return heldTo(ConnectorAccessChangeUndoSchema, { changeId, undoId: undone.undoId });
  },
});

/** `connectors.list_app_actions`: what an app lets agents do through one configured way. */
const listAppActionsCapability = defineCapability({
  id: 'connectors.list_app_actions',
  title: 'See what an app lets agents do',
  description:
    'Every action an app offers at one exact service version, each with the safety class the ' +
    'access review stores and running it enforces. Kept for 24 hours and served at once while ' +
    'it refreshes. A way that can’t list trusted actions answers `unlisted`; a list that ' +
    'stopped part way says `complete: false`. Only the owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: ConnectorAppActionsQuerySchema.extend({
    toolkit: z.string().min(1).max(200).describe('The app, e.g. `gmail`.'),
  }).strict(),
  output: ConnectorAppActionsSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/connectors/apps/{toolkit}/actions',
      stability: 'stable',
      noStore: true,
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, { toolkit, providerInstanceId }, context) => {
    const owner = ownerOf(context);
    try {
      return await connectionOwnerDepsOf(deps).actions.list(owner, { providerInstanceId, toolkit });
    } catch (error) {
      // A listing the managed cloud refused says which refusal; a real outage keeps its own 502.
      if (error instanceof ConnectorAppActionsError && error.code === 'actions_unavailable') {
        const cloud = connectionOwnerDepsOf(deps).cloudRefusalCode(error.cause);
        if (cloud !== undefined) {
          throw new CapabilityToolError({ code: connectionToolCode('CLOUD', cloud), error: cloud });
        }
      }
      const known = knownConnectionRefusal(deps, error, [
        [ConnectorAppActionsError, 'APP_ACTIONS'],
      ]);
      if (known) throw known;
      connectionRefusal(deps, 'connectors.list_app_actions', error);
    }
  },
});

/** The owner's request, preview, Undo and app-action doors, served on `/api/connectors`. */
export const connectionRequestDomain: CapabilityDomain = {
  name: 'connectors',
  assertDeps: connectionOwnerDepsOf,
  capabilities: [
    listAgentRequestsCapability,
    getAgentRequestCapability,
    previewReconciliationCapability,
    reverseAccessChangeCapability,
    listAppActionsCapability,
  ],
};
