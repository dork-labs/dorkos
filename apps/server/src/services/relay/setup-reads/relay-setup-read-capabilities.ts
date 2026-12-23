/**
 * The chat-connection setup reads the capability mount serves on `/api/relay`
 * (DOR-4978), the lists a page at a time (DOR-4982):
 *
 * | Capability                   | Path                              |
 * | ---------------------------- | --------------------------------- |
 * | `relay.list_connections`     | `GET /api/relay/adapters`         |
 * | `relay.list_connection_kinds` | `GET /api/relay/adapters/catalog` |
 * | `relay.get_connection`       | `GET /api/relay/adapters/{id}`    |
 * | `relay.list_chat_routes`     | `GET /api/relay/bindings`         |
 * | `relay.get_chat_route`       | `GET /api/relay/bindings/{id}`    |
 *
 * Its domain also carries removing a connection, the person's own door behind
 * "Confirm it's you" (`relay-connection-removal.ts`), turning one back on and
 * taking back a confirm of its settings (`relay-connection-switches.ts`), and
 * changing and widening a chat route (`../chat-routes/chat-route-capabilities.ts`).
 *
 * ## Who may read them: the hand routes' readers
 *
 * None of the hand routes asked who was calling, so none is person-only: an
 * agent reads them as it could before (`relay_list_adapters` already lists the
 * same connections), now also through `dorkos call`, and gets no MCP tool for
 * them. No permission area either, so an agent blocked from connections reads
 * them exactly as it did. Settings come back with their secrets masked, as the
 * adapter manager always hands them out.
 *
 * They are composed only where the hand routes were mounted: with Relay on and
 * its chat-connection manager started. Elsewhere their paths are the `/api` 404.
 *
 * Each list keeps its hand route's order (`routes/relay-adapter-lists.ts` until
 * now): connections in config-file order, kinds in the catalog's order, chat
 * routes newest first. A network sign-in reads them as before.
 *
 * @module services/relay/setup-reads/relay-setup-read-capabilities
 */
import { z } from 'zod';
import { PageQuerySchema, nextCursorOutput } from '@dorkos/shared/paging';
import {
  AdapterBindingSchema,
  AdapterConfigSchema,
  AdapterStatusSchema,
  CatalogEntrySchema,
} from '@dorkos/shared/relay-schemas';

import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { assertPageCursor, keysetPage, listPosition } from '../../../lib/paging/keyset-page.js';
import { logger } from '../../../lib/logger.js';
import type { AdapterManager } from '../adapter-manager.js';
import { removeConnectionCapability } from './relay-connection-removal.js';
import {
  enableConnectionCapability,
  withdrawSettingConfirmationCapability,
} from './relay-connection-switches.js';
import {
  updateChatRouteCapability,
  widenChatRouteCapability,
} from '../chat-routes/chat-route-capabilities.js';

