/**
 * One mailbox by its whole address, and testing a chat route, as capabilities the mount serves on the paths they always had (DOR-4978):
 *
 * | Capability                  | Path                                         |
 * | --------------------------- | -------------------------------------------- |
 * | `relay.read_mailbox`        | `GET /api/relay/endpoints/{subject}/inbox`   |
 * | `relay.remove_mailbox`      | `DELETE /api/relay/endpoints/{subject}`      |
 * | `relay.test_binding`        | `POST /api/relay/bindings/{id}/tests`        |
 *
 * ## Who may: the hand routes' callers
 *
 * An address may hold slashes, so its segment spans them (`http.spanningParams`). Neither mailbox
 * route asked who was calling, and neither did the test, which counts its callers instead
 * (`http.rateLimit`, one count for the path and `/invoke`). Removing a mailbox and testing a chat
 * route from a device on your network stay refused by the central network list before any route.
 *
 * While Relay (or, for the test, its chat-connection manager) is not running, the declared
 * precheck answers the `/api` 404 first, as the unmounted hand routes did.
 *
 * @module services/relay/bus-doors/relay-address-doors
 */
import { z } from 'zod';
import { BindingTestResultSchema, InboxQuerySchema } from '@dorkos/shared/relay-schemas';

import { defineCapability } from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';
import {
  RELAY_BUS_AREA_NOTE,
  refuseRelay,
  relayBusDepsOf,
  relayConnectionDoorDepsOf,
} from './relay-bus-deps.js';

/** The mailbox a path names. */
const Address = z.string().describe('The mailbox’s address. It may hold dots and slashes.');

/** One message in a mailbox, with what it says while it still waits. */
const MailboxMessageSchema = z.object({
  id: z.string(),
  subject: z.string(),
  endpointHash: z.string(),
  status: z.enum(['pending', 'delivered', 'failed']),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  sender: z.string().nullable().optional(),
  payload: z
    .unknown()
    .describe('Envelope payload read from Maildir; null once the message is acknowledged'),
});

/** `relay.read_mailbox`: what waits at one address. */
const readMailboxCapability = defineCapability({
  id: 'relay.read_mailbox',
  title: 'Read a Relay mailbox',
  description:
    'The messages at one address, a page at a time. Answers `pending` messages unless `status` ' +
    'asks for others, so a failed message never shows beside ones still to deliver.',
  tier: 'observe',
  area: null,
  areaNote: RELAY_BUS_AREA_NOTE,
  input: InboxQuerySchema.extend({ subject: Address }),
  output: z.object({ messages: z.array(MailboxMessageSchema), nextCursor: z.string().optional() }),
  httpErrors: {
    404: { description: '`not_found`: that address has no mailbox.' },
    500: { description: '`internal_error`: the mailbox could not be read.' },
  },
  surfaces: {
    http: {
      method: 'get',
      path: '/api/relay/endpoints/{subject}/inbox',
      precheck: 'relay',
      spanningParams: ['subject'],
    },
  },
  invoke: async (deps, { subject, ...query }) => {
    const { relayCore } = relayBusDepsOf(deps);
    try {
      return await relayCore.readInbox(subject, query);
    } catch (err) {
      if ((err as Error & { code?: string })?.code === 'ENDPOINT_NOT_FOUND') {
        refuseRelay('RELAY_MAILBOX_NOT_FOUND');
      }
      logger.error('[relay] GET /endpoints/:subject/inbox failed', { err });
      return refuseRelay('RELAY_MAILBOX_READ_FAILED');
    }
  },
});

/** `relay.remove_mailbox`: take an address's mailbox away. */
const removeMailboxCapability = defineCapability({
  id: 'relay.remove_mailbox',
  title: 'Remove a Relay mailbox',
  description: 'Takes an address’s mailbox away. `404` when it has none.',
  tier: 'act',
  area: null,
  areaNote: RELAY_BUS_AREA_NOTE,
  approvalDisplayFields: ['subject'],
  input: z.object({ subject: Address }),
  output: z.object({ success: z.boolean() }),
  httpErrors: {
    404: { description: '`not_found`: that address has no mailbox.' },
    500: { description: '`internal_error`: the mailbox could not be removed.' },
  },
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/relay/endpoints/{subject}',
      precheck: 'relay',
      spanningParams: ['subject'],
    },
  },
  invoke: async (deps, { subject }) => {
    const { relayCore } = relayBusDepsOf(deps);
    let removed: boolean;
    try {
      removed = await relayCore.unregisterEndpoint(subject);
    } catch (err) {
      // The error's class only: its words can name the mailbox's folder.
      logger.error('[relay] removing a mailbox failed', {
        capability: 'relay.remove_mailbox',
        error: err instanceof Error ? err.name : 'unknown',
      });
      return refuseRelay('RELAY_MAILBOX_REMOVE_BROKE');
    }
    if (!removed) refuseRelay('RELAY_MAILBOX_NOT_FOUND');
    return { success: true };
  },
});

/** `relay.test_binding`: where a message on one chat route would go. */
const testBindingCapability = defineCapability({
  id: 'relay.test_binding',
  title: 'Test a chat route',
  description:
    'Sends a test message through the chat route’s matching, without starting the agent, and ' +
    'answers where it would have gone. At most 10 tests a minute per caller, ' +
    'and every attempt counts; the next answers `429 rate_limited`.',
  tier: 'act',
  area: null,
  areaNote: 'a dry run of a chat route’s matching; no message is sent and no agent starts',
  approvalDisplayFields: ['id'],
  input: z.object({ id: z.string().describe('The chat route’s id.') }),
  output: BindingTestResultSchema,
  httpErrors: {
    404: { description: '`not_found`: no chat route with that id.' },
    409: { description: '`chat_route_paused`: the chat route is paused. Resume it to test it.' },
    500: { description: '`internal_error`: the test could not run.' },
    503: { description: '`temporarily_unavailable`: chat routes are still starting.' },
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/relay/bindings/{id}/tests',
      precheck: 'relay-connections',
      rateLimit: {
        windowMs: 60_000,
        limit: 10,
        headers: 'standard',
        detail: 'Too many tests. Wait a minute, then try again.',
      },
    },
  },
  invoke: async (deps, { id }) => {
    const { adapterManager } = relayConnectionDoorDepsOf(deps);
    const bindings = adapterManager.getBindingStore();
    if (!bindings) refuseRelay('RELAY_CHAT_ROUTES_STARTING');
    const binding = bindings.getById(id);
    if (!binding) refuseRelay('RELAY_CHAT_ROUTE_NOT_FOUND');
    if (binding.enabled === false) refuseRelay('RELAY_CHAT_ROUTE_PAUSED');
    const router = adapterManager.getBindingRouter();
    if (!router) refuseRelay('RELAY_CHAT_ROUTES_STARTING');
    try {
      const { ok, resolved, latencyMs, wouldDeliverTo, reason, details } = router.testBinding(
        binding.id
      );
      return { ok, resolved, latencyMs, wouldDeliverTo, reason, details };
    } catch (err) {
      logger.error('[relay] testing a chat route failed', { err });
      return refuseRelay('RELAY_CHAT_ROUTE_TEST_FAILED');
    }
  },
});

/** The doors on one address and one chat route, joined to Relay's message doors. */
export const RELAY_ADDRESS_DOORS = [
  readMailboxCapability,
  removeMailboxCapability,
  testBindingCapability,
];
