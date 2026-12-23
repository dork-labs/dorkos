/**
 * Turning a chat connection back on, and taking back a confirm of its settings, as the
 * capability mount serves them on `/api/relay` (DOR-4978), with their hand routes' answers:
 *
 * | Capability                            | Path                                                |
 * | ------------------------------------- | --------------------------------------------------- |
 * | `relay.turn_on_connection`                | `PUT /api/relay/adapters/{id}/enabled`              |
 * | `relay.withdraw_setting_confirmation` | `DELETE /api/relay/adapters/{id}/confirm-references` |
 *
 * ## Turning one back on: "Confirm it's you"
 *
 * It lets the connection's people reach your agents again (Security S7 on DOR-4355 M3), so it
 * waits for the owner to confirm it's them (`http.stepUp`, a `setting` hold): the mount hands
 * the statement built here to `runFrontDoorWrite`, the helper the hand route called, so the
 * front-door bar, the `428`, the held statement and the audit rows are the hand route's. With no
 * owner yet, that helper runs it at once, as before. One that is on already answers at once and
 * changes nothing: calling enable then could undo a person's switch-off that landed after the
 * read.
 *
 * ## Taking back a confirm: only the owner
 *
 * The toast's Undo (DOR-3271): it takes the approval back and pauses the connection again. It
 * only narrows, so it asks for nothing, but it writes the record that decides what a connection
 * may send, so only the install's owner (`http.callerBar: 'account-owner'`), in the hand route's
 * two sentences. Confirming one stays a hand route (`routes/relay-adapter-http.ts`): before an
 * owner exists it admits only the person at this computer, a check of the request no hold here
 * can run.
 *
 * Neither has an MCP tool. Both are composed only where their hand routes were mounted, with the
 * chat-connection manager started; elsewhere their paths are the `/api` 404. A device on your
 * network is still refused before the mount (`NETWORK_REFUSED_ROUTES`).
 *
 * @module services/relay/setup-reads/relay-connection-switches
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
import { adapterToolCode, quotedName } from './relay-setup-words.js';

/** What both answer when they are done. */
const Done = z.object({ ok: z.literal(true) });

/** The connection, by its id in the path. */
const ConnectionInput = z.object({
  id: z.string().min(1).describe('The connection’s id.'),
});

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
 * Run a connection change, answering an adapter refusal with its hand route's code and sentence
 * and anything else with `failedCode`'s fixed sentence, the error itself going to the log.
 *
 * @param change - The change.
 * @param failedCode - The tool code for a failure that is not an adapter refusal.
 */
async function connectionChange(change: () => Promise<void>, failedCode: string) {
  try {
    await change();
  } catch (error) {
    if (error instanceof AdapterError) {
      logger.info('[relay] a connection change was refused', {
        code: error.code,
        message: error.message,
      });
      throw new CapabilityToolError({ code: adapterToolCode(error.code), error: error.code });
    }
    logger.error('[relay] a connection change failed', { err: error });
    throw new CapabilityToolError({ code: failedCode, error: failedCode });
  }
  return { ok: true as const };
}

/** `relay.turn_on_connection`: turn a chat connection back on, once the owner confirms it's them. */
export const enableConnectionCapability = defineCapability({
  id: 'relay.turn_on_connection',
  title: 'Turn a chat connection back on',
  description:
    'Turn a chat connection back on, so its people can reach your agents again. Once an owner ' +
    'exists, the owner confirms it’s them first (`428`), at this computer or over their own ' +
    'encrypted connection. One that is on already answers at once and changes nothing.',
  tier: 'act',
  area: null,
  areaNote: 'the owner turns a connection back on in person; agents never do',
  input: ConnectionInput,
  output: Done,
  httpErrors: {
    400: {
      description: '`invalid_request`: the connection’s settings no longer pass their checks.',
    },
    404: { description: '`not_found`: no connection has that id.' },
    500: { description: '`internal_error`: the connection could not be turned on.' },
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/relay/adapters/{id}/enabled',
      stepUp: { kind: 'setting', subject: 'what a chat connection may do' },
    },
  },
  stepUpHold: {
    action: 'relay.binding',
    // Already on: nothing to hold, and nothing to do.
    when: ({ id }, deps) => connectionsOf(deps).getAdapter(id)?.config.enabled !== true,
    statement: (deps, { id }) => ({
      target: id,
      input: { op: 'enable-adapter', id },
      reason: `Turn ${quotedName(connectionsOf(deps).resolveAdapterName(id))} back on, so its people can reach your agents again.`,
    }),
  },
  invoke: async (deps, { id }, context) => {
    // Unconfirmed means it was on already when asked: answer at once, as the hand route did.
    if (!context?.personConfirmedIt) return { ok: true as const };
    return connectionChange(() => connectionsOf(deps).enable(id), 'RELAY_CONNECTION_ENABLE_FAILED');
  },
});

/** `relay.withdraw_setting_confirmation`: take back the owner's confirm of a connection's settings. */
export const withdrawSettingConfirmationCapability = defineCapability({
  id: 'relay.withdraw_setting_confirmation',
  title: 'Take back a confirmed setting',
  description:
    'Undoes the owner’s confirm of the settings a chat connection may send: the connection ' +
    'pauses again until its settings are confirmed. It only narrows, so it answers at once, ' +
    'but only to the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: 'the owner’s own confirm of what a connection may send; agents never change it',
  input: ConnectionInput,
  output: Done,
  httpErrors: {
    404: { description: '`not_found`: no connection has that id.' },
    500: { description: '`internal_error`: the confirm could not be taken back.' },
  },
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/relay/adapters/{id}/confirm-references',
      audience: 'person',
      callerBar: 'account-owner',
      accountOwnerCopy: {
        personOnly: 'Only a person can confirm this setting.',
        ownerOnly: 'Only the owner of this DorkOS can confirm this setting.',
      },
    },
  },
  invoke: async (deps, { id }) =>
    connectionChange(
      () => connectionsOf(deps).confirmReferences(id, null, true),
      'RELAY_CONFIRM_WITHDRAW_FAILED'
    ),
});