/** What the setup reads read: the chat-connection manager the hand routes held. */
export interface RelaySetupReadDeps {
  readonly adapterManager: Pick<
    AdapterManager,
    | 'listAdapters'
    | 'getAdapter'
    | 'getCatalog'
    | 'getBindingStore'
    | 'getBindingRouter'
    | 'listUnparsedEntryIds'
    | 'removeAdapter'
    | 'resolveAdapterName'
    | 'getMeshCore'
    | 'getBridgeLifecycle'
    | 'enable'
    | 'confirmReferences'
  >;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The chat-connection setup reads on `/api/relay` (DOR-4978), while chat connections run. */
    relaySetupReadDeps?: RelaySetupReadDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function relaySetupReadDepsOf(deps: CapabilityDeps): RelaySetupReadDeps {
  if (!deps.relaySetupReadDeps) throw new Error('Chat connection reads are unavailable.');
  return deps.relaySetupReadDeps;
}

/**
 * The setup reads' deps, only where their hand routes were mounted: with Relay
 * on and its chat-connection manager started. Elsewhere, none.
 *
 * @param relay - The Relay route deps, when Relay's routes are mounted.
 */
export function relaySetupReadDepsFrom(
  relay: { readonly adapterManager?: RelaySetupReadDeps['adapterManager'] } | undefined
): Pick<CapabilityDeps, 'relaySetupReadDeps'> {
  const adapterManager = relay?.adapterManager;
  return adapterManager ? { relaySetupReadDeps: { adapterManager } } : {};
}

/** A refusal from the fixed table (`relay-setup-words.ts`). */
function refuse(code: string): never {
  throw new CapabilityToolError({ code, error: code });
}

/** Why these reads need no permission area. */
const AREA_NOTE = 'reading which chat apps are set up here and which agent answers each chat';

/** How every list pages, said in each description. */
const PAGES =
  ' A page at a time: pass `nextCursor` back as `cursor` for the next; a cursor this list did ' +
  'not give is refused with `400 invalid_request`.';

/**
 * How a connection is doing, as the adapter manager builds it
 * (`buildAdapterView`): its id, type and display name, then the running state
 * the adapter reports, with how many messages wait for an agent.
 */
const ConnectionStatus = AdapterStatusSchema.extend({
  queuedMessages: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('How many messages wait for an agent.'),
});

/** One connection: its settings, secrets masked, and how it is doing. */
const ConnectionView = z.object({ config: AdapterConfigSchema, status: ConnectionStatus });

/**
 * One connection as the manager hands it out. `buildAdapterView` puts the
 * status's `id`, `type` and `displayName` in before the adapter's own state,
 * but the manager declares only that state, so its type is widened here.
 */
const asView = (row: unknown) => row as z.infer<typeof ConnectionView>;

/** The chat routes' store, or the hand route's `503` while it starts. */
function bindingStoreOf(deps: CapabilityDeps) {
  const store = relaySetupReadDepsOf(deps).adapterManager.getBindingStore();
  if (!store) refuse('RELAY_CHAT_ROUTES_STARTING');
  return store;
}

/** The `503` the chat-route reads document. */
const ROUTES_STARTING = {
  503: { description: '`temporarily_unavailable`: chat routes are still starting.' },
} as const;

/** The id a path names. */
const PathId = (what: string) => z.string().describe(`The ${what}’s id.`);

/** `relay.list_connections`: the chat connections set up on this computer. */
const listConnectionsCapability = defineCapability({
  id: 'relay.list_connections',
  title: 'List the chat connections',
  description:
    'Each chat app set up on this computer, with its settings (secrets hidden) and how it is ' +
    'doing, in the order the settings file holds them. One added or removed while paging can ' +
    `repeat or be missed.${PAGES}`,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: PageQuerySchema.strict(),
  output: z.object({ adapters: z.array(ConnectionView), nextCursor: nextCursorOutput }),
  surfaces: { http: { method: 'get', path: '/api/relay/adapters' } },
  invoke: async (deps, query) => {
    const { adapterManager } = relaySetupReadDepsOf(deps);
    assertPageCursor('relay-adapters', query.cursor, invalidCursor);
    const rows = adapterManager.listAdapters().map((row, index) => ({ row, index }));
    const page = keysetPage(
      'relay-adapters',
      rows,
      ({ row, index }) => [listPosition(index), row.config.id],
      query,
      invalidCursor
    );
    return { adapters: page.items.map(({ row }) => asView(row)), nextCursor: page.nextCursor };
  },
});

/** `relay.list_connection_kinds`: the kinds of chat connection that can be set up. */
const listConnectionKindsCapability = defineCapability({
  id: 'relay.list_connection_kinds',
  title: 'List the kinds of chat connection',
  description:
    'Each kind that can be connected, with its setup fields and the connections of that kind, ' +
    'in the order the setup list shows them. A kind a plugin adds while paging can repeat or ' +
    `be missed.${PAGES}`,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: PageQuerySchema.strict(),
  output: z.object({ entries: z.array(CatalogEntrySchema), nextCursor: nextCursorOutput }),
  surfaces: { http: { method: 'get', path: '/api/relay/adapters/catalog' } },
  invoke: async (deps, query) => {
    const { adapterManager } = relaySetupReadDepsOf(deps);
    assertPageCursor('relay-adapter-catalog', query.cursor, invalidCursor);
    let rows;
    try {
      rows = adapterManager.getCatalog().map((entry, index) => ({ entry, index }));
    } catch (err) {
      logger.error('[relay] GET /adapters/catalog failed', { err });
      refuse('RELAY_KINDS_FAILED');
    }
    const page = keysetPage(
      'relay-adapter-catalog',
      rows,
      ({ entry, index }) => [listPosition(index), entry.manifest.type],
      query,
      invalidCursor
    );
    return { entries: page.items.map(({ entry }) => entry), nextCursor: page.nextCursor };
  },
});

/** `relay.get_connection`: one chat connection. */
const getConnectionCapability = defineCapability({
  id: 'relay.get_connection',
  title: 'Read a chat connection',
  description:
    'One chat app set up on this computer, with its settings (secrets hidden) and how it is ' +
    'doing. `404` when no connection has that id.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id: PathId('connection') }),
  output: ConnectionView,
  httpErrors: { 404: { description: '`not_found`: no connection has that id.' } },
  surfaces: { http: { method: 'get', path: '/api/relay/adapters/{id}' } },
  invoke: async (deps, { id }) => {
    const adapter = relaySetupReadDepsOf(deps).adapterManager.getAdapter(id);
    if (!adapter) refuse('RELAY_CONNECTION_NOT_FOUND');
    return asView(adapter);
  },
});

/** `relay.list_chat_routes`: which agent answers each chat. */
const listChatRoutesCapability = defineCapability({
  id: 'relay.list_chat_routes',
  title: 'List the chat routes',
  description:
    'Each route from a chat to an agent, newest first, the id breaking a tie. One made or ' +
    `removed while paging can repeat or be missed. \`503\` while chat routes start.${PAGES}`,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: PageQuerySchema.strict(),
  output: z.object({ bindings: z.array(AdapterBindingSchema), nextCursor: nextCursorOutput }),
  httpErrors: ROUTES_STARTING,
  surfaces: { http: { method: 'get', path: '/api/relay/bindings' } },
  invoke: async (deps, query) => {
    const store = bindingStoreOf(deps);
    assertPageCursor('relay-bindings', query.cursor, invalidCursor);
    const page = keysetPage(
      'relay-bindings',
      store.getAll(),
      (binding) => [binding.createdAt, binding.id],
      query,
      invalidCursor
    );
    return { bindings: page.items, nextCursor: page.nextCursor };
  },
});

/** `relay.get_chat_route`: one chat route. */
const getChatRouteCapability = defineCapability({
  id: 'relay.get_chat_route',
  title: 'Read a chat route',
  description:
    'One route from a chat to an agent. `404` when no route has that id, `503` while chat ' +
    'routes start.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id: PathId('chat route') }),
  output: z.object({ binding: AdapterBindingSchema }),
  httpErrors: {
    ...ROUTES_STARTING,
    404: { description: '`not_found`: no chat route has that id.' },
  },
  surfaces: { http: { method: 'get', path: '/api/relay/bindings/{id}' } },
  invoke: async (deps, { id }) => {
    const binding = bindingStoreOf(deps).getById(id);
    if (!binding) refuse('RELAY_CHAT_ROUTE_NOT_FOUND');
    return { binding };
  },
});

/**
 * The setup reads, removing a connection and changing a chat route, served on
 * `/api/relay` by the mount.
 * The kinds come before one connection, so `/adapters/catalog` is never read as a
 * connection's id.
 */
export const relaySetupReadDomain: CapabilityDomain = {
  name: 'relay',
  assertDeps: relaySetupReadDepsOf,
  capabilities: [
    listConnectionsCapability,
    listConnectionKindsCapability,
    getConnectionCapability,
    listChatRoutesCapability,
    getChatRouteCapability,
    removeConnectionCapability,
    // Turning a connection back on and taking back a confirm: `relay-connection-switches.ts`.
    enableConnectionCapability,
    withdrawSettingConfirmationCapability,
    // Changing and widening a chat route (A1 ruling R6): `../chat-routes/`.
    updateChatRouteCapability,
    widenChatRouteCapability,
  ],
};
