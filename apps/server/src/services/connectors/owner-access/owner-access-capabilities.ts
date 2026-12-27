/**
 * The owner's doors over who may use a connected app, as capabilities the
 * mount serves on `/api/connectors` (DOR-4978):
 *
 * - `connectors.list_owner_access_changes`: `GET /api/connectors/access-changes`
 * - `connectors.get_owner_access_change`: `GET /api/connectors/access-changes/{changeId}`
 * - `connectors.get_writes_back`: `GET /api/connectors/connections/{connectionId}/writes-back`
 * - `connectors.list_mini_app_access`: `GET /api/connectors/mini-app-access`
 * - `connectors.revoke_mini_app_access`: `DELETE /api/connectors/mini-app-access/{approvalId}`
 * - `connectors.set_chat_connection`:
 *   `PUT /api/connectors/sessions/{sessionId}/connections/{connectionId}`
 *
 * Behind the account-decision bar like the other owner doors
 * (`resources/owner-capabilities.ts`), whose bar and refusals they share:
 * person-only, with no MCP surface, and the connector store's `503` first, as
 * the hand groups answered it. Each answers the codes and sentences its hand
 * route did (the deleted `routes/connector-access-changes.ts`,
 * `routes/connector-writes-back.ts`, the deleted `routes/connector-mini-app-access.ts`,
 * `routes/connector-resources.ts`).
 *
 * Taking back a mini app's yes and turning one app on or off for one chat
 * answered a network sign-in on the hand routes, behind the same bar, so each
 * declares `handler-rules` with no rule of its own
 * (`http/hand-routes/network-reach.baseline.json`). Undoing an agent's access
 * change is `connectors.reverse_access_change`
 * (`owner-requests/owner-request-capabilities.ts`); turning writes back on waits for
 * "Confirm it's you" on its own terms, so it stays a hand route.
 *
 * @module services/connectors/owner-access/owner-access-capabilities
 */
import { z } from 'zod';
import {
  ConnectorAccessChangeListQuerySchema,
  ConnectorAccessChangeListSchema,
  ConnectorAccessChangeSchema,
  ConnectorWritesBackSchema,
} from '@dorkos/shared/connector-exclusion-schemas';
import {
  ConnectorSessionAccessUpdateSchema,
  ConnectorSessionConnectionsSchema,
} from '@dorkos/shared/connector-resource-schemas';
import {
  MiniAppAccessListSchema,
  MiniAppAccessRevokeResponseSchema,
} from '@dorkos/shared/mini-app-access-schemas';

import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import type { AccessChangeReads } from '../access/access-change-ledger.js';
import {
  WritesBackConnectionNotFoundError,
  WritesBackUnsupportedAppError,
  type WritesBackStore,
} from '../access/writes-back-store.js';
import type { MiniAppAccess } from '../extensions/mini-app-access.js';
import {
  ConnectorSessionAccessError,
  type ConnectorSessionAccessService,
} from '../resources/session-access-service.js';
import {
  ConnectionId,
  OWNER_BAR,
  PERSON_ONLY_NOTE,
  connectionRefusal,
  ownerOf,
} from '../resources/owner-capabilities.js';
import { CONNECTION_GONE, type ConnectorProblem } from '../resources/owner-refusals.js';
import { orUnknownFailure, throwUnknownFailure } from '../unknown-failure.js';

/**
 * What the doors read: the same instances the hand routes held.
 *
 * @internal Exported for testing.
 */
