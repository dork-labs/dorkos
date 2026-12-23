/** Bounded event discovery, consent and delivery contracts for connector providers. */
import { z } from 'zod';
import { ConnectionIdSchema } from './connector-schemas.js';

/** Maximum verified event age at which either managed or local delivery may begin. */
export const CONNECTOR_EVENT_DELIVERY_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000;
/** Payload-free dedupe metadata outlives delivery expiry and signature acceptance. */
export const CONNECTOR_EVENT_METADATA_WINDOW_MS = 30 * 24 * 60 * 60 * 1_000;
/** Fixed webhook acceptance window; never controlled by an ingress caller. */
export const CONNECTOR_EVENT_SIGNATURE_TOLERANCE_SECONDS = 300;
/** Maximum raw signed request size before provider verification. */
export const CONNECTOR_EVENT_MAX_RAW_BYTES = 256 * 1_024;
/** Maximum normalized plaintext size before protection. */
export const CONNECTOR_EVENT_MAX_PAYLOAD_BYTES = 64 * 1_024;
/** Bounded row count for opportunistic retention and delivery work. */
export const CONNECTOR_EVENT_BATCH_LIMIT = 100;
/** Most event types one mini app declares for one service (its manifest's own cap). */
const MINI_APP_EVENT_TYPES_MAX = 16;

/** Actual upstream detection mode; an absent provider field means unknown. */
export const ConnectorEventDeliveryModeSchema = z.enum(['webhook', 'polling', 'unknown']);
/** Immutable event definition presented for explicit receive consent. */
export const ConnectorEventDefinitionSchema = z
  .object({
    eventType: z.string().min(1).max(256),
    displayName: z.string().min(1).max(512),
    toolkit: z.string().min(1).max(128),
    toolkitVersion: z
      .string()
      .min(1)
      .max(128)
      .refine((value) => value !== 'latest'),
    definitionHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    filterSchema: z.record(z.string(), z.unknown()),
    payloadSchema: z.record(z.string(), z.unknown()),
    deliveryMode: ConnectorEventDeliveryModeSchema,
    expectedCadenceSeconds: z.number().int().positive().nullable(),
  })
  .strict();
/** Immutable event definition. */
export type ConnectorEventDefinition = z.infer<typeof ConnectorEventDefinitionSchema>;

/** Exact destination selected by an owner; missing destinations are never retargeted. */
export const ConnectorEventDestinationSchema = z
  .object({
    kind: z.enum(['agent', 'room', 'channel']),
    id: z.string().min(1).max(256),
  })
  .strict();
/** Exact event destination. */
export type ConnectorEventDestination = z.infer<typeof ConnectorEventDestinationSchema>;

/** Public proposal; private account, trigger and tenant references are forbidden. */
export const ConnectorReceiveScopeSchema = z
  .object({
    connectionId: ConnectionIdSchema,
    definitionId: z.string().min(1).max(256),
    filter: z.record(z.string(), z.unknown()),
    agentId: z.string().min(1).max(256),
    destination: ConnectorEventDestinationSchema,
  })
  .strict();
/** Explicit event reception proposal, independent of operation grants. */
export type ConnectorReceiveScope = z.infer<typeof ConnectorReceiveScopeSchema>;

/** The most leaves version 2 content keeps from an outside payload. */
export const CONNECTOR_EVENT_MAX_FIELDS = 200;
/** The longest string a version 2 field keeps, in characters. */
export const CONNECTOR_EVENT_MAX_FIELD_CHARS = 2_000;
/** The longest single key a version 2 path keeps, in characters. */
export const CONNECTOR_EVENT_MAX_KEY_CHARS = 128;
/** The longest dotted path: four keys, three dots. */
const MAX_FIELD_PATH_CHARS = CONNECTOR_EVENT_MAX_KEY_CHARS * 4 + 3;
/** C0 and C1 controls, DEL, and the line and paragraph separators: none may stay in a field. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
export const CONNECTOR_EVENT_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/** Characters a person cannot see: bidi controls, zero-width characters, the BOM and the tag block. */
export const CONNECTOR_EVENT_INVISIBLE =
  /[\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\u{E0000}-\u{E007F}]/u;
/** A key or value with nothing to hide and no way to add a line. */
const isPlainText = (text: string) =>
  !CONNECTOR_EVENT_CONTROL.test(text) && !CONNECTOR_EVENT_INVISIBLE.test(text);

/** Normalized content an install has always read: a title and the allowlisted text fields. */
export const ConnectorEventContentV1Schema = z
  .object({
    version: z.literal(1),
    title: z.string().min(1).max(512),
    text: z.string().max(48_000),
  })
  .strict();

