/**
 * Relay's message reads, mailboxes and dead letters as capabilities the mount
 * serves on `/api/relay` (DOR-4978):
 *
 * | Capability                    | Path                                         |
 * | ----------------------------- | -------------------------------------------- |
 * | `relay.list_messages`         | `GET /api/relay/messages`                    |
 * | `relay.get_message`           | `GET /api/relay/messages/{messageId}`        |
 * | `relay.get_message_trace`     | `GET /api/relay/messages/{messageId}/trace`  |
 * | `relay.get_delivery_status`   | `GET /api/relay/messages/{messageId}/status` |
 * | `relay.list_exchanges`        | `GET /api/relay/conversations`               |
 * | `relay.list_mailboxes`        | `GET /api/relay/endpoints`                   |
 * | `relay.add_mailbox`           | `POST /api/relay/endpoints`                  |
 * | `relay.list_dead_letters`     | `GET /api/relay/dead-letters`                |
 * | `relay.group_dead_letters`    | `GET /api/relay/dead-letters/aggregated`     |
 * | `relay.get_bus_metrics`       | `GET /api/relay/metrics`                     |
 * | `relay.get_delivery_metrics`  | `GET /api/relay/trace/metrics`               |
 *
 * ## Who may: the hand routes' callers
 *
 * None of the hand routes asked who was calling, so none is person-only and
 * none has a permission area: an agent or a key reaches them as before, now
 * also through `dorkos call`, and gets no MCP tool for them. Adding a mailbox
 * from a device on your network stays refused by the central network list
 * before any route, as before. Each answers with the hand route's codes and
 * sentences (`relay-bus-words.ts`).
 *
 * Composed on every server. While Relay is off or did not start, each path's
 * `relay` precheck answers the bare `/api` 404 first, on its REST path and on
 * `/invoke`, as the path answered with its hand routes unmounted
 * (`routes/relay-prechecks.ts`).
 *
 * Removing a group of dead letters is `relay.remove_dead_letters`, behind the
 * account-owner bar (`relay-dead-letter-removal.ts`). A delivery receipt answers
 * whose it is (`relay-delivery-status.ts`). One mailbox by its whole address, and testing a
 * chat route, are in `relay-address-doors.ts`. Sending a message stays by hand (`routes/relay.ts`).
 *
 * @module services/relay/bus-doors/relay-bus-capabilities
 */
import { z } from 'zod';
import { isServerManagedSubject, SERVER_MANAGED_PREFIXES } from '@dorkos/relay';
import {
  DeadLetterQuerySchema,
  DeliveryMetricsSchema,
  EndpointRegistrationSchema,
  MessageListQuerySchema,
  RelayConversationSchema,
  RelayEnvelopeSchema,
  TraceSpanSchema,
} from '@dorkos/shared/relay-schemas';

