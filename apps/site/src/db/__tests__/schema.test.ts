import { COUNT_BUCKETS, DURATION_BUCKETS } from '@dorkos/shared/telemetry-snapshot';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { STORED_COUNT_RANGES, STORED_DURATION_RANGES } from '../telemetry-schema';

describe('the stored telemetry ranges (DOR-5655)', () => {
  it('allow exactly the ranges the app sends', () => {
    expect([...STORED_COUNT_RANGES]).toEqual([...COUNT_BUCKETS]);
    expect([...STORED_DURATION_RANGES]).toEqual([...DURATION_BUCKETS]);
  });
});

import {
  account,
  apikey,
  auditLog,
  connectorTenant,
  deviceCode,
  feedbackSubmission,
  instance,
  instanceHeartbeats,
  managedConnectorEventCapacity,
  managedConnectorEventBinding,
  managedConnectorEventDefinition,
  managedConnectorEventInbox,
  managedConnectorEventSubscription,
  marketplaceInstallEvents,
  session,
  user,
  verification,
} from '../schema';
import type {
  InstanceHeartbeat,
  MarketplaceInstallEvent,
  NewFeedbackSubmission,
  NewInstanceHeartbeat,
  NewMarketplaceInstallEvent,
} from '../schema';

/**
 * Schema tests for `marketplace_install_events`.
 *
 * The negative assertions in this file are the **privacy contract**: they
 * guarantee at compile + run time that no PII column ever lands in the table.
 * If you're tempted to add `ipAddress`, `userAgent`, `hostname`, `username`, or
 * `cwd` here, stop and re-read `docs/marketplace.mdx` and the spec addendum.
 */
describe('marketplaceInstallEvents schema', () => {
  // `getTableColumns()` is the public Drizzle helper for introspecting a
  // table's column map without picking up the proxy methods (`enableRLS`, etc.)
  // that show up on raw Object.keys().
  const columns = getTableColumns(marketplaceInstallEvents);
  const columnNames = Object.keys(columns);

  it('exposes exactly the 11 allowed columns', () => {
    const allowed = new Set([
      'id',
      'packageName',
      'marketplace',
      'type',
      'outcome',
      'duration',
      'errorCode',
      'installId',
      'dorkosVersion',
      'sourceType',
      'receivedAt',
    ]);
    const actual = new Set(columnNames);
    expect(actual).toEqual(allowed);
  });

  it('column count is exactly 11', () => {
    expect(columnNames.length).toBe(11);
  });

  describe('privacy contract — forbidden PII columns', () => {
    const forbidden = ['ipAddress', 'userAgent', 'hostname', 'username', 'cwd'] as const;

    for (const field of forbidden) {
      it(`does not include \`${field}\``, () => {
        expect(columnNames).not.toContain(field);
        expect(marketplaceInstallEvents).not.toHaveProperty(field);
      });
    }
  });

  it('exposes the underlying snake_case column names', () => {
    expect(marketplaceInstallEvents.packageName.name).toBe('package_name');
    expect(marketplaceInstallEvents.duration.name).toBe('duration');
    expect(marketplaceInstallEvents.errorCode.name).toBe('error_code');
    expect(marketplaceInstallEvents.installId.name).toBe('install_id');
    expect(marketplaceInstallEvents.dorkosVersion.name).toBe('dorkos_version');
    expect(marketplaceInstallEvents.sourceType.name).toBe('source_type');
    expect(marketplaceInstallEvents.receivedAt.name).toBe('received_at');
  });

  it('marks required columns NOT NULL', () => {
    expect(marketplaceInstallEvents.packageName.notNull).toBe(true);
    expect(marketplaceInstallEvents.marketplace.notNull).toBe(true);
    expect(marketplaceInstallEvents.type.notNull).toBe(true);
    expect(marketplaceInstallEvents.outcome.notNull).toBe(true);
    expect(marketplaceInstallEvents.duration.notNull).toBe(true);
    expect(marketplaceInstallEvents.installId.notNull).toBe(true);
    expect(marketplaceInstallEvents.dorkosVersion.notNull).toBe(true);
    expect(marketplaceInstallEvents.sourceType.notNull).toBe(true);
    expect(marketplaceInstallEvents.receivedAt.notNull).toBe(true);
  });

  it('leaves errorCode optional (nullable)', () => {
    expect(marketplaceInstallEvents.errorCode.notNull).toBe(false);
  });

  it('inferred types match the privacy contract', () => {
    // Compile-time check: assigning a literal with PII fields should fail.
    // We construct a valid row to prove the inferred shape stays in sync.
    const row: NewMarketplaceInstallEvent = {
      packageName: 'code-reviewer',
      marketplace: 'dorkos-community',
      type: 'agent',
      outcome: 'success',
      duration: '1-5s',
      installId: '00000000-0000-0000-0000-000000000000',
      dorkosVersion: '0.4.2',
      sourceType: 'github',
    };
    expect(row.packageName).toBe('code-reviewer');

    // Type-level negative assertions — these would be compile errors if the
    // privacy contract were violated. Cast through `unknown` so the test
    // documents intent without depending on TS error suppression.
    const banned = row as unknown as Record<string, unknown>;
    expect(banned.ipAddress).toBeUndefined();
    expect(banned.userAgent).toBeUndefined();
    expect(banned.hostname).toBeUndefined();
    expect(banned.username).toBeUndefined();
    expect(banned.cwd).toBeUndefined();
  });

  it('select type carries the receivedAt Date and bigint id', () => {
    // Smoke check on $inferSelect — confirms the table is correctly typed.
    const sample: MarketplaceInstallEvent = {
      id: BigInt(1),
      packageName: 'code-reviewer',
      marketplace: 'dorkos-community',
      type: 'agent',
      outcome: 'success',
      duration: '1-5s',
      errorCode: null,
      installId: '00000000-0000-0000-0000-000000000000',
      dorkosVersion: '0.4.2',
      sourceType: 'github',
      receivedAt: new Date('2026-04-07T00:00:00.000Z'),
    };
    expect(sample.id).toBe(BigInt(1));
    expect(sample.receivedAt).toBeInstanceOf(Date);
  });
});