/**
 * Version 2 adds an outside payload's nested leaves under dotted paths
 * (`pull_request.title`), bounded and stripped of hidden characters. Only
 * leaves are kept, never an object. `fieldsCut` says leaves were left out to
 * stay under the count or size cap.
 */
export const ConnectorEventContentV2Schema = ConnectorEventContentV1Schema.extend({
  version: z.literal(2),
  fields: z
    .record(
      z.string().min(1).max(MAX_FIELD_PATH_CHARS),
      z.union([z.string().max(CONNECTOR_EVENT_MAX_FIELD_CHARS), z.number().finite(), z.boolean()])
    )
    .refine(
      (fields) => Object.keys(fields).length <= CONNECTOR_EVENT_MAX_FIELDS,
      'Too many fields.'
    )
    // Checked on every read too, so an install never relies on the sender to have stripped them.
    .refine(
      (fields) =>
        Object.entries(fields).every(
          ([key, value]) => isPlainText(key) && (typeof value !== 'string' || isPlainText(value))
        ),
      'Fields are plain text on one line.'
    ),
  fieldsCut: z.literal(true).optional(),
}).strict();

/** Supported normalized content, encrypted at rest and treated as untrusted text. */
export const ConnectorEventContentSchema = z.discriminatedUnion('version', [
  ConnectorEventContentV1Schema,
  ConnectorEventContentV2Schema,
]);
/** Supported event content resolved in memory at the destination boundary. */
export type ConnectorEventContent = z.infer<typeof ConnectorEventContentSchema>;
/** One event content version. */
export type ConnectorEventContentVersion = ConnectorEventContent['version'];
/** Every content version this build reads, sent with each managed pull. */
export const CONNECTOR_EVENT_CONTENT_VERSIONS: readonly ConnectorEventContentVersion[] = [1, 2];

/** Exact instance-to-hosted request for a bounded event lease batch. */
export const ManagedConnectorEventPullRequestSchema = z
  .object({
    limit: z.number().int().min(1).max(CONNECTOR_EVENT_BATCH_LIMIT).default(50),
    /**
     * The event content versions this install reads. Absent means version 1
     * only, which is what every install that predates the field reads, so the
     * hosted side serves version 1 to it.
     */
    contentVersions: z
      .array(z.union([z.literal(1), z.literal(2)]))
      .min(1)
      .max(2)
      .refine((versions) => versions.includes(1), 'Every install reads version 1.')
      .optional(),
  })
  .strict();
/** The pull this build sends: up to `limit` events, in every content version it reads. */
export function managedEventPullRequest(limit: number) {
  return ManagedConnectorEventPullRequestSchema.parse({
    limit,
    contentVersions: [...CONNECTOR_EVENT_CONTENT_VERSIONS],
  });
}
/** Authorized event handoff; content is transferred only over the authenticated server boundary. */
export const ManagedConnectorEventDeliverySchema = z
  .object({
    id: z.string().uuid(),
    subscriptionId: z.string().min(1).max(256),
    subscriptionVersion: z.number().int().positive(),
    providerEventId: z.string().min(1).max(256),
    leaseToken: z.string().uuid(),
    receivedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    content: ConnectorEventContentSchema,
  })
  .strict();
/** Protected managed handoff projection. */
export type ManagedConnectorEventDelivery = z.infer<typeof ManagedConnectorEventDeliverySchema>;
/** Bounded hosted response, never a caller-controlled pagination or dedupe identity. */
export const ManagedConnectorEventPullResponseSchema = z
  .object({
    events: z.array(ManagedConnectorEventDeliverySchema).max(CONNECTOR_EVENT_BATCH_LIMIT),
  })
  .strict();
/** Acknowledge only exact rows leased to this authenticated instance key. */
export const ManagedConnectorEventAckRequestSchema = z
  .object({
    events: z
      .array(z.object({ id: z.string().uuid(), leaseToken: z.string().uuid() }).strict())
      .min(1)
      .max(CONNECTOR_EVENT_BATCH_LIMIT),
  })
  .strict();

/** Hosted discovery retains exact immutable receive identity across the trusted instance boundary. */
export const ManagedConnectorEventDefinitionSchema = ConnectorEventDefinitionSchema.extend({
  hostedDefinitionId: z.string().uuid(),
}).strict();
/** Bounded hosted event catalogue projection. */
export const ManagedConnectorEventDefinitionPageSchema = z
  .object({
    definitions: z.array(ManagedConnectorEventDefinitionSchema).max(CONNECTOR_EVENT_BATCH_LIMIT),
    nextCursor: z.string().min(1).max(512).optional(),
  })
  .strict();

