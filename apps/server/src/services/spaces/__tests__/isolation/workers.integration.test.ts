/**
 * The background workers against three spaces. No worker takes a space: each claims
 * the next due item on the whole host. So each test makes only an item of space A due, runs the
 * worker as the server's own tick would, and checks that B and C kept every row and every file.
 * Space deletion runs last, because it removes A.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sweepCommunityDeletions } from '../../deletion-worker.js';
import { sweepErasures } from '../../erasure/worker.js';
import { runNextExport } from '../../exports/worker.js';
import { sweepPendingBlobDeletions } from '../../storage/pending-deletions.js';
import { reconcileTenantNamespace } from '../../storage/tenant-reconciliation.js';
import { copyDueTakedownEvidence, sweepTakedownEvidence } from '../../takedown/worker.js';
import { FileSystemEvidenceSink } from '../../takedown/evidence/sink.js';
import { sweepExpiredAttachments } from '../../routes/community/attachments.js';
import { EXPORT_SETTINGS, openArchive } from '../export-test-helpers.js';
import { issueKey } from '../import-fixture.js';
import { expectStatus, TENANCY_PASSWORD } from '../tenancy-test-harness.js';
import { seededIds, spacePath, startIsolationWorld, type IsolationWorld } from './fixture.js';
import { buildFingerprinter, changedTables, type Fingerprinter } from './probe.js';

const SPACE_ROOT = new URL('../../../../../../space/', import.meta.url);
const evidenceDirectory = join(fileURLToPath(new URL('.test-evidence/', SPACE_ROOT)), randomUUID());

let world: IsolationWorld;
let prints: Fingerprinter;
const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000);

beforeAll(async () => {
  await mkdir(evidenceDirectory, { recursive: true });
  world = await startIsolationWorld('isolation_workers', {
    env: { COMMUNITY_EVIDENCE_DRIVER: 'filesystem', COMMUNITY_EVIDENCE_PATH: evidenceDirectory },
  });
  expect(world.unseeded).toEqual([]);
  prints = await buildFingerprinter(world);
}, 300_000);

afterAll(async () => {
  await world?.close();
  await rm(evidenceDirectory, { recursive: true, force: true });
});

/** Run `step` and assert no row, id reference or file of B or C changed. */
async function leavesOthersAlone(step: () => Promise<unknown>) {
  const before = await prints.take();
  await step();
  expect(changedTables(before, await prints.take())).toEqual([]);
}

/** Run the queued blob deletions to the end, as the sweep's ticks would. */
async function drainBlobDeletions() {
  for (let i = 0; i < 10; i++) {
    const { deleted, failed } = await sweepPendingBlobDeletions(world.h.pool, world.h.blobStore);
    expect(failed).toBe(0);
    if (!deleted) return;
  }
}

/** Upload a file to one of A's channels and never post it. */
async function unpostedUpload(name: string): Promise<string> {
  const { h, A, aChannel, callers } = world;
  const bytes = `${name} bytes`;
  const uploaded = await expectStatus(
    await h.call(`${spacePath(A)}/channels/${aChannel}/attachments`, {
      cookie: callers.member.cookie,
      raw: bytes,
      headers: {
        'content-type': 'text/plain',
        'idempotency-key': `${name}-${randomUUID()}`,
        'x-file-name': encodeURIComponent(`${name}.txt`),
        'x-file-size': String(Buffer.byteLength(bytes)),
      },
    }),
    201,
    'upload'
  );
  return ((await uploaded.json()) as { attachment: { id: string } }).attachment.id;
}