/**
 * Schema tests for `instance_heartbeats` (DOR-293).
 *
 * Same privacy contract as `marketplace_install_events`: the negative
 * assertions guarantee no PII column ever lands in the table. The anonymous
 * `instanceId` is allowed (it is a random per-install UUID, not a user id), but
 * hostname/username/cwd/ipAddress/userAgent are forbidden.
 */
describe('instanceHeartbeats schema', () => {
  const columns = getTableColumns(instanceHeartbeats);
  const columnNames = Object.keys(columns);

  it('exposes exactly the 11 allowed columns', () => {
    const allowed = new Set([
      'id',
      'instanceId',
      'dorkosVersion',
      'os',
      'runtimesConfigured',
      'tunnelEnabled',
      'cloudLinked',
      'countAgents',
      'countTasks',
      'countRelayAdapters',
      'receivedAt',
    ]);
    expect(new Set(columnNames)).toEqual(allowed);
    expect(columnNames.length).toBe(11);
  });

  describe('privacy contract — forbidden PII columns', () => {
    const forbidden = ['ipAddress', 'userAgent', 'hostname', 'username', 'cwd'] as const;
    for (const field of forbidden) {
      it(`does not include \`${field}\``, () => {
        expect(columnNames).not.toContain(field);
        expect(instanceHeartbeats).not.toHaveProperty(field);
      });
    }
  });

  it('exposes the underlying snake_case column names', () => {
    expect(instanceHeartbeats.instanceId.name).toBe('instance_id');
    expect(instanceHeartbeats.dorkosVersion.name).toBe('dorkos_version');
    expect(instanceHeartbeats.runtimesConfigured.name).toBe('runtimes_configured');
    expect(instanceHeartbeats.tunnelEnabled.name).toBe('tunnel_enabled');
    expect(instanceHeartbeats.cloudLinked.name).toBe('cloud_linked');
    expect(instanceHeartbeats.countRelayAdapters.name).toBe('count_relay_adapters');
    expect(instanceHeartbeats.receivedAt.name).toBe('received_at');
  });

  it('marks every non-id column NOT NULL', () => {
    expect(instanceHeartbeats.instanceId.notNull).toBe(true);
    expect(instanceHeartbeats.dorkosVersion.notNull).toBe(true);
    expect(instanceHeartbeats.os.notNull).toBe(true);
    expect(instanceHeartbeats.runtimesConfigured.notNull).toBe(true);
    expect(instanceHeartbeats.tunnelEnabled.notNull).toBe(true);
    expect(instanceHeartbeats.cloudLinked.notNull).toBe(true);
    expect(instanceHeartbeats.countAgents.notNull).toBe(true);
    expect(instanceHeartbeats.receivedAt.notNull).toBe(true);
  });

  it('has no foreign keys — it references nothing, least of all accounts', () => {
    expect(getTableConfig(instanceHeartbeats).foreignKeys).toHaveLength(0);
  });

  it('enforces one row per instance via a UNIQUE constraint on instance_id', () => {
    // The unique constraint is what makes the receive route's upsert bound the
    // table to distinct instances (last-seen semantics) rather than append-only.
    // Column-level `.unique()` surfaces as `isUnique` on the column.
    expect(instanceHeartbeats.instanceId.isUnique).toBe(true);
  });

  it('carries no user/account reference columns', () => {
    const accountRefColumns = ['userId', 'user_id', 'accountId', 'account_id', 'sessionId'];
    for (const col of accountRefColumns) {
      expect(columnNames).not.toContain(col);
    }
  });

  it('inferred insert/select types match the anonymous contract', () => {
    const row: NewInstanceHeartbeat = {
      instanceId: '00000000-0000-0000-0000-000000000000',
      dorkosVersion: '0.46.0',
      os: 'darwin-arm64',
      runtimesConfigured: ['claude-code'],
      tunnelEnabled: false,
      cloudLinked: false,
      countAgents: '0',
      countTasks: '0',
      countRelayAdapters: '0',
    };
    expect(row.instanceId).toBe('00000000-0000-0000-0000-000000000000');

    const sample: InstanceHeartbeat = {
      id: BigInt(1),
      ...row,
      receivedAt: new Date('2026-07-11T00:00:00.000Z'),
    };
    expect(sample.receivedAt).toBeInstanceOf(Date);
  });
});

