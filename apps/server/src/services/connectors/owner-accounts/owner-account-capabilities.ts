/**
 * The owner's account doors the capability mount serves on `/api/connectors`
 * (ADR 261123-170830, DOR-4978): the owner's list of connected accounts, one
 * account, disconnecting one and pausing one.
 *
 * Behind the account-decision bar like the other owner doors
 * (`resources/owner-capabilities.ts`), whose deps, bar and refusals they share:
 * person-only, with no MCP surface, and the connector store's `503` first.
 * Each follows the client going away through `context.signal`, as its hand
 * route did, and answers the codes and sentences its hand route did
 * (`routes/connector-resources.ts`).
 *
 * Turning an account back on waits for "Confirm it's you", so it stays a hand
 * route beside reconnecting; pausing only takes access away and answers at once,
 * and the owner's own sign-in on a device they let run agents may pause from the
 * network (DOR-4977). Disconnecting stays at the computer: undoing it needs a new sign-in.
 * Previewing grants stays a hand route too: it stops when the answer's socket
 * closes, even after its body was read, which the mount's signal does not follow.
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
  CapabilityToolError,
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
import { NOT_FROM_THIS_DEVICE_TOOL_CODE } from '../resources/owner-refusals.js';
import { orUnknownFailure } from '../unknown-failure.js';

/**
 * The `owner-lowers` rule a lowering handler keeps (DOR-4977): from the network,
 * only the owner's own sign-in on a device they let run agents
 * (`context.request.ownerProven`). With no request facts (no HTTP door) it
 * refuses, failing closed.
 */
function refuseUnlessOwnerOnNetwork(context: CapabilityHandlerContext): void {
  const request = context.request;
  if (request && (!request.fromNetwork || request.ownerProven)) return;
  throw new CapabilityToolError({ code: NOT_FROM_THIS_DEVICE_TOOL_CODE });
}

/** The live request's signal, or one that never fires when there is none. */
function signalOf(context: CapabilityHandlerContext): AbortSignal {
  return context.signal ?? new AbortController().signal;
}

/** `connectors.list_connections`: the owner's connected accounts, a page at a time. */
const listConnectionsCapability = defineCapability({
  id: 'connectors.list_connections',
  title: 'See your connected accounts',
  description:
    'The owner’s connected accounts, newest connected first, a page at a time: pass ' +
    '`nextCursor` back as `cursor` for the next. An account connected or removed while paging ' +
    'can repeat or be missed. `teamWritesOffer` marks an account whose team writes the owner may ' +
    'now turn on and has not answered about. Only the owner of this DorkOS.',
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
      connectionRefusal(deps, 'connectors.list_connections', error);
    }
    const ages = await orUnknownFailure('connectors.list_connections', () =>
      doors.query.createdAtOf(all.map((row) => row.connectionId))
    );
    const page = keysetPage(
      'connections',
      all,
      (row) => [ages.get(row.connectionId) ?? '', row.connectionId],
      query,
      invalidCursor
    );
    // What waits under Needs you, on an account agents can use right now.
    const offers = doors.teamWritesOffers?.(owner);
    const items = page.items.map((row) => {
      const teamWritesOffer = offers?.get(row.connectionId);
      return teamWritesOffer && row.readiness.state === 'ready' ? { ...row, teamWritesOffer } : row;
    });
    return { connections: items, nextCursor: page.nextCursor };
  },
});

/** `connectors.get_connection`: one connected account and who may use it. */
const getConnectionCapability = defineCapability({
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
      connectionRefusal(deps, 'connectors.get_connection', error);
    }
  },
});

/** `connectors.disconnect_connection`: end one account's access. */
const disconnectConnectionCapability = defineCapability({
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
      connectionRefusal(deps, 'connectors.disconnect_connection', error);
    }
  },
});

/** `connectors.pause_connection`: stop every agent using one account for now. */
const pauseConnectionCapability = defineCapability({
  id: 'connectors.pause_connection',
  title: 'Pause an account',
  description:
    'Pause one connected account: no agent can use it until the owner turns it back on. Only ' +
    'the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  // The mount lets the network through and the handler keeps the `owner-lowers` rule
  // (`http/hand-routes/network-reach.baseline.json`, DOR-4977).
  network: 'handler-rules',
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
    refuseUnlessOwnerOnNetwork(context);
    try {
      return await connectionOwnerDepsOf(deps).lifecycle.pause(
        owner,
        connectionId,
        signalOf(context)
      );
    } catch (error) {
      connectionRefusal(deps, 'connectors.pause_connection', error);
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
  ],
};