export interface ConnectionAccessDeps {
  /** The owner's reads of the access-change ledger. */
  readonly ledger: AccessChangeReads;
  /** The writes-back switch, read only here. */
  readonly writesBack: Pick<WritesBackStore, 'readWritesBack'>;
  /** Mini apps' access, or `undefined` before the connection services are wired. */
  readonly miniAppAccess: () => Pick<MiniAppAccess, 'list' | 'revoke'> | undefined;
  /** The owner's per-chat app switch. */
  readonly sessionAccess: Pick<ConnectorSessionAccessService, 'setAccess'>;
  /** The audit trail's writer, for the rows that name what a change touched. */
  readonly audit: (input: RecordAuditInput) => void;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The owner's access doors on `/api/connectors` (DOR-4978). */
    connectionAccessDeps?: ConnectionAccessDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function accessDepsOf(deps: CapabilityDeps): ConnectionAccessDeps {
  if (!deps.connectionAccessDeps) throw new Error('Connection access doors are unavailable.');
  return deps.connectionAccessDeps;
}

/** The doors' tool codes, each with the hand route's problem code and sentence. */
export const CONNECTION_ACCESS_TOOL_REFUSALS: Readonly<Record<string, ConnectorProblem>> = {
  CONNECTION_ACCESS_CHANGE_NOT_FOUND: { code: 'not_found', detail: 'Nothing to show there.' },
  CONNECTION_WRITES_BACK_GONE: CONNECTION_GONE,
  CONNECTION_WRITES_BACK_NOT_SUPPORTED: {
    code: 'app_not_supported',
    detail: 'Agents always ask before writing to this app. Its changes reach other people.',
  },
  CONNECTION_MINI_APP_ACCESS_GONE: {
    code: 'not_found',
    detail: 'That mini app no longer has this access.',
  },
  CONNECTION_SESSION_ACCESS_OTHER_AGENT: {
    code: 'other_agent_chat',
    detail: 'This chat’s access is set for another agent, so it can’t change here.',
  },
};

/** Throw a tool refusal of {@link CONNECTION_ACCESS_TOOL_REFUSALS}. */
function refuse(code: keyof typeof CONNECTION_ACCESS_TOOL_REFUSALS & string): never {
  throw new CapabilityToolError({ code, error: code });
}

/** `connectors.list_owner_access_changes`: what agents took away, a page at a time. */
const listAccessChangesCapability = defineCapability({
  id: 'connectors.list_owner_access_changes',
  title: 'See what agents took away from connected apps',
  description:
    'The access agents gave up in the owner’s connected apps, with each agent’s reason, newest ' +
    'first, a page at a time: pass `nextCursor` back as `cursor` for the next. Narrow it to one ' +
    'account (`connectionId`) or one agent (`agentId`). Only the owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: ConnectorAccessChangeListQuerySchema,
  output: ConnectorAccessChangeListSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/connectors/access-changes',
      stability: 'stable',
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, query, context) =>
    orUnknownFailure('connectors.list_owner_access_changes', () =>
      ConnectorAccessChangeListSchema.parse(
        accessDepsOf(deps).ledger.page(ownerOf(context), query, invalidCursor)
      )
    ),
});

/** `connectors.get_owner_access_change`: one change, with the agent's reason. */
const getAccessChangeCapability = defineCapability({
  id: 'connectors.get_owner_access_change',
  title: 'See one access change an agent made',
  description:
    'One access change an agent made in a connected app, with its reason, for the Needs-you ' +
    'item. Only the owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ changeId: z.string().min(1).describe('The change’s id.') }),
  output: ConnectorAccessChangeSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/connectors/access-changes/{changeId}',
      stability: 'stable',
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, { changeId }, context) => {
    const change = await orUnknownFailure('connectors.get_owner_access_change', () =>
      accessDepsOf(deps).ledger.find(ownerOf(context), changeId)
    );
    if (!change) refuse('CONNECTION_ACCESS_CHANGE_NOT_FOUND');
    return ConnectorAccessChangeSchema.parse(change);
  },
});

/** `connectors.get_writes_back`: whether a read-only agent may write back to one app unasked. */
const getWritesBackCapability = defineCapability({
  id: 'connectors.get_writes_back',
  title: 'See whether agents write back to an app without asking',
  description:
    'Whether an agent whose turn read only this connected app may write back to it without ' +
    'asking, and whether the app is offered the choice at all. Only the owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ connectionId: ConnectionId }),
  output: ConnectorWritesBackSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/connectors/connections/{connectionId}/writes-back',
      stability: 'stable',
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, { connectionId }, context) => {
    try {
      return ConnectorWritesBackSchema.parse(
        accessDepsOf(deps).writesBack.readWritesBack(ownerOf(context), connectionId)
      );
    } catch (error) {
      if (error instanceof WritesBackConnectionNotFoundError) refuse('CONNECTION_WRITES_BACK_GONE');
      if (error instanceof WritesBackUnsupportedAppError) {
        refuse('CONNECTION_WRITES_BACK_NOT_SUPPORTED');
      }
      throwUnknownFailure('connectors.get_writes_back', error);
    }
  },
});

