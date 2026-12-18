import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MIGRATIONS_DIR } from './startup/space-root.js';
import { fileURLToPath } from 'node:url';
import { Pool, type PoolClient } from 'pg';

/** Every migration, in order. Versions are contiguous from 1; a test keeps them so. */
export const COMMUNITY_MIGRATIONS = [
  [1, '0001_foundation.sql'],
  [2, '0002_admission.sql'],
  [3, '0003_files.sql'],
  [4, '0004_cleanup_backoff.sql'],
  [5, '0005_tenant_expand.sql'],
  [6, '0006_tenant_backfill.sql'],
  [7, '0007_tenant_relations.sql'],
  [8, '0008_tenant_contract.sql'],
  [9, '0009_backout_fence.sql'],
  [10, '0010_administration.sql'],
  [11, '0011_membership_protocol.sql'],
  [12, '0012_host_keys_and_limits.sql'],
  [13, '0013_member_erasure.sql'],
  [14, '0014_host_hold.sql'],
  [15, '0015_short_names.sql'],
  [16, '0016_entry_removal.sql'],
  [17, '0017_export_jobs.sql'],
  [18, '0018_host_legal_hold.sql'],
  [19, '0019_imports.sql'],
  [20, '0020_takedowns.sql'],
  [21, '0021_notice_outbox.sql'],
  [22, '0022_owner_replacements.sql'],
  [23, '0023_import_parts.sql'],
  [24, '0024_query_indexes.sql'],
  [25, '0025_community_takedowns.sql'],
  [26, '0026_erasure_journal.sql'],
  [27, '0027_one_key_per_reference.sql'],
  [28, '0028_owner_replacement_promise.sql'],
  [29, '0029_agent_enrolling_grant.sql'],
  [30, '0030_host_account_closure.sql'],
  [31, '0031_sign_in_links.sql'],
  [32, '0032_email_links.sql'],
  [33, '0033_open_admission_and_bans.sql'],
  [34, '0034_moderation.sql'],
  [35, '0035_session_live_notice.sql'],
  [36, '0036_decision_checks.sql'],
  [37, '0037_entry_number_at_commit.sql'],
  [38, '0038_reserved_name_grants.sql'],
  [39, '0039_agent_availability.sql'],
  [40, '0040_member_kinds.sql'],
  [41, '0041_compatibility_floor.sql'],
  [42, '0042_agents_as_members.sql'],
  [43, '0043_export_format_3.sql'],
  [44, '0044_accounts_read_scope.sql'],
  [45, '0045_no_provider_tokens.sql'],
  [46, '0046_agent_dms.sql'],
  [47, '0047_administer_grants.sql'],
  [48, '0048_receipt_keys_all_cascade.sql'],
  [49, '0049_invite_sign_up_mail.sql'],
  [50, '0050_member_reports.sql'],
] as const;

/**
 * Refuse to run when a listed migration below the newest applied one was never applied. That
 * happens when two branches took the same number and one was renumbered after a database had
 * already applied the other: running the older file out of order would apply schema changes
 * in an order nobody tested, so stop and say which versions are missing.
 */
export function assertNoMigrationGap(applied: ReadonlySet<number>): void {
  const newest = Math.max(0, ...applied);
  const missing = COMMUNITY_MIGRATIONS.map(([version]) => version).filter(
    (version) => version < newest && !applied.has(version)
  );
  if (missing.length)
    throw new Error(
      `Community migrations ${missing.join(', ')} were never applied, but ${newest} was. Restore a backup taken before ${newest} or apply them by hand; they will not run out of order.`
    );
}

/**
 * Refuse to run on a database whose compatibility floor (0041) is above every migration this
 * release knows: a newer release made a one-way change this release cannot run on, so the way
 * back is restoring a backup taken before it (specs/server-merge D10). An additive migration this
 * release does not know leaves the floor alone, so a rollback across it still starts.
 *
 * @param floor - The database's `min_migration`, or null before 0041 has run.
 * @param known - The newest migration the release knows; this release's by default.
 */
export function assertCompatibilityFloor(
  floor: number | null,
  known = Math.max(...COMMUNITY_MIGRATIONS.map(([version]) => version))
): void {
  if (floor !== null && floor > known)
    throw new Error(
      `This database needs a release that knows community migration ${floor} or later; this release knows up to ${known}. Start a newer release, or restore a backup taken before the upgrade.`
    );
}

/** The database's compatibility floor, or null when migration 0041 has not created it yet. */
async function readCompatibilityFloor(client: PoolClient): Promise<number | null> {
  const table = await client.query<{ present: boolean }>(
    "SELECT to_regclass('community_compatibility_floor') IS NOT NULL AS present"
  );
  if (!table.rows[0].present) return null;
  const row = await client.query<{ min_migration: number }>(
    'SELECT min_migration FROM community_compatibility_floor'
  );
  return row.rows[0]?.min_migration ?? null;
}

/**
 * Apply versioned community SQL migrations in a single database transaction.
 *
 * @param databaseUrl - The Postgres database to migrate.
 * @param migrationsDir - The folder holding the SQL files; {@link MIGRATIONS_DIR} by default.
 */
export async function migrate(
  databaseUrl: string,
  { migrationsDir = MIGRATIONS_DIR }: { migrationsDir?: string } = {}
): Promise<void> {
  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(77281502)');
    await client.query(
      'CREATE TABLE IF NOT EXISTS community_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())'
    );
    const applied = new Set(
      (
        await client.query<{ version: number }>('SELECT version FROM community_migrations')
      ).rows.map((row) => row.version)
    );
    assertCompatibilityFloor(await readCompatibilityFloor(client));
    assertNoMigrationGap(applied);
    for (const [version, filename] of COMMUNITY_MIGRATIONS) {
      if (applied.has(version)) continue;
      const sql = await readFile(join(migrationsDir, filename), 'utf8');
      await client.query(sql);
      await client.query('INSERT INTO community_migrations(version) VALUES ($1)', [version]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // eslint-disable-next-line no-restricted-syntax -- an operator command: it needs only the database address, not the server's whole settings
  const databaseUrl = process.env.COMMUNITY_DATABASE_URL;
  if (!databaseUrl) throw new Error('COMMUNITY_DATABASE_URL is required');
  await migrate(databaseUrl);
}