/** Hosted event catalogue response type. */
export type ManagedConnectorEventDefinitionPage = z.infer<
  typeof ManagedConnectorEventDefinitionPageSchema
>;
/** Bounded event handoff response type. */
export type ManagedConnectorEventPullResponse = z.infer<
  typeof ManagedConnectorEventPullResponseSchema
>;
/** Exact acknowledgement response with no payload. */
export const ManagedConnectorEventAckResponseSchema = z
  .object({ acknowledged: z.number().int().min(0).max(CONNECTOR_EVENT_BATCH_LIMIT) })
  .strict();

/** Public immutable notification definition; provider-owned identifiers remain private. */
export const ConnectionEventDefinitionSchema = ConnectorEventDefinitionSchema.extend({
  id: z.string().min(1).max(256),
}).strict();
/** One bounded connection notification discovery page. */
export const ConnectionEventDefinitionPageSchema = z
  .object({
    definitions: z.array(ConnectionEventDefinitionSchema).max(CONNECTOR_EVENT_BATCH_LIMIT),
    nextCursor: z.string().min(1).max(512).optional(),
  })
  .strict();
/**
 * Why the newest event did not reach its destination, in the few kinds an
 * owner can tell apart: the destination couldn't be reached, it refused, the
 * notification changed while the event waited, a chat turn was cancelled before
 * the agent saw it, the event aged out, or DorkOS can't tell whether it arrived.
 */
export const ConnectionEventDeliveryProblemSchema = z.enum([
  'unreachable',
  'refused',
  'changed',
  'cancelled',
  'expired',
  'unknown_outcome',
]);
/** Owner-facing reason one event was not delivered. */
export type ConnectionEventDeliveryProblem = z.infer<typeof ConnectionEventDeliveryProblemSchema>;

/**
 * What happened to the newest event a notification received. `retrying` means
 * DorkOS is waiting to try again on its own; `failed` means it has stopped.
 */
export const ConnectionEventLastDeliverySchema = z
  .object({
    outcome: z.enum(['delivered', 'sending', 'retrying', 'failed']),
    receivedAt: z.string().datetime(),
    problem: ConnectionEventDeliveryProblemSchema.nullable(),
  })
  .strict();
/** The newest event's delivery outcome. */
export type ConnectionEventLastDelivery = z.infer<typeof ConnectionEventLastDeliverySchema>;

/**
 * Payload-free owner projection of one exact receive subscription.
 *
 * `revoked` covers every way a notification ends for good (removed, the app
 * replaced this kind of activity, a new key); `unavailable` is only the account
 * being unusable right now.
 */
export const ConnectionEventSubscriptionSchema = z
  .object({
    id: z.string().min(1).max(256),
    connectionId: ConnectionIdSchema,
    definitionId: z.string().min(1).max(256),
    eventType: z.string().min(1).max(256),
    displayName: z.string().min(1).max(512),
    deliveryMode: ConnectorEventDeliveryModeSchema,
    expectedCadenceSeconds: z.number().int().positive().nullable(),
    agentId: z.string().min(1).max(256),
    destination: ConnectorEventDestinationSchema,
    filter: z.record(z.string(), z.unknown()),
    scopeVersion: z.number().int().positive(),
    state: z.enum(['active', 'pending', 'revoked', 'unavailable']),
    /** The newest event's outcome; null before the first event arrives. */
    lastDelivery: ConnectionEventLastDeliverySchema.nullable(),
    /** The one chat an agent-bound notification posts into; null until its first event. */
    chatSessionId: z.string().min(1).max(256).nullable(),
    /** The mini app that receives it instead of an agent (one-wake §10.3); absent for an agent's. */
    miniApp: z
      .object({ id: z.string().min(1).max(256), name: z.string().min(1).max(512) })
      .optional(),
  })
  .strict();
/** Explicit owner receive intent. The server namespaces this idempotency key beneath the owner. */
export const CreateConnectionEventSubscriptionSchema = ConnectorReceiveScopeSchema.omit({
  connectionId: true,
})
  .extend({
    requestId: z.string().uuid(),
    manageExistingTrigger: z.boolean().default(false),
    /**
     * The mini app that receives it (one-wake §10.3), named beside the scope and
     * never inside it. The server then makes it for the owner's DorkBot.
     */
    extensionId: z.string().min(1).max(256).optional(),
  })
  .strict();
/** Write-only BYO signing setup; the response never returns signing or content keys. */
export const ConfigureConnectionEventSourceSchema = z
  .object({ webhookSecret: z.string().min(16).max(4096), publicOrigin: z.string().url() })
  .strict();
