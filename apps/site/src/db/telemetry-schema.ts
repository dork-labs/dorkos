/**
 * Anonymous product telemetry tables for the apps/site Neon Postgres database.
 *
 * This file is the **privacy contract** for install telemetry and heartbeats.
 * Adding a column here is the single chokepoint for what we are allowed to
 * collect — the ESLint config and `__tests__/schema.test.ts` enforce that no
 * field which could identify a user (IP address, user agent, hostname,
 * username, working directory, etc.) ever lands here.
 *
 * Both tables are hard-isolated from the account tables: no foreign keys, join
 * columns, or shared identifiers cross the account ↔ telemetry boundary (see
 * `auth-schema.ts`). That isolation is what lets them sit in the **public**
 * half of the split — see `public-schema.ts`.
 *
 * @module db/telemetry-schema
 */
import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * The count and duration ranges the CHECK constraints allow (DOR-5655). They
 * are the labels of `COUNT_BUCKETS` and `DURATION_BUCKETS` in
 * `@dorkos/shared/telemetry-buckets`, written out here because drizzle-kit
 * reads this file without building that package; `schema.test.ts` pins the
 * two lists equal.
 *
 * @internal Exported for that test.
 */
export const STORED_COUNT_RANGES = ['0', '1', '2-5', '6-20', '21-50', '51+'] as const;

/**
 * See {@link STORED_COUNT_RANGES}.
 *
 * @internal Exported for that test.
 */
export const STORED_DURATION_RANGES = ['<1s', '1-5s', '5-30s', '30s-2m', '2-10m', '10m+'] as const;

/**
 * A bucket list as a SQL `('a', 'b')` list for a CHECK constraint. The labels
 * are the fixed lists above, never input.
 */
function bucketList(buckets: readonly string[]) {
  for (const b of buckets) {
    if (!/^[\w<+.-]+$/.test(b)) throw new Error(`bucket label not safe for SQL: ${b}`);
  }
  return sql.raw(`(${buckets.map((b) => `'${b}'`).join(', ')})`);
}

/**
 * `marketplace_install_events` — append-only event log for opt-in install
 * telemetry from `dorkos install`.
 *
 * The columns below are the **complete allowed set**. The schema test in
 * `__tests__/schema.test.ts` enforces negative assertions on PII columns
 * (ipAddress, userAgent, hostname, username, cwd) — those must never be
 * added here.
 */
export const marketplaceInstallEvents = pgTable(
  'marketplace_install_events',
  {
    /** Surrogate primary key. Bigserial so we can grow past 2B rows. */
    id: bigserial('id', { mode: 'bigint' }).primaryKey(),
    /** Package name from marketplace.json (e.g. `code-reviewer`). 1..64 chars. */
    packageName: text('package_name').notNull(),
    /** Marketplace identifier (e.g. `dorkos-community`). 1..64 chars. */
    marketplace: text('marketplace').notNull(),
    /** Package type — agent | plugin | skill-pack | adapter | shape, or unknown for an install that failed before its type was known. */
    type: text('type').notNull(),
    /** Install outcome — success | failure | cancelled. */
    outcome: text('outcome').notNull(),
    /** How long the install took, as a range from `DURATION_BUCKETS` (DOR-5655). */
    duration: text('duration').notNull(),
    /** Optional error code (≤64 chars) when outcome is failure. */
    errorCode: text('error_code'),
    /**
     * The installation's permanent random UUID (`~/.dork/telemetry-install-id`),
     * the same id the heartbeat and usage events carry, so rows from one
     * machine share it. Not tied to a person unless they link analytics to an
     * account.
     */
    installId: uuid('install_id').notNull(),
    /** DorkOS version that emitted the event (e.g. `0.4.2`). ≤32 chars. */
    dorkosVersion: text('dorkos_version').notNull(),
    /**
     * Marketplace source type the plugin was installed from. One of
     * `relative-path`, `github`, `url`, `git-subdir`, `npm`, `local`, `unknown`. Added in
     * marketplace-05 so we can track adoption of each source form over
     * time. Not PII — purely an install-pipeline metadata field.
     */
    sourceType: text('source_type').notNull(),
    /** Server-side receive timestamp. Trust this, never the client clock. */
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_install_events_package_received').on(t.packageName, t.receivedAt.desc()),
    index('idx_install_events_marketplace_received').on(t.marketplace, t.receivedAt.desc()),
    check(
      'install_events_duration_bucket',
      sql`${t.duration} IN ${bucketList(STORED_DURATION_RANGES)}`
    ),
  ]
);

