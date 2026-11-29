/**
 * The owner's account doors the capability mount serves on `/api/connectors`
 * (ADR 261123-170830, DOR-4978): the owner's list of connected accounts, one
 * account, disconnecting one, pausing one, and previewing who may use what.
 *
 * Behind the account-decision bar like the other owner doors
 * (`resources/owner-capabilities.ts`), whose deps, bar and refusals they share:
 * person-only, with no MCP surface, and the connector store's `503` first.
 * Each follows the client going away through `context.signal`, as its hand
 * route did, and answers the codes and sentences its hand route did
 * (`routes/connector-resources.ts`, `routes/connector-management.ts`).
 *
 * Turning an account back on waits for "Confirm it's you", so it stays a hand
 * route beside reconnecting; pausing only takes access away and answers at once.
 *
 * @module services/connectors/owner-accounts/owner-account-capabilities
 */
import { z } from 'zod';
import { PageQuerySchema } from '@dorkos/shared/paging';
import {
  ConnectorConnectionDetailSchema,
  ConnectorConnectionListResourceSchema,
  ConnectorLifecycleResultSchema,
} from '@dorkos/shared/connector-resource-schemas';
import {
  ConnectorReconciliationPreviewRequestSchema,
  ConnectorReconciliationPreviewSchema,
} from '@dorkos/shared/connector-schemas';

import {
  defineCapability,
  invalidCursor,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { assertPageCursor, keysetPage } from '../../../lib/paging/keyset-page.js';
import {
  ConnectionId,
  OWNER_BAR,
  PERSON_ONLY_NOTE,
  connectionOwnerDepsOf,
  connectionRefusal,
  ownerOf,
} from '../resources/owner-capabilities.js';
import { managementRefusal } from '../resources/owner-management-capabilities.js';

/** The live request's signal, or one that never fires when there is none. */
function signalOf(context: CapabilityHandlerContext): AbortSignal {
  return context.signal ?? new AbortController().signal;
}

/** `connectors.list_connections`: the owner's connected accounts, a page at a time. */
export const listConnectionsCapability = defineCapability({
  id: 'connectors.list_connections',
  title: 'See your connected accounts',
  description:
    'The owner’s connected accounts, newest connected first, a page at a time: pass ' +
    '`nextCursor` back as `cursor` for the next. An account connected or removed while paging ' +
    'can repeat or be missed. Only the owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: PageQuerySchema,
  output: ConnectorConnectionListResourceSchema,
  surfaces: { http: { method: 'get', path: '/api/connectors/connections', ...OWNER_BAR } },
  invoke: async (deps, query, context) => {
    const owner = ownerOf(context);
    const doors = connectionOwnerDepsOf(deps);
    // A bad cursor is refused before the sign-in check and the list are paid for.
    assertPageCursor('connections', query.cursor, invalidCursor);
    let all: Awaited<ReturnType<typeof doors.query.listConnections>> = [];
    try {
      await doors.signIns.refreshOnDemand();
      all = await doors.query.listConnections(owner, signalOf(context));
    } catch (error) {
      connectionRefusal(deps, error);
    }
    const ages = doors.query.createdAtOf(all.map((row) => row.connectionId));
    const page = keysetPage(
      'connections',
      all,
      (row) => [ages.get(row.connectionId) ?? '', row.connectionId],
      query,
      invalidCursor
    );
    return { connections: page.items, nextCursor: page.nextCursor };
  },
});

/** `connectors.get_connection`: one connected account and who may use it. */
export const getConnectionCapability = defineCapability({
  id: 'connectors.get_connection',
  title: 'See a connected account',
  description:
    'One connected account: its app, how it is reached, which agents may use which actions, ' +
    'and its notifications. Only the owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ connectionId: ConnectionId }),
  output: ConnectorConnectionDetailSchema,
  surfaces: {
    http: { method: 'get', path: '/api/connectors/connections/{connectionId}', ...OWNER_BAR },
  },
  invoke: async (deps, { connectionId }, context) => {
    const owner = ownerOf(context);
    const doors = connectionOwnerDepsOf(deps);
    try {
      await doors.signIns.refreshOnDemand();
      return await doors.query.getConnection(owner, connectionId, signalOf(context));
    } catch (error) {
      connectionRefusal(deps, error);
    }
  },
});

/** `connectors.disconnect_connection`: end one account's access. */
export const disconnectConnectionCapability = defineCapability({
  id: 'connectors.disconnect_connection',
  title: 'Disconnect an account',
  description:
    'Disconnect one connected account: no agent can use it from now on, before the app’s own ' +
    'cleanup is awaited. Only the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ connectionId: ConnectionId }),
  output: ConnectorLifecycleResultSchema,
  surfaces: {
    http: { method: 'delete', path: '/api/connectors/connections/{connectionId}', ...OWNER_BAR },
  },
  invoke: async (deps, { connectionId }, context) => {
    const owner = ownerOf(context);
    try {
      return await connectionOwnerDepsOf(deps).lifecycle.disconnect(
        owner,
        connectionId,
        signalOf(context)
      );
    } catch (error) {
      connectionRefusal(deps, error);
    }
  },
});

/** `connectors.pause_connection`: stop every agent using one account for now. */
export const pauseConnectionCapability = defineCapability({
  id: 'connectors.pause_connection',
  title: 'Pause an account',
  description:
    'Pause one connected account: no agent can use it until the owner turns it back on. Only ' +
    'the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ connectionId: ConnectionId }),
  output: ConnectorLifecycleResultSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/connectors/connections/{connectionId}/pause',
      ...OWNER_BAR,
    },
  },
  invoke: async (deps, { connectionId }, context) => {
    const owner = ownerOf(context);
    try {
      return await connectionOwnerDepsOf(deps).lifecycle.pause(
        owner,
        connectionId,
        signalOf(context)
      );
    } catch (error) {
      connectionRefusal(deps, error);
    }
  },
});

/** `connectors.preview_reconciliation`: who may use what on one account, ready to change. */
export const previewReconciliationCapability = defineCapability({
  id: 'connectors.preview_reconciliation',
  title: 'Preview who may use an account',
  description:
    'Every action one connected account offers and which agents may use each, fixed as one ' +
    'preview the owner then changes and saves. Gives no access by itself. Only the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: ConnectorReconciliationPreviewRequestSchema,
  output: ConnectorReconciliationPreviewSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/connectors/reconciliation/previews',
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
        signalOf(context)
      );
    } catch (error) {
      managementRefusal(deps, error);
    }
  },
});

/** The owner's account doors, served on `/api/connectors` by the mount. */
export const connectionAccountDomain: CapabilityDomain = {
  name: 'connectors',
  assertDeps: connectionOwnerDepsOf,
  capabilities: [
    listConnectionsCapability,
    getConnectionCapability,
    disconnectConnectionCapability,
    pauseConnectionCapability,
    previewReconciliationCapability,
  ],
};