describe('workers acting on space A', () => {
  it('attachment cleanup removes only A’s abandoned upload', async () => {
    // Purpose: fails if sweeping A's unposted upload, or the blob deletions it queues, removes
    // or changes any row or file of B or C.
    const { h } = world;
    const id = await unpostedUpload('census-abandoned');
    await h.pool.query(
      `UPDATE attachments SET uploaded_at=now()-interval '2 hours',
         cleanup_next_attempt_at=now()-interval '2 hours' WHERE id=$1`,
      [id]
    );
    await leavesOthersAlone(async () => {
      expect(await sweepExpiredAttachments(h.pool, h.blobStore)).toEqual({ deleted: 1, failed: 0 });
      await drainBlobDeletions();
    });
  });

  it('the export worker builds A’s archive from A alone', async () => {
    // Purpose: fails if A's export carries any B or C text or id, or building it changes B or C.
    // B and C each queued an export while seeding; they are paused here so only A's runs.
    const { h, A, B, C, callers } = world;
    await h.pool.query(
      `UPDATE export_archives SET next_attempt_at=now()+interval '30 days'
       WHERE community_id = ANY($1::uuid[]) AND state IN ('queued','building')`,
      [[B.id, C.id]]
    );
    // That pause is B's and C's own change, made before the baseline below.
    prints = await buildFingerprinter(world);
    const started = await h.call(`${spacePath(A)}/me/export`, {
      cookie: callers.member.cookie,
      body: {},
    });
    expect([200, 202]).toContain(started.status);
    const exportId = ((await started.json()) as { export: { id: string } }).export.id;
    await leavesOthersAlone(async () => {
      for (let i = 0; i < 20; i++) {
        const ran = await runNextExport({
          pool: h.pool,
          blobStore: h.blobStore,
          settings: EXPORT_SETTINGS,
        });
        if (!ran) break;
      }
    });
    const archive = await expectStatus(
      await h.call(`${spacePath(A)}/exports/${exportId}/archive`, {
        cookie: callers.member.cookie,
      }),
      200,
      'download'
    );
    const opened = await openArchive(Buffer.from(await archive.arrayBuffer()));
    const text = [...opened.files.values()].map((bytes) => bytes.toString('utf8')).join('\n');
    expect(text.length).toBeGreaterThan(0);
    for (const needle of [B.marker, C.marker, B.nameMarker, C.nameMarker, ...seededIds(world)])
      expect(text).not.toContain(needle);
  });

  it('tenant reconciliation refuses to act with several spaces, and touches nothing', async () => {
    // Purpose: fails if the one-space reconciliation adopts or queues any key while B and C exist.
    const { h } = world;
    const keys = (await h.blobStore.listNamespace()).keys;
    await leavesOthersAlone(async () => {
      const result = await reconcileTenantNamespace(h.pool, h.blobStore);
      expect(result).toMatchObject({ ready: false, issues: [{ code: 'ambiguous_database' }] });
    });
    expect((await h.blobStore.listNamespace()).keys).toEqual(keys);
  });

  it('the takedown worker copies evidence of A’s entry only', async () => {
    // Purpose: fails if taking down an entry in A, copying its evidence, or sweeping evidence
    // changes any row or file of B or C.
    const { h, A, aChannel, callers } = world;
    const posted = await expectStatus(
      await h.call(`${spacePath(A)}/channels/${aChannel}/entries`, {
        cookie: callers.member.cookie,
        body: { text: 'census takedown target', idempotencyKey: randomUUID() },
      }),
      201,
      'post'
    );
    const entryId = ((await posted.json()) as { entry: { id: string } }).entry.id;
    const key = await issueKey(h, ['communities:takedown']);
    const sink = new FileSystemEvidenceSink(evidenceDirectory);
    await leavesOthersAlone(async () => {
      await expectStatus(
        await h.call(`/api/v1/host/communities/${A}/takedowns`, {
          bearer: key,
          body: {
            idempotencyKey: randomUUID(),
            target: { kind: 'entry', entryId },
            category: 'illegal_content',
            reference: null,
          },
        }),
        201,
        'takedown'
      );
      await h.pool.query(
        `UPDATE community_takedowns SET next_attempt_at=now()-interval '1 second'
         WHERE community_id=$1`,
        [A]
      );
      expect(await copyDueTakedownEvidence(h.pool, h.blobStore, sink, { warn: () => {} })).toEqual({
        claimed: true,
        stored: true,
      });
      await sweepTakedownEvidence(h.pool, h.blobStore, sink, { alertHours: 24, warn: () => {} });
    });
  });

  it('the erasure worker erases A’s leaving member and nobody in B or C', async () => {
    // Purpose: fails if erasing a member of A removes or changes any row of B or C. B and C each
    // hold a pending erasure of their own; they are not due, so only A's runs.
    const { h, A, B, C, callers } = world;
    const asked = await h.call('/api/v1/account/erasures', {
      cookie: callers.member.cookie,
      body: { kind: 'membership', communityId: A, password: TENANCY_PASSWORD },
    });
    expect(asked.status).toBeLessThan(300);
    await h.pool.query(
      `UPDATE erasure_requests SET execute_after=now()+interval '30 days',
         next_attempt_at=now()+interval '30 days' WHERE community_id = ANY($1::uuid[])`,
      [[B.id, C.id]]
    );
    prints = await buildFingerprinter(world);
    await leavesOthersAlone(async () => {
      for (let i = 0; i < 10; i++) {
        const { claimed } = await sweepErasures(h.pool, { now: hoursFromNow(80) });
        if (!claimed) break;
      }
    });
    const left = await h.pool.query(`SELECT state FROM erasure_requests WHERE community_id=$1`, [
      A,
    ]);
    expect(left.rows.map((r) => r.state)).toContain('completed');
  });

  it('space deletion removes A and nothing of B or C', async () => {
    // Purpose: fails if deleting A, its tables or its files, removes or changes any row or file
    // of B or C. Runs last: A is gone after it.
    const { h, A, callers } = world;
    const state = await h.pool.query<{ name: string; lifecycle_version: number }>(
      'SELECT name, lifecycle_version FROM communities WHERE id=$1',
      [A]
    );
    await expectStatus(
      await h.call(`${spacePath(A)}/owner/deletion`, {
        cookie: callers.owner.cookie,
        body: {
          lifecycleVersion: state.rows[0].lifecycle_version,
          password: TENANCY_PASSWORD,
          confirmName: state.rows[0].name,
          confirmIdSuffix: A.slice(-8),
        },
      }),
      200,
      'request deletion'
    );
    await h.pool.query(
      `UPDATE communities SET delete_requested_at=now()-interval '8 days',
         delete_after=now()-interval '1 day' WHERE id=$1`,
      [A]
    );
    await h.pool.query(
      `UPDATE community_deletion_jobs SET delete_after=now()-interval '1 day',
         next_attempt_at=now() WHERE community_id=$1`,
      [A]
    );
    let completed = 0;
    await leavesOthersAlone(async () => {
      for (let i = 0; i < 10 && !completed; i++) {
        await h.pool.query(
          'UPDATE community_deletion_jobs SET next_attempt_at=now() WHERE community_id=$1',
          [A]
        );
        await h.pool.query(
          'UPDATE community_deletion_blob_progress SET next_attempt_at=now() WHERE community_id=$1',
          [A]
        );
        const result = await sweepCommunityDeletions(h.pool, h.blobStore, 100);
        completed = result.completed;
        if (!result.claimed) break;
      }
      await drainBlobDeletions();
    });
    expect(completed).toBe(1);
    const gone = await h.pool.query('SELECT 1 FROM communities WHERE id=$1', [A]);
    expect(gone.rowCount).toBe(0);
  });
});
