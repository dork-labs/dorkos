import type { Pool, PoolClient } from 'pg';
import { transaction } from '../data.js';
import { releaseCommunityShortNames } from '../host/short-names.js';
import type { BlobStore } from '../storage/index.js';
import {
  BLOB_DELETE_TIMEOUT_MS,
  BLOB_LOCK_TIMEOUT_MS,
  cleanupBackoffSql,
} from '../storage/pending-deletions.js';
import { MANAGED_BLOB_RESERVATION_TTL_MS } from '../storage/managed-blobs.js';

/** How long a teardown under a host legal hold waits before it looks again. */
const LEGAL_HOLD_RECHECK = "interval '5 minutes'";

/**
 * Report whether a host legal hold stands on the import's community, whose row the caller
 * already holds `FOR UPDATE` (placing a hold takes the same lock). A held community is never
 * removed (ADR 260924-215422): the pass deletes no row and queues no file, and the import is
 * looked at again later, so it finishes once the host releases the hold.
 */
async function legallyHeld(
  client: PoolClient,
  importId: string,
  communityId: string
): Promise<boolean> {
  const community = await client.query<{ legal_hold_at: Date | null }>(
    'SELECT legal_hold_at FROM communities WHERE id=$1',
    [communityId]
  );
  if (!community.rows[0]?.legal_hold_at) return false;
  await client.query(
    `UPDATE community_imports SET next_attempt_at=now()+${LEGAL_HOLD_RECHECK},updated_at=now()
     WHERE id=$1`,
    [importId]
  );
  return true;
}

/** Every table an import writes into, in an order that deletes children before parents. */
const IMPORTED_TABLES = [
  'reports',
  'member_reports',
  'entry_mentions',
  'attachments',
  'entries',
  'channel_members',
  'community_handles',
  'agents',
  'audit_events',
  'bans',
  'channels',
  'members',
] as const;

/**
 * Lock an import that needs tearing down and its community, community first, the same order
 * every host route takes them in. Returns the community, or null when there is nothing to do.
 */
async function lockTarget(
  client: PoolClient,
  importId: string,
  skipLocked: boolean
): Promise<string | null> {
  const target = await client.query<{ community_id: string | null }>(
    'SELECT community_id FROM community_imports WHERE id=$1',
    [importId]
  );
  const communityId = target.rows[0]?.community_id;
  if (!communityId) return null;
  const skip = skipLocked ? ' SKIP LOCKED' : '';
  const community = await client.query(`SELECT 1 FROM communities WHERE id=$1 FOR UPDATE${skip}`, [
    communityId,
  ]);
  if (!community.rowCount) return null;
  const job = await client.query(
    `SELECT 1 FROM community_imports
     WHERE id=$1 AND community_id=$2 AND state IN ('cancelled','failed') AND settled_at IS NULL
     FOR UPDATE${skip}`,
    [importId, communityId]
  );
  return job.rowCount ? communityId : null;
}

/**
 * The batched teardown's passes, children before parents: every table an import writes, with
 * messages in two passes, replies first, so no message goes while a reply still points at it (a
 * reply's parent is always a top-level message). Deleting a message checks its replies through
 * `entries_parent_ref_idx` and `entries_thread_root_ref_idx`.
 */
const TEARDOWN_PASSES: readonly (readonly [string, string])[] = IMPORTED_TABLES.flatMap(
  (table): (readonly [string, string])[] =>
    table === 'entries'
      ? [
          [table, 'AND parent_entry_id IS NOT NULL'],
          [table, 'AND parent_entry_id IS NULL'],
        ]
      : // An agent's member row names its owner's (0042), so it goes first.
        table === 'members'
        ? [
            [table, "AND kind='agent'"],
            [table, ''],
          ]
        : [[table, '']]
);

/** Rows one teardown transaction deletes at most, so a large import never holds its lock long. */
export const TEARDOWN_BATCH_ROWS = 5_000;

/**
 * Delete the restored rows of an unclaimed import's community a batch at a time, each batch its
 * own short transaction that locks the target again and checks for a legal hold, children
 * before parents (and replies before the messages they answer). Returns 'held' under a legal
 * hold, 'skipped' when the target is not there to tear down, or 'done' when no row is left.
 */
