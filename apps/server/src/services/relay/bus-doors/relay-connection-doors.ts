/**
 * The chat-connection doors the mount serves on `/api/relay/adapters` (DOR-4978): these five,
 * and testing, adding and saving a connection and confirming its settings
 * (`relay-connection-writes.ts`).
 *
 * | Capability                     | Path                                        |
 * | ------------------------------ | ------------------------------------------- |
 * | `relay.reload_connections`     | `POST /api/relay/adapters/reloads`          |
 * | `relay.turn_off_connection`    | `DELETE /api/relay/adapters/{id}/enabled`   |
 * | `relay.turn_on_connection`     | `PUT /api/relay/adapters/{id}/enabled`      |
 * | `relay.list_connection_events` | `GET /api/relay/adapters/{id}/events`       |
 * | `relay.list_connection_chats`  | `GET /api/relay/adapters/{id}/chats`        |
 *
 * Apart from turning one back on, none of these five hand routes asked who was
 * calling, so none is person-only and none has a permission area: an agent or
 * a key reaches them as before, now
 * also through `dorkos call`, and gets no MCP tool for them (the agent tools
 * `relay_reload_adapters` and `relay_disable_adapter` keep their own gate).
 * Re-reading and turning one off from a device on your network stay refused by
 * the central network list before any route, as before. Turning one back on
 * asks the owner (`relay-connection-turn-on.ts`). Testing a chat route is
 * `relay.test_binding`, with its rate limit (`relay-address-doors.ts`).
 *
 * Composed on every server. While Relay or its chat-connection manager is not
 * running, each path's `relay-connections` precheck answers the bare `/api` 404
 * first, as the paths answered with their hand routes unmounted.
 *
 * @module services/relay/bus-doors/relay-connection-doors
 */
import { z } from 'zod';
import { ObservedChatsResponseSchema, TraceSpanSchema } from '@dorkos/shared/relay-schemas';

import {
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';
import { AdapterError } from '../adapter-error.js';
import { ADAPTER_EVENTS_KEPT } from '../trace-store.js';
import {
  RELAY_BUS_AREA_NOTE,
  refuseRelay,
  relayConnectionDoorDepsOf,
  tracesOf,
} from './relay-bus-deps.js';
import { turnOnConnectionCapability } from './relay-connection-turn-on.js';
import { RELAY_CONNECTION_WRITES } from './relay-connection-writes.js';

/** The chat-connection manager the hand routes held. */
const managerOf = (deps: CapabilityDeps) => relayConnectionDoorDepsOf(deps).adapterManager;

/** The traces the connection doors read, or the hand routes' `404` when none are kept. */
const tracesHere = (deps: CapabilityDeps) => tracesOf(relayConnectionDoorDepsOf(deps).traceStore);

/** Why these need no permission area. */
const AREA_NOTE = 'reading and restarting this computer’s chat connections, as the app does';

/** The connection a path names. */
const ConnectionId = z.string().describe('The connection’s id.');

/**
 * How many rows the event and chat reads answer, as their hand routes read it: any
 * value, read as a whole number, so one that is not a number reads as 100.
 */
const Limit = z
  .union([z.number(), z.string(), z.array(z.string())])
  .optional()
  .describe('How many to answer, newest first: 100 by default; anything not a number reads 100.');

/**
 * The limit a read answers with, clamped to `[1, max]`, as the hand routes read it.
 *
 * @param limit - The query value, if any.
 * @param max - The most the read answers.
 */
function limitOf(limit: z.infer<typeof Limit>, max: number): number {
  const parsed = parseInt(limit as string);
  return Number.isNaN(parsed) ? 100 : Math.min(Math.max(parsed, 1), max);
}

/** What a connection write answers. */
const Ok = z.object({ ok: z.literal(true) });

/** The `404` the trace reads document when tracing is off. */
const TRACING_OFF = {
  404: { description: '`not_found`: delivery tracing is off here, so there is nothing to read.' },
} as const;

/** `relay.reload_connections`: re-read the saved connections from disk. */
const reloadConnectionsCapability = defineCapability({
  id: 'relay.reload_connections',
  title: 'Re-read the saved chat connections',
  description:
    'Reads the saved connections from disk again: ones removed or turned off stop, and newly ' +
    'turned on ones start. DorkOS also does this by itself when the file changes.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  // The card says it reaches every connection (the call takes no input).
  approvalView: () => ({ connections: 'every chat connection' }),
  approvalDisplayFields: ['connections'],
  input: z.object({}),
  output: Ok,
  httpErrors: {
    500: { description: '`internal_error`: the connections could not be read again.' },
  },
  surfaces: {
    http: { method: 'post', path: '/api/relay/adapters/reloads', precheck: 'relay-connections' },
  },
  invoke: async (deps) => {
    try {
      await managerOf(deps).reload();
    } catch (err) {
      logger.error('[relay] POST /adapters/reloads failed', { err });
      refuseRelay('RELAY_RELOAD_FAILED');
    }
    return { ok: true as const };
  },
});

/** `relay.turn_off_connection`: stop a connection and keep it saved. */
const turnOffConnectionCapability = defineCapability({
  id: 'relay.turn_off_connection',
  title: 'Turn a chat connection off',
  description:
    'Stops the connection and keeps it saved. Turning it back on is `PUT` on the same path, ' +
    'which asks the owner to confirm. `404` when no connection has that id.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  approvalView: (input) => ({ connection: (input as { id?: unknown }).id }),
  approvalDisplayFields: ['connection'],
  input: z.object({ id: ConnectionId }),
  output: Ok,
  httpErrors: {
    404: { description: '`not_found`: no connection with that id.' },
    500: { description: '`internal_error`: the connection could not be turned off.' },
  },
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/relay/adapters/{id}/enabled',
      precheck: 'relay-connections',
    },
  },
  invoke: async (deps, { id }) => {
    try {
      await managerOf(deps).disable(id);
    } catch (err) {
      // The manager refuses only an unknown id; its own words go to the log, never the answer.
      if (err instanceof AdapterError && err.code === 'NOT_FOUND') {
        logger.info('[relay] a connection change was refused', {
          code: err.code,
          message: err.message,
        });
        refuseRelay('RELAY_TURN_OFF_NOT_FOUND');
      }
      logger.error('[relay] a connection change failed', { err });
      refuseRelay('RELAY_TURN_OFF_FAILED');
    }
    return { ok: true as const };
  },
});

