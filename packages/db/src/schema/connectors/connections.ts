/** Durable local connector identity, authority, and migration schema. */
import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

/** One configured provider instance and payer. */
export const connectorProviderInstances = sqliteTable(
  'connector_provider_instances',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    mode: text('mode', { enum: ['managed', 'byo'] }).notNull(),
    displayName: text('display_name').notNull(),
    custody: text('custody', { enum: ['managed', 'self-host', 'external'] }).notNull(),
    capabilityJson: text('capability_json').notNull(),
    credentialRef: text('credential_ref'),
    executionConfigDigest: text('execution_config_digest'),
    executionConfigGeneration: integer('execution_config_generation').notNull().default(0),
    /** Verified account or installation that owns this configured instance. */
    ownerKind: text('owner_kind', { enum: ['user', 'local_install'] }),
    /** Stable user or installation id; null only on unresolved historical rows. */
    ownerId: text('owner_id'),
    status: text('status', { enum: ['available', 'unavailable', 'migration_failed'] }).notNull(),
    error: text('error'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('connector_provider_instances_type_idx').on(table.type)]
);

/** Stable DorkOS connection with a private provider account binding. */
export const connections = sqliteTable(
  'connections',
  {
    id: text('id').primaryKey(),
    providerInstanceId: text('provider_instance_id')
      .notNull()
      .references(() => connectorProviderInstances.id),
    externalAccountRef: text('external_account_ref').notNull(),
    toolkit: text('toolkit').notNull(),
    label: text('label').notNull(),
    identityHint: text('identity_hint'),
    status: text('status', {
      enum: ['active', 'expired', 'revoked', 'pending'],
    }).notNull(),
    /** Local tombstone that provider inventory cannot clear. */
    lifecycleState: text('lifecycle_state', { enum: ['connected', 'disconnected'] })
      .notNull()
      .default('connected'),
    /** Owner removal hides the disconnected row while retaining history and cleanup. */
    removedAt: text('removed_at'),
    /** Durable provider cleanup acknowledgement; unknown historical cleanup never opens replacement. */
    externalCleanupState: text('external_cleanup_state', {
      enum: ['not_required', 'pending', 'complete', 'failed', 'unknown'],
    })
      .notNull()
      .default('not_required'),
    /** Monotonic cleanup/removal generation captured by owner authentication claims. */
    cleanupGeneration: integer('cleanup_generation').notNull().default(0),
    /** Operator pause, kept separate from provider-reported authentication status. */
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    /**
     * Who paused a connected account: `owner` for a pause the person (or a
     * program they approved) chose, `sign_in` while a "Sign in again" holds it
     * paused. A sign-in that fails or is abandoned lifts only its own pause.
     * `null` when the account isn't paused.
     */
    pausedBy: text('paused_by', { enum: ['owner', 'sign_in'] }),
    /**
     * Why a disconnected account was closed when the person didn't close it:
     * `service_gone` when the service said the account no longer exists.
     */
    closedBecause: text('closed_because', { enum: ['service_gone'] }),
    /** Failed tries at removing a disconnected account's access at the service. */
    externalCleanupAttempts: integer('external_cleanup_attempts').notNull().default(0),
    /** When DorkOS next tries removing its access at the service on its own. */
    externalCleanupRetryAt: text('external_cleanup_retry_at'),
    /**
     * The setup fingerprint (own key) the account was reached through when it
     * was disconnected. Its access at the service is ended only through that
     * same key: a different key can't see it, so its "not found" proves nothing.
     */
    externalCleanupKey: text('external_cleanup_key'),
    /**
     * The setup fingerprint (own key) this account was last seen under: when
     * it was connected, or when a listing under that key included it. A key
     * from another project never sees the account, so this says which key can
     * end its access at the service.
     */
    accountKey: text('account_key'),
    authConfigRef: text('auth_config_ref'),
    grantReconciliationStatus: text('grant_reconciliation_status', {
      enum: ['ready', 'migration_needs_reconcile'],
    })
      .notNull()
      .default('migration_needs_reconcile'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    lastVerifiedAt: text('last_verified_at'),
    /**
     * A person's choice that an agent whose turn read only this account may write back to it
     * without asking (DOR-4794). Off by default. Only a person sets it, through an operator-only
     * route: no agent tool, capability or management action can.
     */
    writesBackUnasked: integer('writes_back_unasked', { mode: 'boolean' }).notNull().default(false),
    /**
     * When the person turned {@link connections.writesBackUnasked} on, confirming the app sends
     * nothing it holds somewhere else on its own (DorkOS can't see an app's own syncs). Null
     * while it is off.
     */
    writesBackAttestedAt: text('writes_back_attested_at'),
    /**
     * When the person let agents they made change issues and comments in this account without
     * asking, confirming that nothing posted there leaves the team. Null while that is off. It is
     * a separate choice from {@link connections.writesBackUnasked}: neither ever sets the other.
     * Only a person sets it, through the same operator-only route. A new sign-in clears it.
     */
    teamWritesConfirmedAt: text('team_writes_confirmed_at'),
    /**
     * When DorkOS first found that this account's issues don't read as synced elsewhere, so
     * {@link connections.teamWritesConfirmedAt} could be offered. A record only: whether it can be
     * turned on is worked out from `connector_sync_results` each time.
     */
    teamWritesReadyAt: text('team_writes_ready_at'),
    /**
     * When the person first answered that offer, by dismissing it or by turning the switch on. An
     * answered offer doesn't come back; only a new sign-in clears it. Null while they haven't.
     */
    teamWritesDismissedAt: text('team_writes_dismissed_at'),
  },
  (table) => [
    uniqueIndex('connections_instance_external_ref_unique')
      .on(table.providerInstanceId, table.externalAccountRef)
      .where(sql`${table.removedAt} IS NULL`),
    index('connections_toolkit_idx').on(table.toolkit),
  ]
);

/** Immutable provider operation schema and security classification. */
export const connectorOperationRevisions = sqliteTable(
  'connector_operation_revisions',
  {
    id: text('id').primaryKey(),
    providerInstanceId: text('provider_instance_id')
      .notNull()
      .references(() => connectorProviderInstances.id),
    toolkit: text('toolkit').notNull(),
    operationSlug: text('operation_slug').notNull(),
    toolkitVersion: text('toolkit_version').notNull(),
    schemaHash: text('schema_hash').notNull(),
    capabilityClassification: text('capability_classification', {
      enum: ['read', 'write', 'destructive'],
    }).notNull(),
    retryPolicy: text('retry_policy', {
      enum: ['never', 'provider_idempotency_key'],
    })
      .notNull()
      .default('never'),
    /** Immutable upstream revision identity; empty for providers without revision references. */
    providerRevisionRef: text('provider_revision_ref').notNull().default(''),
    inputSchemaJson: text('input_schema_json').notNull(),
    discoveredAt: text('discovered_at').notNull(),
  },
  (table) => [
    uniqueIndex('connector_operation_revision_fingerprint_unique').on(
      table.providerInstanceId,
      table.toolkit,
      table.operationSlug,
      table.toolkitVersion,
      table.schemaHash,
      table.capabilityClassification,
      table.retryPolicy,
      table.providerRevisionRef
    ),
  ]
);

/**
 * Explicit grant of one immutable operation revision to an agent, a session,
 * every agent the connection's owner has (ADR 260926-192625), or one
 * extension's server code (DOR-3547).
 *
 * An `every_agent` row carries the fixed subject id {@link EVERY_AGENT_GRANT_SUBJECT_ID}
 * and a null `agent_id`, so removing one agent (which revokes by `agent_id`)
 * never touches it, while revoking by `connection_id` (disconnect) always does.
 *
 * An `extension` row names its extension in the typed `extension_id` column,
 * never in `agent_id`, and its `subject_id` is that same id. The database
 * itself refuses a row that breaks this, in either direction, with triggers
 * the migration adds (SQLite can't add a `CHECK` to an existing table), so a
 * raw insert can't name an agent into an extension's grant or the reverse.
 */
export const connectionOperationGrants = sqliteTable(
  'connection_operation_grants',
  {
    id: text('id').primaryKey(),
    subjectType: text('subject_type', {
      enum: ['agent', 'session', 'every_agent', 'extension'],
    }).notNull(),
    subjectId: text('subject_id').notNull(),
    /** The one agent a row speaks for; null on an `every_agent` or `extension` row. */
    agentId: text('agent_id'),
    /** The extension an `extension` row covers; null on every other row. */
    extensionId: text('extension_id'),
    connectionId: text('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    operationRevisionId: text('operation_revision_id')
      .notNull()
      .references(() => connectorOperationRevisions.id),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    revokedAt: text('revoked_at'),
  },
  (table) => [
    uniqueIndex('connection_operation_grants_subject_revision_unique').on(
      table.subjectType,
      table.subjectId,
      table.connectionId,
      table.operationRevisionId
    ),
    index('connection_operation_grants_agent_idx').on(table.agentId),
    index('connection_operation_grants_extension_idx').on(table.extensionId),
    index('connection_operation_grants_connection_revision_idx').on(
      table.connectionId,
      table.operationRevisionId
    ),
  ]
);

/** The one subject id every owner-wide `every_agent` grant row carries. */
export const EVERY_AGENT_GRANT_SUBJECT_ID = 'every_agent';

/**
 * The access level the owner chose for an agent, or for every agent, on one
 * connection (ADR 260929-071355). A row here is the owner's intent: "Read"
 * means every action the app lets agents read, now and as the app changes. The
 * grant rows in {@link connectionOperationGrants} stay the only thing access is
 * checked against; they are re-derived from this level and the current catalog
 * every time the catalog is read, and never cover more than the level's
 * classes. A subject with grants and no row here holds exact actions, which
 * stay exactly as chosen.
 *
 * Subjects match {@link connectionOperationGrants}: an `every_agent` row carries
 * {@link EVERY_AGENT_GRANT_SUBJECT_ID} and a null `agent_id`.
 */
export const connectionAccessLevels = sqliteTable(
  'connection_access_levels',
  {
    subjectType: text('subject_type', { enum: ['agent', 'every_agent'] }).notNull(),
    subjectId: text('subject_id').notNull(),
    /** The one agent a row speaks for; null only on an `every_agent` row. */
    agentId: text('agent_id'),
    connectionId: text('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    level: text('level', { enum: ['read', 'read-write'] }).notNull(),
    createdBy: text('created_by').notNull(),
    updatedAt: text('updated_at').notNull(),
    /**
     * The hosted command DorkOS staged on its own to follow the app, while it
     * is the latest one for this level. Hosted authority refusing THAT command
     * keeps the level (the next pass sends it again); refusing a change the
     * owner made ends it. Null once the owner chooses again.
     */
    followerCommandId: text('follower_command_id'),
  },
  (table) => [
    primaryKey({ columns: [table.subjectType, table.subjectId, table.connectionId] }),
    index('connection_access_levels_agent_idx').on(table.agentId),
    index('connection_access_levels_connection_idx').on(table.connectionId),
  ]
);

/**
 * When DorkOS last followed one connection's levels on its own, and under
 * which DorkOS version (ADR 260929-071355). A boot inside the follow interval
 * skips a connection it followed recently, unless DorkOS was updated since:
 * a new version can classify actions differently.
 */
export const connectionLevelFollows = sqliteTable('connection_level_follows', {
  connectionId: text('connection_id')
    .primaryKey()
    .references(() => connections.id, { onDelete: 'cascade' }),
  followedAt: text('followed_at').notNull(),
  appVersion: text('app_version').notNull(),
});

/** Canonical stable replacement for legacy agent account attachments. */
export const agentConnectionAttachments = sqliteTable(
  'agent_connection_attachments',
  {
    agentId: text('agent_id').notNull(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    attachedAt: text('attached_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.connectionId] }),
    index('agent_connection_attachments_connection_idx').on(table.connectionId),
  ]
);

/** Canonical attached/detached session precedence record. */
export const sessionConnectionOverrides = sqliteTable(
  'session_connection_overrides',
  {
    sessionId: text('session_id').notNull(),
    agentId: text('agent_id'),
    connectionId: text('connection_id')
      .notNull()
      .references(() => connections.id, { onDelete: 'cascade' }),
    state: text('state', { enum: ['attached', 'detached'] }).notNull(),
    needsReconciliation: integer('needs_reconciliation', { mode: 'boolean' })
      .notNull()
      .default(false),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.connectionId] }),
    index('session_connection_overrides_agent_idx').on(table.agentId),
    index('session_connection_overrides_connection_idx').on(table.connectionId),
  ]
);

/**
 * Removed agent ids whose retained legacy consent rows must never be backfilled.
 *
 * This marker deliberately has no agent foreign key: it must survive removal
 * and only fences the one-way legacy migration. A later explicit attachment or
 * grant for a re-registered agent is canonical data and remains allowed.
 */
export const connectorLegacyAgentRevocations = sqliteTable('connector_legacy_agent_revocations', {
  agentId: text('agent_id').primaryKey(),
  revokedAt: text('revoked_at').notNull(),
});

/** Completed connector application backfills, distinct from Drizzle's ledger. */
export const connectorApplicationMigrations = sqliteTable('connector_application_migrations', {
  version: integer('version').primaryKey(),
  state: text('state', { enum: ['claimed', 'complete'] }).notNull(),
  startedAt: text('started_at').notNull(),
  completedAt: text('completed_at'),
});
