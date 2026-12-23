/** Durable connector event subscription, inbox, and audit schema. */
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { connections, connectorProviderInstances } from './connections.js';

/** Immutable event definition reviewed independently from operation grants. */
export const connectorEventDefinitions = sqliteTable(
  'connector_event_definitions',
  {
    id: text('id').primaryKey(),
    providerInstanceId: text('provider_instance_id')
      .notNull()
      .references(() => connectorProviderInstances.id),
    toolkit: text('toolkit').notNull(),
    eventType: text('event_type').notNull(),
    toolkitVersion: text('toolkit_version').notNull(),
    definitionHash: text('definition_hash').notNull(),
    providerDefinitionRef: text('provider_definition_ref').notNull().default(''),
    definitionJson: text('definition_json').notNull(),
    current: integer('current', { mode: 'boolean' }).notNull().default(true),
    discoveredAt: text('discovered_at').notNull(),
  },
  (table) => [
    index('connector_event_definitions_scope_idx').on(
      table.providerInstanceId,
      table.toolkit,
      table.eventType
    ),
  ]
);

/** Separate event secrets and endpoint setup; values are credential references only. */
export const connectorEventProviderSettings = sqliteTable('connector_event_provider_settings', {
  providerInstanceId: text('provider_instance_id')
    .primaryKey()
    .references(() => connectorProviderInstances.id),
  webhookSecretRef: text('webhook_secret_ref').notNull(),
  payloadKeyRef: text('payload_key_ref').notNull(),
  publicEndpoint: text('public_endpoint').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/** Private physical trigger shared by transactional logical subscriber references. */
export const connectorEventBindings = sqliteTable(
  'connector_event_bindings',
  {
    id: text('id').primaryKey(),
    providerInstanceId: text('provider_instance_id')
      .notNull()
      .references(() => connectorProviderInstances.id),
    providerGeneration: integer('provider_generation').notNull(),
    externalAccountRef: text('external_account_ref').notNull(),
    definitionId: text('definition_id')
      .notNull()
      .references(() => connectorEventDefinitions.id),
    filterHash: text('filter_hash').notNull(),
    filterJson: text('filter_json').notNull(),
    providerTriggerRef: text('provider_trigger_ref'),
    providerTriggerUuid: text('provider_trigger_uuid'),
    externalAccountUuid: text('external_account_uuid'),
    ownership: text('ownership', { enum: ['borrowed', 'operator_managed', 'managed_project'] })
      .notNull()
      .default('borrowed'),
    state: text('state', { enum: ['pending', 'ready', 'outcome_unknown', 'retired'] })
      .notNull()
      .default('pending'),
    leaseOwner: text('lease_owner'),
    leasedUntil: text('leased_until'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('connector_event_binding_scope_unique').on(
      table.providerInstanceId,
      table.providerGeneration,
      table.externalAccountRef,
      table.definitionId,
      table.filterHash
    ),
    index('connector_event_binding_trigger_idx').on(
      table.providerInstanceId,
      table.providerTriggerRef
    ),
  ]
);

/** Explicit event subscription owned by one connection and agent. */
export const connectorEventSubscriptions = sqliteTable(
  'connector_event_subscriptions',
  {
    id: text('id').primaryKey(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    agentId: text('agent_id').notNull(),
    destinationKind: text('destination_kind', { enum: ['agent', 'room', 'channel'] }).notNull(),
    destinationId: text('destination_id').notNull(),
    eventType: text('event_type').notNull(),
    definitionId: text('definition_id').references(() => connectorEventDefinitions.id),
    bindingId: text('binding_id').references(() => connectorEventBindings.id),
    scopeVersion: integer('scope_version').notNull().default(1),
    revokedAt: text('revoked_at'),
    filterJson: text('filter_json').notNull(),
    filterHash: text('filter_hash').notNull(),
    deliveryMode: text('delivery_mode').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    // The one chat an agent-bound notification posts into, so every event lands
    // in the same conversation instead of opening a new one each time. NULL until
    // the first delivery; replaced only when the agent's runtime or folder moves
    // and the old chat can no longer carry it.
    sessionId: text('session_id'),
    // Set when the owner removes the notification. Revoking closes authority;
    // this only takes the row off the owner's list, while any cleanup still owed
    // at the service keeps reading the revoked row. Cleared by a fresh setup of
    // the same scope.
    removedAt: text('removed_at'),
    // The mini app this subscription's events go to instead of the agent (spec
    // `one-wake-and-watchers` §10.3), or '' for an ordinary subscription. Set
    // once when the row is created and never updated, so a routed subscription
    // can never fall back into an agent's chat. Part of the scope key: a routed
    // row never shares a row with DorkBot's own subscription or another app's.
    routedExtensionId: text('routed_extension_id').notNull().default(''),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('connector_event_subscription_scope_unique').on(
      table.connectionId,
      table.eventType,
      table.agentId,
      table.destinationKind,
      table.destinationId,
      table.filterHash,
      table.routedExtensionId
    ),
    index('connector_event_subscriptions_agent_idx').on(table.agentId),
  ]
);

/** Durable protected provider event and retry/lease state. */
export const connectorEventInbox = sqliteTable(
  'connector_event_inbox',
  {
    id: text('id').primaryKey(),
    providerInstanceId: text('provider_instance_id')
      .notNull()
      .references(() => connectorProviderInstances.id),
    subscriptionId: text('subscription_id')
      .notNull()
      .references(() => connectorEventSubscriptions.id, { onDelete: 'cascade' }),
    providerEventId: text('provider_event_id').notNull(),
    subscriptionVersion: integer('subscription_version').notNull().default(1),
    payloadSchemaVersion: integer('payload_schema_version').notNull(),
    normalizedPayload: text('normalized_payload').notNull(),
    payloadProtection: text('payload_protection', { enum: ['minimized', 'encrypted'] }).notNull(),
    state: text('state', {
      enum: ['received', 'leased', 'dispatched', 'completed', 'failed', 'expired'],
    }).notNull(),
    attemptCount: integer('attempt_count').notNull().default(0),
    nextAttemptAt: text('next_attempt_at'),
    expiresAt: text('expires_at').notNull(),
    leaseOwner: text('lease_owner'),
    leaseBootEpoch: text('lease_boot_epoch'),
    leasedUntil: text('leased_until'),
    receivedAt: text('received_at').notNull(),
    dispatchedAt: text('dispatched_at'),
    completedAt: text('completed_at'),
    failureCode: text('failure_code'),
  },
  (table) => [
    uniqueIndex('connector_event_inbox_provider_dedupe_unique').on(
      table.providerInstanceId,
      table.subscriptionId,
      table.providerEventId
    ),
    // The owner's list reads each notification's newest event by this pair.
    index('connector_event_inbox_subscription_received_idx').on(
      table.subscriptionId,
      table.receivedAt
    ),
    index('connector_event_inbox_claim_idx').on(
      table.providerInstanceId,
      table.state,
      table.nextAttemptAt,
      table.leasedUntil,
      table.expiresAt
    ),
  ]
);

/** Payload-free append-only audit of inbox delivery transitions. */
export const connectorEventReceipts = sqliteTable(
  'connector_event_receipts',
  {
    id: text('id').primaryKey(),
    inboxId: text('inbox_id')
      .notNull()
      .references(() => connectorEventInbox.id, { onDelete: 'cascade' }),
    subscriptionId: text('subscription_id').notNull(),
    providerEventId: text('provider_event_id').notNull(),
    state: text('state').notNull(),
    recordedAt: text('recorded_at').notNull(),
    destinationReceiptId: text('destination_receipt_id'),
    failureCode: text('failure_code'),
  },
  (table) => [
    index('connector_event_receipts_inbox_idx').on(table.inboxId, table.recordedAt),
    index('connector_event_receipts_subscription_event_idx').on(
      table.subscriptionId,
      table.providerEventId
    ),
  ]
);

/**
 * Immutable owner-review selections; retries cannot recreate or resurrect consent.
 * The one deletion: an agent-request answer taken back (its updates couldn't be
 * set up) puts every subscription it selected back as it was, then drops its
 * row, so the person can pick a different set under the same review
 * (`ConnectorEventGrantService.withdraw`).
 */
export const connectorEventConsentCommands = sqliteTable(
  'connector_event_consent_commands',
  {
    ownerKind: text('owner_kind', { enum: ['user', 'local_install'] }).notNull(),
    ownerId: text('owner_id').notNull(),
    reviewId: text('review_id').notNull(),
    requestHash: text('request_hash').notNull(),
    selectionsJson: text('selections_json').notNull(),
    /** Bounded maintenance retry; immutable review identity and selections never change. */
    recoveryAfter: text('recovery_after'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.ownerKind, table.ownerId, table.reviewId] }),
    index('connector_event_consent_recovery_idx').on(table.recoveryAfter, table.createdAt),
  ]
);