/** Notification setup status with no credential references or key material. */
export const ConnectionEventSourceStatusSchema = z
  .object({
    setupMode: z.enum(['managed', 'byo_webhook', 'unavailable']),
    configured: z.boolean(),
    endpoint: z.string().url().nullable(),
    reason: z.string().max(512).nullable(),
    /**
     * The running mini apps that may receive this connection's events, each
     * with the event types it declares (one-wake §10.3). Absent when none can.
     */
    miniApps: z
      .array(
        z
          .object({
            id: z.string().min(1).max(256),
            name: z.string().min(1).max(512),
            // A mini app's manifest declares at most 16 event types per service.
            eventTypes: z.array(z.string().min(1).max(256)).min(1).max(MINI_APP_EVENT_TYPES_MAX),
          })
          .strict()
      )
      .max(CONNECTOR_EVENT_BATCH_LIMIT)
      .optional()
      .describe(
        `Only running mini apps that declare this service's events and hold a read grant for this connection, sorted by name, then id. Each lists at most ${MINI_APP_EVENT_TYPES_MAX} event types. Absent when none qualify.`
      ),
  })
  .strict();
/** Public notification definition page type. */
export type ConnectionEventDefinitionPage = z.infer<typeof ConnectionEventDefinitionPageSchema>;
/** Public notification subscription type. */
export type ConnectionEventSubscription = z.infer<typeof ConnectionEventSubscriptionSchema>;
/** Owner receive creation intent type. */
export type CreateConnectionEventSubscription = z.infer<
  typeof CreateConnectionEventSubscriptionSchema
>;
/** Write-only source setup input type. */
export type ConfigureConnectionEventSource = z.infer<typeof ConfigureConnectionEventSourceSchema>;
/** Public notification source setup type. */
export type ConnectionEventSourceStatus = z.infer<typeof ConnectionEventSourceStatusSchema>;

/** Bounded owner subscription page, including revoked history without provider identifiers. */
export const ConnectionEventSubscriptionPageSchema = z
  .object({
    subscriptions: z.array(ConnectionEventSubscriptionSchema).max(CONNECTOR_EVENT_BATCH_LIMIT),
    nextCursor: z.string().min(1).max(256).optional(),
  })
  .strict();
/** Public notification subscription page type. */
export type ConnectionEventSubscriptionPage = z.infer<typeof ConnectionEventSubscriptionPageSchema>;

/** Strict program query; omitting the canonical agent never widens notification access. */
export const ConnectorAgentEventSubscriptionQuerySchema = z
  .object({
    agentId: z.string().trim().min(1).max(256),
    cursor: z.string().min(1).max(1024).optional(),
    limit: z.coerce.number().int().min(1).max(CONNECTOR_EVENT_BATCH_LIMIT).optional(),
  })
  .strict();

/** Read-only receive-grant projection with the account aliases already visible to that agent. */
export const ConnectorAgentEventSubscriptionSchema = ConnectionEventSubscriptionSchema.omit({
  lastDelivery: true,
  chatSessionId: true,
  miniApp: true,
})
  .extend({
    toolkit: z.string().min(1).max(128),
    label: z.string().max(512),
    state: z.enum(['active', 'unavailable']),
  })
  .strict();

/** Bounded subscription visibility for exactly one canonical agent. */
export const ConnectorAgentEventSubscriptionPageSchema = z
  .object({
    agentId: z.string().min(1).max(256),
    subscriptions: z.array(ConnectorAgentEventSubscriptionSchema).max(CONNECTOR_EVENT_BATCH_LIMIT),
    nextCursor: z.string().min(1).max(1024).optional(),
  })
  .strict()
  .refine(
    (page) => page.subscriptions.every((subscription) => subscription.agentId === page.agentId),
    {
      message: 'Notification access must belong to the selected agent.',
    }
  );

/** Validated read-only agent subscription page. */
export type ConnectorAgentEventSubscriptionPage = z.infer<
  typeof ConnectorAgentEventSubscriptionPageSchema
>;
/** Exact immutable receive approval receipt; it contains no payload or external account reference. */
export const ConnectorEventGrantSelectionSchema = z
  .object({
    subscriptionId: z.string().min(1).max(256),
    scopeVersion: z.number().int().positive(),
    definitionId: z.string().min(1).max(256),
    eventScopeHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
/** Exact durable selection returned by private owner review. */
export type ConnectorEventGrantSelection = z.infer<typeof ConnectorEventGrantSelectionSchema>;