import {
  defineCapability,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { logger } from '../../../lib/logger.js';
import { claimChatDomain } from '../claim-feed/claim-chat.js';
import { getDeliveryStatusCapability } from './relay-delivery-status.js';
import { RELAY_ADDRESS_DOORS } from './relay-address-doors.js';
import { listExchanges } from './relay-exchanges.js';
import { removeDeadLettersCapability } from './relay-dead-letter-removal.js';
import { relayConnectionDoorsDomain } from './relay-connection-doors.js';
import { RELAY_BUS_AREA_NOTE, refuseRelay, relayBusDepsOf, tracesOf } from './relay-bus-deps.js';

/** The `404` the trace reads document when tracing is off. */
const TRACING_OFF = '`not_found`: delivery tracing is off here.';

/** One derived index row for a relay message (per endpoint). */
const IndexedMessageSchema = z.object({
  id: z.string(),
  subject: z.string(),
  endpointHash: z.string(),
  status: z.enum(['pending', 'delivered', 'failed']),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  sender: z.string().nullable().optional(),
});

/** Dead letters grouped by sender and reason. */
const DeadLetterGroupSchema = z.object({
  source: z.string().describe('The sender, or `unknown` when the envelope could not be read.'),
  reason: z.string().describe('Why the messages were not delivered.'),
  count: z.number().int(),
  firstSeen: z.string().describe('When the first of them failed (ISO 8601).'),
  lastSeen: z.string().describe('When the latest of them failed (ISO 8601).'),
  sample: z.unknown().describe('One of the group’s envelopes; null when it could not be read.'),
});

/** One group as it is built. */
type DeadLetterGroup = z.infer<typeof DeadLetterGroupSchema>;

/** `relay.list_messages`: the message index, a page at a time. */
const listMessagesCapability = defineCapability({
  id: 'relay.list_messages',
  title: 'List Relay messages',
  description:
    'Relay’s message index, newest first, filtered by subject, status or sender. Pass ' +
    '`nextCursor` back as `cursor` for the next page.',
  tier: 'observe',
  area: null,
  areaNote: RELAY_BUS_AREA_NOTE,
  input: MessageListQuerySchema,
  output: z.object({ messages: z.array(IndexedMessageSchema), nextCursor: z.string().optional() }),
  surfaces: { http: { method: 'get', path: '/api/relay/messages', precheck: 'relay' } },
  invoke: async (deps, query) => relayBusDepsOf(deps).relayCore.listMessages(query) as never,
});

/** `relay.get_message`: one message with every delivery it made. */
const getMessageCapability = defineCapability({
  id: 'relay.get_message',
  title: 'Read a Relay message',
  description: 'One message and its delivery to each endpoint. `404` when no message has that id.',
  tier: 'observe',
  area: null,
  areaNote: RELAY_BUS_AREA_NOTE,
  input: z.object({ messageId: z.string().describe('The message’s id.') }),
  output: IndexedMessageSchema.extend({ deliveries: z.array(IndexedMessageSchema) }),
  httpErrors: { 404: { description: '`not_found`: no message has that id.' } },
  surfaces: { http: { method: 'get', path: '/api/relay/messages/{messageId}', precheck: 'relay' } },
  invoke: async (deps, { messageId }) => {
    const message = relayBusDepsOf(deps).relayCore.getMessageDetail(messageId);
    if (!message) refuseRelay('RELAY_MESSAGE_NOT_FOUND');
    return message as never;
  },
});

/** `relay.get_message_trace`: every step of the delivery a message belongs to. */
const getMessageTraceCapability = defineCapability({
  id: 'relay.get_message_trace',
  title: 'Read a message’s delivery trace',
  description:
    'Every step of the delivery the message belongs to. `404` when tracing is off here or ' +
    'there is no trace for that message.',
  tier: 'observe',
  area: null,
  areaNote: RELAY_BUS_AREA_NOTE,
  input: z.object({ messageId: z.string().describe('The message’s id.') }),
  output: z.object({ traceId: z.string(), spans: z.array(TraceSpanSchema) }),
  httpErrors: { 404: { description: `${TRACING_OFF} Or no trace for that message.` } },
  surfaces: {
    http: { method: 'get', path: '/api/relay/messages/{messageId}/trace', precheck: 'relay' },
  },
  invoke: async (deps, { messageId }) => {
    const traces = tracesOf(relayBusDepsOf(deps).traceStore);
    const span = traces.getSpanByMessageId(messageId);
    if (!span) refuseRelay('RELAY_NO_TRACE');
    return { traceId: span.traceId, spans: traces.getTrace(span.traceId) as never };
  },
});

/** `relay.list_exchanges`: the latest messages, each request with its replies. */
const listExchangesCapability = defineCapability({
  id: 'relay.list_exchanges',
  title: 'List message exchanges',
  description:
    'The latest 50 Relay messages, each request grouped with its replies and labelled with ' +
    'readable names. Every exchange listed today is `outbound`.',
  tier: 'observe',
  area: null,
  areaNote: RELAY_BUS_AREA_NOTE,
  input: z.object({}),
  output: z.object({ conversations: z.array(RelayConversationSchema) }),
  httpErrors: { 500: { description: '`internal_error`: the exchanges could not be listed.' } },
  surfaces: { http: { method: 'get', path: '/api/relay/conversations', precheck: 'relay' } },
  invoke: async (deps) => {
    try {
      const { relayCore, labelSources } = relayBusDepsOf(deps);
      return (await listExchanges(relayCore, labelSources)) as never;
    } catch (err) {
      logger.error('[relay] GET /conversations failed', { err });
      refuseRelay('RELAY_EXCHANGES_FAILED');
    }
  },
});

/** One registered mailbox. */
const MailboxSchema = z.object({
  subject: z.string(),
  maildirPath: z.string(),
  registeredAt: z.string(),
  owner: z.string().optional(),
});

/** `relay.list_mailboxes`: every registered mailbox. */
const listMailboxesCapability = defineCapability({
  id: 'relay.list_mailboxes',
  title: 'List Relay mailboxes',
  description: 'Every address with a mailbox on this computer’s Relay, as a list.',
  tier: 'observe',
  area: null,
  areaNote: RELAY_BUS_AREA_NOTE,
  input: z.object({}),
  output: z.array(MailboxSchema),
  surfaces: { http: { method: 'get', path: '/api/relay/endpoints', precheck: 'relay' } },
  invoke: async (deps) => relayBusDepsOf(deps).relayCore.listEndpoints() as never,
});

/** `relay.add_mailbox`: give an address a mailbox. */
const addMailboxCapability = defineCapability({
  id: 'relay.add_mailbox',
  title: 'Add a Relay mailbox',
  description:
    'Gives an address a mailbox. An address under one of DorkOS’s own prefixes is refused ' +
    '(`403 reserved_subject`, with `reservedPrefixes`).',
  tier: 'act',
  area: null,
  areaNote: RELAY_BUS_AREA_NOTE,
  approvalDisplayFields: ['subject'],
  input: EndpointRegistrationSchema,
  output: MailboxSchema,
  httpErrors: {
    400: { description: '`invalid_request`: the address could not be registered.' },
    403: { description: '`reserved_subject`: DorkOS manages that address.' },
  },
  surfaces: {
    http: { method: 'post', path: '/api/relay/endpoints', success: 201, precheck: 'relay' },
  },
  invoke: async (deps, { subject }) => {
    // The route takes a caller's address, and with login off anything that reaches the port
    // calls it. A mailbox in a namespace the server manages would intercept mail meant for an
    // agent, the person or the server, so the agent tools' list is asked here too.
    if (isServerManagedSubject(subject)) {
      refuseRelay('RELAY_ADDRESS_RESERVED', { reservedPrefixes: [...SERVER_MANAGED_PREFIXES] });
    }
    try {
      return (await relayBusDepsOf(deps).relayCore.registerEndpoint(subject)) as never;
    } catch (err) {
      logger.info('[relay] POST /endpoints refused', { err });
      refuseRelay('RELAY_REGISTER_FAILED');
    }
  },
});

/** `relay.list_dead_letters`: messages that could not be delivered. */
const listDeadLettersCapability = defineCapability({
  id: 'relay.list_dead_letters',
  title: 'List dead letters',
  description: 'Messages Relay could not deliver, as a list; `endpointHash` keeps one endpoint’s.',
  tier: 'observe',
  area: null,
  areaNote: RELAY_BUS_AREA_NOTE,
  input: DeadLetterQuerySchema,
  output: z.array(
    z.object({
      messageId: z.string(),
      endpointHash: z.string(),
      reason: z.string(),
      failedAt: z.string(),
      envelope: RelayEnvelopeSchema.nullable().describe('Null when it can’t be read'),
    })
  ),
  surfaces: { http: { method: 'get', path: '/api/relay/dead-letters', precheck: 'relay' } },
  invoke: async (deps, { endpointHash }) =>
    (await relayBusDepsOf(deps).relayCore.getDeadLetters(
      endpointHash ? { endpointHash } : undefined
    )) as never,
});

/** `relay.group_dead_letters`: the dead letters grouped by sender and reason. */
const groupDeadLettersCapability = defineCapability({
  id: 'relay.group_dead_letters',
  title: 'Group dead letters',
  description: 'Every dead letter, grouped by sender and reason, with a count and one sample.',
  tier: 'observe',
  area: null,
  areaNote: RELAY_BUS_AREA_NOTE,
  input: z.object({}),
  output: z.object({ groups: z.array(DeadLetterGroupSchema) }),
  surfaces: {
    http: { method: 'get', path: '/api/relay/dead-letters/aggregated', precheck: 'relay' },
  },
  invoke: async (deps) => {
    const deadLetters = await relayBusDepsOf(deps).relayCore.getDeadLetters();
    const groups = new Map<string, DeadLetterGroup>();
    for (const dl of deadLetters) {
      const source = dl.envelope?.from ?? 'unknown';
      const key = `${source}::${dl.reason}`;
      const existing = groups.get(key);
      if (existing) {
        existing.count++;
        if (dl.failedAt < existing.firstSeen) existing.firstSeen = dl.failedAt;
        if (dl.failedAt > existing.lastSeen) existing.lastSeen = dl.failedAt;
      } else {
        groups.set(key, {
          source,
          reason: dl.reason,
          count: 1,
          firstSeen: dl.failedAt,
          lastSeen: dl.failedAt,
          sample: dl.envelope,
        });
      }
    }
    return { groups: [...groups.values()] };
  },
});

/** `relay.get_bus_metrics`: message counts by status and subject. */
const getBusMetricsCapability = defineCapability({
  id: 'relay.get_bus_metrics',
  title: 'Read Relay message counts',
  description: 'How many messages Relay holds, by status and by subject.',
  tier: 'observe',
  area: null,
  areaNote: RELAY_BUS_AREA_NOTE,
  input: z.object({}),
  output: z.object({
    totalMessages: z.number(),
    byStatus: z.record(z.string(), z.number()),
    bySubject: z.array(z.object({ subject: z.string(), count: z.number() })),
  }),
  surfaces: { http: { method: 'get', path: '/api/relay/metrics', precheck: 'relay' } },
  invoke: async (deps) => relayBusDepsOf(deps).relayCore.getMetrics() as never,
});

/** `relay.get_delivery_metrics`: delivery counts and times for the last day. */
const getDeliveryMetricsCapability = defineCapability({
  id: 'relay.get_delivery_metrics',
  title: 'Read delivery metrics',
  description:
    'Delivery counts and times for the last 24 hours. Connections starting and stopping are ' +
    'not counted. `404` when tracing is off here.',
  tier: 'observe',
  area: null,
  areaNote: RELAY_BUS_AREA_NOTE,
  input: z.object({}),
  output: DeliveryMetricsSchema,
  httpErrors: { 404: { description: TRACING_OFF } },
  surfaces: { http: { method: 'get', path: '/api/relay/trace/metrics', precheck: 'relay' } },
  invoke: async (deps) => tracesOf(relayBusDepsOf(deps).traceStore).getMetrics() as never,
});

/** Relay's message doors, served on `/api/relay` by the mount. */
const relayBusDomain: CapabilityDomain = {
  name: 'relay',
  capabilities: [
    listMessagesCapability,
    getMessageCapability,
    getMessageTraceCapability,
    getDeliveryStatusCapability,
    listExchangesCapability,
    listMailboxesCapability,
    addMailboxCapability,
    listDeadLettersCapability,
    groupDeadLettersCapability,
    removeDeadLettersCapability,
    getBusMetricsCapability,
    getDeliveryMetricsCapability,
    ...RELAY_ADDRESS_DOORS,
  ],
};

/**
 * The message and connection doors and the claim (`claim-feed/claim-chat.ts`), composed on every
 * server: while Relay or its chat-connection manager is not running, each path's precheck answers
 * the `/api` 404 first (`routes/relay-prechecks.ts`).
 */
export const RELAY_BUS_DOMAINS: readonly CapabilityDomain[] = [
  relayBusDomain,
  relayConnectionDoorsDomain,
  claimChatDomain,
];
