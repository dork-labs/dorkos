/**
 * Turning a chat connection back on, as the capability the mount serves on
 * `PUT /api/relay/adapters/{id}/enabled` (DOR-4978, once a hand route):
 * `relay.turn_on_connection`.
 *
 * Turning one back on lets its people reach your agents again (Security S7 on
 * DOR-4355 M3). So once it is off, the call is held for "Confirm it's you"
 * through the hand route's own helper (`http.stepUp`, kind `setting`:
 * `runFrontDoorWrite`), behind the front-door bar for `what a chat connection
 * may do`: no agent turns one on over HTTP, and the bar runs again on the
 * confirming request. With no owner yet there is no password to ask for, and
 * the helper runs it at once, as the hand route did.
 *
 * A connection that is on already answers `{ ok: true }` at once and changes
 * nothing, as the hand route did before any bar: calling enable then could undo
 * a person's switch-off that landed after the read (Security's nit on
 * be29563e91). No MCP surface: agents keep `relay_enable_adapter`, with its own
 * gate.
 *
 * @module services/relay/bus-doors/relay-connection-turn-on
 */
import { z } from 'zod';

import {
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';
import { AdapterError } from '../adapter-error.js';
import { quotedName } from './connection-sheet-name.js';
import { refuseRelay, relayConnectionDoorDepsOf } from './relay-bus-deps.js';

/** The chat-connection manager the hand route held. */
const managerOf = (deps: CapabilityDeps) => relayConnectionDoorDepsOf(deps).adapterManager;

/** Whether the connection is on already, so there is nothing to hold or do. */
const isOn = (deps: CapabilityDeps, id: string) =>
  managerOf(deps).getAdapter(id)?.config.enabled === true;

/** `relay.turn_on_connection`: turn a saved chat connection back on. */
export const turnOnConnectionCapability = defineCapability({
  id: 'relay.turn_on_connection',
  title: 'Turn a chat connection back on',
  description:
    'Starts a saved connection again, so its people can reach your agents. It waits until the ' +
    'owner confirms it’s them; no agent turns one on here. One that is on already answers at ' +
    'once and changes nothing. `404` when no connection has that id.',
  tier: 'act',
  area: null,
  areaNote: 'the owner turns a chat connection back on in person; agents use relay_enable_adapter',
  input: z.object({ id: z.string().describe('The connection’s id.') }),
  output: z.object({ ok: z.literal(true) }),
  httpErrors: {
    404: { description: '`not_found`: no connection with that id.' },
    500: { description: '`internal_error`: the connection could not be turned on.' },
  },
  stepUpHold: {
    action: 'relay.binding',
    when: ({ id }, deps) => !isOn(deps, id),
    statement: (deps, { id }) => ({
      target: id,
      input: { op: 'enable-adapter', id },
      reason: `Turn ${quotedName(managerOf(deps).resolveAdapterName(id))} back on, so its people can reach your agents again.`,
    }),
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/relay/adapters/{id}/enabled',
      precheck: 'relay-connections',
      stepUp: { kind: 'setting', subject: 'what a chat connection may do' },
    },
  },
  invoke: async (deps, { id }, context) => {
    // Not confirmed means the hold let it through because it was on already: nothing to do.
    if (!context.personConfirmedIt) return { ok: true as const };
    try {
      await managerOf(deps).enable(id);
    } catch (err) {
      if (err instanceof AdapterError && err.code === 'NOT_FOUND') {
        logger.info('[relay] a connection change was refused', {
          code: err.code,
          message: err.message,
        });
        refuseRelay('RELAY_TURN_ON_NOT_FOUND');
      }
      if (err instanceof AdapterError && err.code === 'NO_AGENT_RUNTIMES') {
        logger.info('[relay] a connection change was refused', {
          code: err.code,
          message: err.message,
        });
        refuseRelay('RELAY_TURN_ON_NO_RUNTIMES');
      }
      logger.error('[relay] a connection change failed', { err });
      refuseRelay('RELAY_TURN_ON_FAILED');
    }
    return { ok: true as const };
  },
});