async function deleteRestoredRows(
  pool: Pool,
  importId: string
): Promise<'done' | 'held' | 'skipped'> {
  for (;;) {
    const step = await transaction(pool, async (client) => {
      const communityId = await lockTarget(client, importId, true);
      if (!communityId) return 'skipped' as const;
      if (await legallyHeld(client, importId, communityId)) return 'held' as const;
      const community = await client.query<{ lifecycle: string }>(
        'SELECT lifecycle FROM communities WHERE id=$1',
        [communityId]
      );
      if (community.rows[0]?.lifecycle !== 'pending_owner') return 'done' as const;
      for (const [table, only] of TEARDOWN_PASSES) {
        const deleted = await client.query(
          // member-kind: whole-space
          // content-change: import-teardown
          `DELETE FROM ${table} WHERE ctid IN (
             SELECT ctid FROM ${table} WHERE community_id=$1 ${only} LIMIT $2)`,
          [communityId, TEARDOWN_BATCH_ROWS]
        );
        if (deleted.rowCount) return 'more' as const;
      }
      return 'done' as const;
    });
    if (step !== 'more') return step;
  }
}

/** What one teardown pass did. */
export type TeardownOutcome = 'settled' | 'waiting' | 'skipped';

/**
 * Remove what a cancelled or failed import left behind, then its unclaimed community: the
 * rows of an abandoned ready import, every file, and finally the community itself.
 *
 * Restored rows (a ready import the host abandoned, or a version 2 restore that failed part-way)
 * are deleted first, a batch per transaction. Then each pass queues every stored or committed file of the community for deletion and deletes
 * it, keeping failures as cleanup work the pending-deletion sweep retries. A reservation whose
 * writer may still be running is left alone until its lease runs out. Once the community owns
 * no file at all, it is removed in one transaction and the import is settled; the import row
 * stays, with its state and failure code, for whoever started it. Under a host legal hold
 * a pass does nothing but wait.
 */