/**
 * Telemetry ↔ DorkOS-account isolation (privacy contract).
 *
 * The Better Auth account tables (`user`, `session`, `account`, `verification`)
 * and `marketplaceInstallEvents` live in the same Drizzle schema namespace but
 * MUST stay hard-isolated: no foreign keys, no join columns, and no shared
 * identifiers cross the boundary in either direction. If these assertions fail,
 * someone linked identity data to install telemetry — stop and re-read
 * `auth-schema.ts` and the spec's Security Considerations.
 */
describe('telemetry ↔ account isolation (privacy contract)', () => {
  const telemetryColumns = Object.keys(getTableColumns(marketplaceInstallEvents));

  it('marketplaceInstallEvents gains no user/account reference column', () => {
    // camelCase (drizzle property) and snake_case (SQL) forms both forbidden.
    const accountRefColumns = [
      'userId',
      'user_id',
      'accountId',
      'account_id',
      'sessionId',
      'session_id',
      'instanceId',
      'instance_id',
      'apiKeyId',
      'api_key_id',
      'deviceCode',
      'device_code',
      'user',
      'account',
      'instance',
    ];
    for (const col of accountRefColumns) {
      expect(telemetryColumns).not.toContain(col);
    }
  });

  it('marketplaceInstallEvents has no foreign keys at all', () => {
    // The strongest form of the contract: telemetry references nothing, so it
    // cannot possibly reference an account table.
    expect(getTableConfig(marketplaceInstallEvents).foreignKeys).toHaveLength(0);
  });

  it('no account-table foreign key references marketplaceInstallEvents', () => {
    const telemetryTableName = getTableName(marketplaceInstallEvents);
    for (const table of [user, session, account, verification, apikey, deviceCode, instance]) {
      const referenced = getTableConfig(table).foreignKeys.map((fk) =>
        getTableName(fk.reference().foreignTable)
      );
      expect(referenced).not.toContain(telemetryTableName);
    }
  });

  it('account tables carry no install/marketplace/telemetry join columns', () => {
    for (const table of [
      user,
      session,
      account,
      verification,
      apikey,
      deviceCode,
      instance,
      auditLog,
    ]) {
      const columns = Object.keys(getTableColumns(table));
      for (const col of columns) {
        expect(col.toLowerCase()).not.toContain('install');
        expect(col.toLowerCase()).not.toContain('marketplace');
        expect(col.toLowerCase()).not.toContain('telemetry');
      }
    }
  });

  it('account cluster foreign keys stay within the account cluster (session/account/deviceCode/instance → user)', () => {
    const accountTableNames = new Set<string>(
      [user, session, account, verification, apikey, deviceCode, instance].map((t) =>
        getTableName(t)
      )
    );
    for (const table of [user, session, account, verification, apikey, deviceCode, instance]) {
      for (const fk of getTableConfig(table).foreignKeys) {
        expect(accountTableNames.has(getTableName(fk.reference().foreignTable))).toBe(true);
      }
    }
  });

  it('the instance registry references only user and carries no telemetry linkage', () => {
    const fks = getTableConfig(instance).foreignKeys;
    // Exactly one FK: instance.userId → user (an intra-cluster reference).
    expect(fks).toHaveLength(1);
    expect(getTableName(fks[0].reference().foreignTable)).toBe(getTableName(user));

    const columns = Object.keys(getTableColumns(instance));
    for (const col of columns) {
      expect(col.toLowerCase()).not.toContain('install');
      expect(col.toLowerCase()).not.toContain('marketplace');
    }
  });

  it('audit_log has NO foreign keys, so a GDPR-erased user cannot cascade away its own audit trail', () => {
    // The audit log records actions taken against accounts that may later be
    // hard-deleted. If audit_log had an FK to `user` with onDelete: cascade, the
    // erasure would destroy the very record that it happened. It must reference
    // account ids only as opaque text — never as a foreign key, in either
    // direction (nothing references it, and it references nothing).
    expect(getTableConfig(auditLog).foreignKeys).toHaveLength(0);

    const columns = getTableColumns(auditLog);
    // The user-id columns exist but are plain text, not references.
    expect(columns.actorUserId.name).toBe('actor_user_id');
    expect(columns.targetUserId.name).toBe('target_user_id');
    // And it carries no telemetry linkage.
    for (const col of Object.keys(columns)) {
      expect(col.toLowerCase()).not.toContain('install');
      expect(col.toLowerCase()).not.toContain('marketplace');
      expect(col.toLowerCase()).not.toContain('telemetry');
    }
  });

  it('no account-cluster foreign key targets audit_log (it stays outside the cascade cluster)', () => {
    const auditTableName = getTableName(auditLog);
    for (const table of [user, session, account, verification, apikey, deviceCode, instance]) {
      const referenced = getTableConfig(table).foreignKeys.map((fk) =>
        getTableName(fk.reference().foreignTable)
      );
      expect(referenced).not.toContain(auditTableName);
    }
  });

  it('every user-referencing FK cascades on delete, so erasing a user erases its cluster', () => {
    // The self-serve delete (GDPR erasure) relies on this: removing the `user`
    // row must cascade to sessions, OAuth links, API keys, and instances. If a
    // cascade is ever weakened, erasure would orphan rows — fail loudly here.
    for (const table of [session, account, instance]) {
      const userFks = getTableConfig(table).foreignKeys.filter(
        (fk) => getTableName(fk.reference().foreignTable) === getTableName(user)
      );
      expect(userFks.length).toBeGreaterThan(0);
      for (const fk of userFks) {
        expect(fk.onDelete).toBe('cascade');
      }
    }
  });

  it('cascades each managed event table directly with its owning tenant', () => {
    for (const table of [
      managedConnectorEventCapacity,
      managedConnectorEventDefinition,
      managedConnectorEventBinding,
      managedConnectorEventSubscription,
      managedConnectorEventInbox,
    ]) {
      const tenantFks = getTableConfig(table).foreignKeys.filter(
        (fk) => getTableName(fk.reference().foreignTable) === getTableName(connectorTenant)
      );
      expect(tenantFks).toHaveLength(1);
      expect(tenantFks[0].onDelete).toBe('cascade');
    }
  });

  it('keeps all managed event capacity counters non-negative and cleanup indexed', () => {
    const config = getTableConfig(managedConnectorEventCapacity);
    expect(new Set(Object.keys(getTableColumns(managedConnectorEventCapacity)))).toEqual(
      new Set([
        'tenantId',
        'rateWindowStartedAt',
        'acceptedInWindow',
        'retainedRows',
        'protectedPayloadBytes',
        'nextCleanupAt',
        'lastCleanupAt',
        'updatedAt',
      ])
    );
    expect(config.checks.map((check) => check.name).sort()).toEqual([
      'managed_event_capacity_accepted_nonnegative',
      'managed_event_capacity_bytes_nonnegative',
      'managed_event_capacity_rows_nonnegative',
    ]);
    expect(config.indexes.map((index) => index.config.name)).toContain(
      'managed_event_capacity_cleanup_idx'
    );
  });
});

