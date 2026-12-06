/**
 * Removing a chat connection, as the capability mount serves it on
 * `DELETE /api/relay/adapters/{id}` (DOR-4978, A1 ruling R6):
 * `relay.remove_connection`.
 *
 * ## A person's door, confirmed at the front door
 *
 * Removing a connection takes away how the team's chat apps reach their
 * agents, and forgets its delivery records and chat names. So it is the
 * person's alone (`audience: 'person'`): no agent, no MCP tool, no `dorkos
 * call` for an agent. Once an owner exists it waits for "Confirm it's you"
 * (`confirmFirst`, the front-door bar: the owner, in person, at this computer
 * or over their own encrypted connection), and the confirm must come in the
 * same way it was asked. With no owner yet there is no password to ask for,
 * and the person at this computer removes it at once (`runFrontDoorWrite`).
 *
 * The hand route asked nobody who was calling. This is a tightening the
 * rulings name on purpose. A sign-in from another device on your network is still
 * refused before the mount, by `NETWORK_REFUSED_ROUTES`. On an agent computer it is no agent's,
 * as anywhere else.
 *
 * An id that names no connection, or the built-in connection, is refused
 * before anything is held, with the hand route's sentences.
 *
 * @module services/relay/setup-reads/relay-connection-removal
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';
import { AdapterError } from '../adapter-error.js';
import type { RelaySetupReadDeps } from './relay-setup-read-capabilities.js';

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /**
     * Records a removed connection in the Activity feed, as the person. Built at boot
     * where the Activity feed is (`startup/steps/capability-wiring/route-door-deps.ts`).
     */
    recordConnectionRemoved?: (id: string, name: string) => Promise<void>;
  }
}

/**
 * Refuse with a fixed sentence.
 *
 * @param code - The tool code.
 */
function refuse(code: string): never {
  throw new CapabilityToolError({ code, error: code });
}

/**
 * The connection manager, or a fault: the domain is composed only with it.
 *
 * @param deps - The registry's deps.
 */
function connectionsOf(deps: CapabilityDeps): RelaySetupReadDeps['adapterManager'] {
  if (!deps.relaySetupReadDeps) throw new Error('Chat connections are unavailable.');
  return deps.relaySetupReadDeps.adapterManager;
}

/**
 * What the sheet names, or a refusal before anything is held: no connection
 * by that id (a saved entry too broken to read still counts as one), or the
 * built-in one.
 *
 * @param deps - The registry's deps.
 * @param id - The connection's id.
 */
function removableConnectionName(deps: CapabilityDeps, id: string): string {
  const connections = connectionsOf(deps);
  const adapter = connections.getAdapter(id);
  if (!adapter) {
    if (connections.listUnparsedEntryIds().includes(id)) return id;
    refuse('RELAY_CONNECTION_NOT_FOUND');
  }
  if (adapter.config.type === 'claude-code' && adapter.config.builtin) {
    refuse('RELAY_CONNECTION_BUILT_IN');
  }
  return adapter.config.label || adapter.config.id;
}

/** `relay.remove_connection`: remove a chat connection and forget its chats. */
export const removeConnectionCapability = defineCapability({
  id: 'relay.remove_connection',
  title: 'Remove a chat connection',
  description:
    'Remove a chat connection, with its delivery records, chat names and the chats it ' +
    'recorded. Only the person, and once an owner exists, only after they confirm it’s them ' +
    'at this computer. Its chat routes stay until removed.',
  tier: 'act',
  area: null,
  areaNote: 'the person removes a connection in person; no agent reaches this door',
  confirmFirst: {
    bar: 'front-door',
    kind: 'relay.connection-remove',
    subject: 'which chat connections DorkOS keeps',
    sheet: (deps, { id }) => {
      const name = removableConnectionName(deps, id);
      return {
        target: name,
        reason: 'Remove this chat connection and forget its chats.',
        bound: { id },
      };
    },
  },
  input: z.object({
    id: z.string().min(1).max(200).describe('The connection to remove.'),
  }),
  output: z.object({ ok: z.literal(true) }),
  httpErrors: {
    400: { description: '`invalid_request`: the built-in connection is turned off, not removed.' },
    404: { description: '`not_found`: no connection has that id.' },
  },
  surfaces: {
    http: { method: 'delete', path: '/api/relay/adapters/{id}', audience: 'person' },
  },
  invoke: async (deps, { id }) => {
    const adapterManager = connectionsOf(deps);
    const name = adapterManager.resolveAdapterName(id);
    try {
      // A person removed it, so its delivery records and chat names go too (DOR-2604),
      // and so do the chats it recorded for the claim feed (DOR-2608).
      await adapterManager.removeAdapter(id, { forgetHistory: true });
    } catch (error) {
      if (error instanceof AdapterError && error.code === 'NOT_FOUND') {
        refuse('RELAY_CONNECTION_NOT_FOUND');
      }
      if (error instanceof AdapterError && error.code === 'REMOVE_BUILTIN_DENIED') {
        refuse('RELAY_CONNECTION_BUILT_IN');
      }
      logger.error('[relay] a connection change failed', { err: error });
      refuse('RELAY_CONNECTION_REMOVE_FAILED');
    }
    await deps.recordConnectionRemoved?.(id, name);
    return { ok: true as const };
  },
});