export async function teardownImport(
  pool: Pool,
  blobStore: BlobStore,
  importId: string
): Promise<TeardownOutcome> {
  const rows = await deleteRestoredRows(pool, importId);
  if (rows === 'skipped') return 'skipped';
  if (rows === 'held') return 'waiting';
  const queued = await transaction(pool, async (client) => {
    const communityId = await lockTarget(client, importId, true);
    if (!communityId) return null;
    if (await legallyHeld(client, importId, communityId)) return 'held';
    const community = await client.query<{ lifecycle: string }>(
      'SELECT lifecycle FROM communities WHERE id=$1',
      [communityId]
    );
    // Only an unclaimed community is torn down; nobody has ever been able to read it. If it
    // somehow moved on, only the import's own files go, and the community stays.
    const unclaimed = community.rows[0]?.lifecycle === 'pending_owner';
    const own = await client.query<{ blob_key: string }>(
      `SELECT blob_key FROM community_import_files WHERE import_id=$1
       UNION ALL SELECT blob_key FROM community_import_parts WHERE import_id=$1
       UNION ALL SELECT staging_blob_key FROM community_imports
       WHERE id=$1 AND staging_blob_key IS NOT NULL`,
      [importId]
    );
    if (unclaimed) {
      // Restored rows went in batches above; this catches any written since, children before
      // parents, so every file below is unreferenced.
      for (const table of IMPORTED_TABLES) {
        // member-kind: whole-space
        // content-change: import-teardown
        await client.query(`DELETE FROM ${table} WHERE community_id=$1`, [communityId]);
      }
    }
    // Progress rows, uploaded parts, and the staging reference are what keep these files from
    // the cleanup sweeps; they go too.
    await client.query('DELETE FROM community_import_files WHERE import_id=$1', [importId]);
    await client.query('DELETE FROM community_import_parts WHERE import_id=$1', [importId]);
    await client.query('DELETE FROM community_import_part_uploads WHERE import_id=$1', [importId]);
    await client.query('UPDATE community_imports SET staging_blob_key=NULL WHERE id=$1', [
      importId,
    ]);
    const settled = await client.query<{ blob_key: string }>(
      `UPDATE managed_blobs SET state='pending_delete'
       WHERE community_id=$1 AND state IN ('stored','committed')
         AND ($2 OR blob_key=ANY($3::text[]))
       RETURNING blob_key`,
      [communityId, unclaimed, own.rows.map((row) => row.blob_key)]
    );
    if (!unclaimed) {
      await client.query(
        `UPDATE community_imports SET settled_at=now(),lease_token=NULL,updated_at=now()
         WHERE id=$1`,
        [importId]
      );
    }
    // Every one of these writers finished (stored or committed), so a delete settles it: the
    // error timestamp marks the outcome as known for the sweep that retries a failure.
    await client.query(
      `INSERT INTO pending_blob_deletions(blob_key,attempts,next_attempt_at,last_error_at)
       SELECT unnest($1::text[]),0,now(),now()
       ON CONFLICT(blob_key) DO NOTHING`,
      [settled.rows.map((row) => row.blob_key)]
    );
    return { communityId, keys: settled.rows.map((row) => row.blob_key), unclaimed };
  });
  if (!queued) return 'skipped';
  if (queued === 'held') return 'waiting';

  for (const key of queued.keys) {
    try {
      // Queue a hold ahead of the next file using the same per-community gate as
      // the tenant deletion worker, then retain the original bounded row lock.
      const held = await transaction(pool, async (client) => {
        await client.query(`SET LOCAL statement_timeout = '${BLOB_LOCK_TIMEOUT_MS}'`);
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('dorkos:legal-hold:' || $1::text,0))",
          [queued.communityId]
        );
        const current = await client.query<{ legal_hold_at: Date | null }>(
          'SELECT legal_hold_at FROM communities WHERE id=$1 FOR SHARE',
          [queued.communityId]
        );
        if (!current.rows[0] || current.rows[0].legal_hold_at) return true;
        await blobStore.delete(key, { signal: AbortSignal.timeout(BLOB_DELETE_TIMEOUT_MS) });
        return false;
      });
      if (held) return 'waiting';
    } catch (error) {
      await pool.query(
        `UPDATE pending_blob_deletions
         SET attempts=attempts+1,last_error_at=now(),next_attempt_at=now() + ${cleanupBackoffSql('attempts')}
         WHERE blob_key=$1`,
        [key]
      );
      console.error(
        'Community import file cleanup deferred',
        error instanceof Error ? error.name : 'unknown'
      );
      continue;
    }
    // managed_blobs before pending_blob_deletions, the order the pending-deletion sweep locks
    // them in: the other way round, a sweep picking up this file at the same moment deadlocks.
    await transaction(pool, async (client) => {
      await client.query(
        "DELETE FROM managed_blobs WHERE blob_key=$1 AND community_id=$2 AND state='pending_delete'",
        [key, queued.communityId]
      );
      await client.query('DELETE FROM pending_blob_deletions WHERE blob_key=$1', [key]);
    });
  }

  if (!queued.unclaimed) return 'settled';
  return transaction(pool, async (client) => {
    const communityId = await lockTarget(client, importId, false);
    if (!communityId) return 'skipped';
    if (await legallyHeld(client, importId, communityId)) return 'waiting';
    // A stale reservation (its writer's lease is over) is moved to cleanup here, as the pending
    // deletion sweep would; a fresh one still has a writer, so this pass waits for it.
    await client.query(
      `WITH stale AS (
         UPDATE managed_blobs SET state='pending_delete'
         WHERE community_id=$1 AND state='reserved'
           AND created_at<=now()-($2 * interval '1 millisecond')
         RETURNING blob_key
       )
       INSERT INTO pending_blob_deletions(blob_key,attempts,next_attempt_at)
       SELECT blob_key,0,now() FROM stale ON CONFLICT(blob_key) DO NOTHING`,
      [communityId, MANAGED_BLOB_RESERVATION_TTL_MS]
    );
    const remaining = await client.query(
      'SELECT 1 FROM managed_blobs WHERE community_id=$1 LIMIT 1',
      [communityId]
    );
    if (remaining.rowCount) {
      await client.query(
        `UPDATE community_imports SET next_attempt_at=now()+interval '1 minute',updated_at=now()
         WHERE id=$1`,
        [importId]
      );
      return 'waiting';
    }
    await client.query('DELETE FROM community_limits WHERE community_id=$1', [communityId]);
    // Nobody ever reached an unclaimed community by its name, so the name is free at once:
    // someone retrying a move can use the name they chose.
    await releaseCommunityShortNames(client, communityId, { hold: false });
    await client.query('DELETE FROM bootstrap_grants WHERE community_id=$1', [communityId]);
    await client.query(
      `UPDATE tenant_reconciliation SET community_id=NULL,state='dirty',validated_generation=NULL,
         namespace_digest=NULL,completed_at=NULL,invalidated_at=now(),reason_code='tenant_deleted'
       WHERE community_id=$1`,
      [communityId]
    );
    // Settled first: the import row's community_id clears with the delete (ON DELETE SET NULL),
    // and only a settled import may outlive its community.
    await client.query(
      `UPDATE community_imports SET settled_at=now(),lease_token=NULL,updated_at=now()
       WHERE id=$1`,
      [importId]
    );
    await client.query('DELETE FROM communities WHERE id=$1', [communityId]);
    return 'settled';
  });
}