/** `connectors.list_mini_app_access`: what mini apps wait to read, and every yes. */
const listMiniAppAccessCapability = defineCapability({
  id: 'connectors.list_mini_app_access',
  title: 'See what mini apps may read in connected apps',
  description:
    'Each connected app a mini app declares and may not read yet (new, files changed or reads ' +
    'changed), and each yes a person gave, with the account. A yes is given on its own page ' +
    'outside the app, never here. Only the owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({}),
  output: MiniAppAccessListSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/connectors/mini-app-access',
      stability: 'stable',
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, _input, context) => {
    ownerOf(context);
    return orUnknownFailure(
      'connectors.list_mini_app_access',
      () => accessDepsOf(deps).miniAppAccess()?.list() ?? { waiting: [], allowed: [] }
    );
  },
});

/** `connectors.revoke_mini_app_access`: take back one yes a mini app holds. */
const revokeMiniAppAccessCapability = defineCapability({
  id: 'connectors.revoke_mini_app_access',
  title: 'Take back a mini app’s access to a connected app',
  description:
    'Take back one yes and its grants, unless another live yes of the same mini app still ' +
    'covers that account. The mini app’s next read is refused. Only the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ approvalId: z.string().min(1).describe('The yes to take back.') }),
  output: MiniAppAccessRevokeResponseSchema,
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/connectors/mini-app-access/{approvalId}',
      stability: 'stable',
      ...OWNER_BAR,
    },
  },
  network: 'handler-rules',
  httpErrors: { 404: { description: '`not_found`: no live yes under that id.' } },
  invoke: async (deps, { approvalId }, context) => {
    ownerOf(context);
    const doors = accessDepsOf(deps);
    const revoked = await orUnknownFailure('connectors.revoke_mini_app_access', () =>
      doors.miniAppAccess()?.revoke(approvalId)
    );
    if (!revoked) refuse('CONNECTION_MINI_APP_ACCESS_GONE');
    // The call's own row names only the capability; this one names the yes taken back.
    doors.audit({
      action: 'connectors.revoke_mini_app_access',
      operation: 'remove',
      target: { type: 'mini-app-access', id: approvalId },
      outcome: 'ok',
      summary: 'Took back a mini app’s access to a connected app',
    });
    return { status: 'revoked' as const, approvalId };
  },
});

/** `connectors.set_chat_connection`: turn one app on or off for one chat's agent. */
const setChatConnectionCapability = defineCapability({
  id: 'connectors.set_chat_connection',
  title: 'Turn one app on or off for one chat',
  description:
    'Off hides the app from the chat’s agent in this chat alone. On only undoes Off: the chat ' +
    'gets back the access it had, never more. Only apps the agent was given account-wide can be ' +
    'switched. Only the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: ConnectorSessionAccessUpdateSchema.extend({
    sessionId: z.string().min(1).describe('The chat.'),
    connectionId: ConnectionId,
  }),
  output: ConnectorSessionConnectionsSchema,
  surfaces: {
    http: {
      method: 'put',
      path: '/api/connectors/sessions/{sessionId}/connections/{connectionId}',
      stability: 'stable',
      ...OWNER_BAR,
    },
  },
  network: 'handler-rules',
  httpErrors: {
    404: { description: 'The chat is gone, or the agent was not given that app account-wide.' },
    409: {
      description:
        '`other_agent_chat`: turning it on would drop a limit the owner set on this chat for ' +
        'another agent.',
    },
  },
  invoke: async (deps, { sessionId, connectionId, on }, context) => {
    const doors = accessDepsOf(deps);
    try {
      const switched = await doors.sessionAccess.setAccess(
        ownerOf(context),
        sessionId,
        connectionId,
        { on }
      );
      // The call's own row names only the capability; this one names the chat, app and switch.
      doors.audit({
        action: 'connectors.set_chat_connection',
        operation: 'modify',
        target: { type: 'connection', id: connectionId },
        outcome: 'ok',
        change: [
          { field: 'chat', after: sessionId },
          { field: 'on', after: on },
        ],
        summary: on ? 'Turned an app on for one chat' : 'Turned an app off for one chat',
      });
      return switched;
    } catch (error) {
      if (error instanceof ConnectorSessionAccessError) {
        refuse('CONNECTION_SESSION_ACCESS_OTHER_AGENT');
      }
      connectionRefusal(deps, 'connectors.set_chat_connection', error);
    }
  },
});

/** The owner's access doors, served on `/api/connectors` by the mount. */
export const connectionAccessDomain: CapabilityDomain = {
  name: 'connectors',
  assertDeps: accessDepsOf,
  capabilities: [
    listAccessChangesCapability,
    getAccessChangeCapability,
    getWritesBackCapability,
    listMiniAppAccessCapability,
    revokeMiniAppAccessCapability,
    setChatConnectionCapability,
  ],
};