/** A row read from `marketplace_install_events`. */
export type MarketplaceInstallEvent = typeof marketplaceInstallEvents.$inferSelect;

/** A row insertable into `marketplace_install_events`. */
export type NewMarketplaceInstallEvent = typeof marketplaceInstallEvents.$inferInsert;

/**
 * `instance_heartbeats` — one row per DorkOS installation for the anonymous
 * daily heartbeat (DOR-293; Tier 1, opt-in per ADR 260727-182651). **Last-seen
 * semantics via upsert**: the receive route upserts on `instanceId`, so a given
 * install has exactly one row whose `receivedAt` and payload reflect its most
 * recent ping. This bounds the table to the number of distinct instances (not
 * the number of pings) and makes the row count a true distinct-instance metric.
 * "Daily-active" is then a `receivedAt >= now() - 1 day` filter over distinct
 * rows (and any wider window is just a larger interval).
 *
 * The columns below are the **complete allowed set**. Like
 * `marketplace_install_events`, this table is the privacy contract: the schema
 * test in `__tests__/schema.test.ts` forbids any PII column (ipAddress,
 * userAgent, hostname, username, cwd). Every field here is anonymous and
 * aggregate-safe by construction. Public contract: https://dorkos.ai/telemetry.
 */
export const instanceHeartbeats = pgTable(
  'instance_heartbeats',
  {
    /** Surrogate primary key. */
    id: bigserial('id', { mode: 'bigint' }).primaryKey(),
    /**
     * Random per-install UUID (shared with install telemetry). Identifies one
     * DorkOS installation so we can de-duplicate to daily-active counts — NOT
     * a user, and never joined to any account table. **Unique**: the receive
     * route upserts on this column, so repeated pings update the same row.
     */
    instanceId: uuid('instance_id').notNull().unique(),
    /** DorkOS version from the most recent heartbeat (e.g. `0.46.0`). */
    dorkosVersion: text('dorkos_version').notNull(),
    /** Platform and CPU architecture, e.g. `darwin-arm64`. */
    os: text('os').notNull(),
    /** Runtime ids the user has enabled, e.g. `{claude-code,codex}`. */
    runtimesConfigured: text('runtimes_configured').array().notNull(),
    /** Whether the public tunnel is enabled (mobile-access signal). */
    tunnelEnabled: boolean('tunnel_enabled').notNull(),
    /** Whether this instance is device-linked to a DorkOS account (fleet signal). */
    cloudLinked: boolean('cloud_linked').notNull(),
    /** Registered agents, as a range from `COUNT_BUCKETS` (DOR-5655). */
    countAgents: text('count_agents').notNull(),
    /** Scheduled tasks, as a range from `COUNT_BUCKETS`. */
    countTasks: text('count_tasks').notNull(),
    /** Configured relay adapters, as a range from `COUNT_BUCKETS`. */
    countRelayAdapters: text('count_relay_adapters').notNull(),
    /** Timestamp of the most recent heartbeat. Server clock, never the client's. */
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_heartbeats_received').on(t.receivedAt.desc()),
    check(
      'heartbeats_count_agents_bucket',
      sql`${t.countAgents} IN ${bucketList(STORED_COUNT_RANGES)}`
    ),
    check(
      'heartbeats_count_tasks_bucket',
      sql`${t.countTasks} IN ${bucketList(STORED_COUNT_RANGES)}`
    ),
    check(
      'heartbeats_count_relay_adapters_bucket',
      sql`${t.countRelayAdapters} IN ${bucketList(STORED_COUNT_RANGES)}`
    ),
  ]
);

/** A row read from `instance_heartbeats`. */
export type InstanceHeartbeat = typeof instanceHeartbeats.$inferSelect;

/** A row insertable into `instance_heartbeats`. */
export type NewInstanceHeartbeat = typeof instanceHeartbeats.$inferInsert;