/** `relay.list_connection_events`: a connection's recorded events. */
const listConnectionEventsCapability = defineCapability({
  id: 'relay.list_connection_events',
  title: 'Read a chat connection’s event log',
  description:
    'The connection’s recorded events, newest first: at most 500, which is all DorkOS keeps ' +
    'per connection. An id with no events answers an empty list. `404` when tracing is off.',
  tier: 'observe',
  area: null,
  areaNote: RELAY_BUS_AREA_NOTE,
  input: z.object({ id: ConnectionId, limit: Limit }),
  output: z.object({ events: z.array(TraceSpanSchema) }),
  httpErrors: TRACING_OFF,
  surfaces: {
    http: { method: 'get', path: '/api/relay/adapters/{id}/events', precheck: 'relay-connections' },
  },
  invoke: async (deps, { id, limit }) => {
    const traces = tracesHere(deps);
    // Bounded to what the store keeps per adapter (the Relay sweep drops the rest).
    return { events: traces.getAdapterEvents(id, limitOf(limit, ADAPTER_EVENTS_KEPT)) as never };
  },
});

/** `relay.list_connection_chats`: the chats a connection has seen. */
const listConnectionChatsCapability = defineCapability({
  id: 'relay.list_connection_chats',
  title: 'List the chats a connection has seen',
  description:
    'Chats that messaged this connection recently, most recent first, read from delivery ' +
    'traces: at most 500. A chat quiet for longer than the traces are kept drops off until it ' +
    'sends again. An id with no chats answers an empty list. `404` when tracing is off.',
  tier: 'observe',
  area: null,
  areaNote: RELAY_BUS_AREA_NOTE,
  input: z.object({ id: ConnectionId, limit: Limit }),
  output: ObservedChatsResponseSchema,
  httpErrors: TRACING_OFF,
  surfaces: {
    http: { method: 'get', path: '/api/relay/adapters/{id}/chats', precheck: 'relay-connections' },
  },
  invoke: async (deps, { id, limit }) => ({
    chats: tracesHere(deps).getObservedChats(id, limitOf(limit, 500)) as never,
  }),
});

/** The chat-connection doors, served on `/api/relay/adapters` by the mount. */
export const relayConnectionDoorsDomain: CapabilityDomain = {
  name: 'relay',
  capabilities: [
    reloadConnectionsCapability,
    turnOffConnectionCapability,
    turnOnConnectionCapability,
    listConnectionEventsCapability,
    listConnectionChatsCapability,
    ...RELAY_CONNECTION_WRITES,
  ],
};