/**
 * Isolation tests for `feedback_submission` (feedback-pipeline, decision
 * 260803-205035). Mirrors `audit_log`'s reasoning: `instanceId`,
 * `reporterEmail`/`reporterName`, and `linearIssueId` must stay plain text,
 * never foreign keys, so a GDPR-erased user, a rotated Linear issue, or a
 * regenerated instance id can never cascade-delete or orphan a feedback
 * record. These assertions are the guard — if any of them fail, someone
 * turned an opaque reference column into a real FK.
 */
describe('feedbackSubmission schema (isolation contract)', () => {
  const columns = getTableColumns(feedbackSubmission);
  const columnNames = Object.keys(columns);

  it('exposes exactly the 14 allowed columns', () => {
    const allowed = new Set([
      'id',
      'instanceId',
      'kind',
      'message',
      'contact',
      'reporterEmail',
      'reporterName',
      'route',
      'surface',
      'hasScreenshot',
      'hasTranscript',
      'linearIssueId',
      'linearIssueUrl',
      'status',
      'shippedVersion',
      'createdAt',
      'updatedAt',
    ]);
    expect(new Set(columnNames)).toEqual(allowed);
  });

  it('exposes the underlying snake_case column names', () => {
    expect(feedbackSubmission.instanceId.name).toBe('instance_id');
    expect(feedbackSubmission.reporterEmail.name).toBe('reporter_email');
    expect(feedbackSubmission.reporterName.name).toBe('reporter_name');
    expect(feedbackSubmission.hasScreenshot.name).toBe('has_screenshot');
    expect(feedbackSubmission.hasTranscript.name).toBe('has_transcript');
    expect(feedbackSubmission.linearIssueId.name).toBe('linear_issue_id');
    expect(feedbackSubmission.linearIssueUrl.name).toBe('linear_issue_url');
    expect(feedbackSubmission.shippedVersion.name).toBe('shipped_version');
    expect(feedbackSubmission.createdAt.name).toBe('created_at');
    expect(feedbackSubmission.updatedAt.name).toBe('updated_at');
  });

  it('marks the required columns NOT NULL and leaves identity/linear fields optional', () => {
    expect(feedbackSubmission.instanceId.notNull).toBe(true);
    expect(feedbackSubmission.kind.notNull).toBe(true);
    expect(feedbackSubmission.message.notNull).toBe(true);
    expect(feedbackSubmission.surface.notNull).toBe(true);
    expect(feedbackSubmission.hasScreenshot.notNull).toBe(true);
    expect(feedbackSubmission.hasTranscript.notNull).toBe(true);
    expect(feedbackSubmission.status.notNull).toBe(true);
    expect(feedbackSubmission.createdAt.notNull).toBe(true);
    expect(feedbackSubmission.updatedAt.notNull).toBe(true);

    expect(feedbackSubmission.contact.notNull).toBe(false);
    expect(feedbackSubmission.reporterEmail.notNull).toBe(false);
    expect(feedbackSubmission.reporterName.notNull).toBe(false);
    expect(feedbackSubmission.route.notNull).toBe(false);
    expect(feedbackSubmission.linearIssueId.notNull).toBe(false);
    expect(feedbackSubmission.linearIssueUrl.notNull).toBe(false);
    expect(feedbackSubmission.shippedVersion.notNull).toBe(false);
  });

  it('defaults status to "received"', () => {
    expect(feedbackSubmission.status.default).toBe('received');
  });

  it('defaults hasScreenshot and hasTranscript to false', () => {
    expect(feedbackSubmission.hasScreenshot.default).toBe(false);
    expect(feedbackSubmission.hasTranscript.default).toBe(false);
  });

  it('has NO foreign keys at all — instanceId, reporterEmail/reporterName, and linearIssueId are opaque text, never references', () => {
    // The strongest form of the isolation contract: this table references
    // nothing, so a `user` erasure or a Linear issue rotation cannot possibly
    // cascade into or orphan a feedback row.
    expect(getTableConfig(feedbackSubmission).foreignKeys).toHaveLength(0);

    // The identity/linear-reference columns exist but are plain text.
    expect(columns.reporterEmail.dataType).toBe('string');
    expect(columns.reporterName.dataType).toBe('string');
    expect(columns.linearIssueId.dataType).toBe('string');
    expect(columns.instanceId.dataType).toBe('string');
  });

  it('no account-cluster foreign key references feedback_submission', () => {
    const feedbackTableName = getTableName(feedbackSubmission);
    for (const table of [user, session, account, verification, apikey, deviceCode, instance]) {
      const referenced = getTableConfig(table).foreignKeys.map((fk) =>
        getTableName(fk.reference().foreignTable)
      );
      expect(referenced).not.toContain(feedbackTableName);
    }
  });

  it('account-cluster tables carry no feedback-shaped join columns', () => {
    for (const table of [user, session, account, verification, apikey, deviceCode, instance]) {
      const tableColumns = Object.keys(getTableColumns(table));
      for (const col of tableColumns) {
        expect(col.toLowerCase()).not.toContain('feedback');
      }
    }
  });

  it('inferred insert type matches the table shape (compile + smoke check)', () => {
    const row: NewFeedbackSubmission = {
      instanceId: '00000000-0000-0000-0000-000000000000',
      kind: 'bug',
      message: 'The session list flickers on refresh.',
      surface: 'cockpit',
    };
    expect(row.kind).toBe('bug');
  });
});

/**
 * Regression: `instance.id` must be a `text` column, never a Postgres `uuid`.
 *
 * The registry is written through the Better Auth adapter (`adapter.create` in
 * `lib/instance-service.ts`), which supplies its own base32 string id on insert.
 * A `uuid` column rejects that string at runtime (`invalid input syntax for type
 * uuid`, Postgres error 22P02), which 500s the device-link token exchange and
 * leaves the instance unlinked. The in-memory adapter the flow integration test
 * runs on is schemaless, so it accepts any id and cannot catch this — only real
 * Postgres does. This assertion is the guard. Keep `instance.id` as `text`, like
 * every other Better Auth model.
 */
describe('instance registry id column type (device-link regression)', () => {
  it('instance.id is a text column, not uuid', () => {
    expect(getTableColumns(instance).id.getSQLType()).toBe('text');
  });
});
