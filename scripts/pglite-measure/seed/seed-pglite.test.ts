/**
 * Seed the PGlite store (brief section 4): one space, 50 channels, 100,000 entries, inserted by
 * SQL in batches of 1,000 for each transaction through the stand-in, the way the route inserts
 * them (`-nextval('entries_unnumbered_seq')`, entries.ts:65), so the trigger does the numbering.
 * `created_at` spreads over past months; the author is the space's owner, who never posts in the
 * write test (its writers are the fixture's 20 agents, each its own owner). Then VACUUM ANALYZE
 * and CHECKPOINT, check every channel's numbers, and close the store cleanly.
 *
 * Run with PGLITE_MEASURE_INCLUDE='seed/**' and PGLITE_SEED_DIR=<clean folder>.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { checkStore } from '../behaviours/store-checks.ts';
import { addChannel, loadFixture, startSpace } from '../space-harness.ts';
import { syncCounter } from '../store.ts';

const CHANNELS = 50;
const PER_CHANNEL = 2_000;
const BATCH = 1_000;

it('seeds 50 channels and 100,000 entries', async () => {
  const dir = process.env.PGLITE_SEED_DIR;
  if (!dir) throw new Error('PGLITE_SEED_DIR names the clean folder');
  mkdirSync(dir, { recursive: true });
  const started = Date.now();
  const space = await startSpace({
    backend: 'pglite',
    port: 7730,
    folder: join(dir, 'pg'),
    setting: 'E',
  });
  const bootMs = Date.now() - started;
  try {
    const fixture = await loadFixture(space, 20);
    const channels = [fixture.channelId];
    for (let i = 1; i < CHANNELS; i += 1)
      channels.push(await addChannel(space, fixture, `acme-${i}`));
    const owner = await space.pool.query<{ id: string }>(
      "SELECT id FROM members WHERE community_id=$1 AND role='owner'",
      [fixture.communityId]
    );
    const ownerId = owner.rows[0].id;
    const insertStarted = Date.now();
    const total = CHANNELS * PER_CHANNEL;
    for (let offset = 0; offset < total; offset += BATCH) {
      const client = await space.pool.connect();
      try {
        await client.query('BEGIN');
        // One statement per batch; numbering still happens row by row, at commit.
        await client.query(
          `INSERT INTO entries(community_id,channel_id,seq,author_member_id,author_display_name,text,created_at,idempotency_key,payload_hash)
           SELECT $1::uuid, ($2::uuid[])[1 + (n % $3)], -nextval('entries_unnumbered_seq'), $4::uuid,
                  'Acme owner', 'Seeded Acme note ' || n,
                  now() - interval '120 days' + (n * interval '100 seconds'),
                  'seed-' || n, md5('Seeded Acme note ' || n)
           FROM generate_series($5::int, $6::int) AS n`,
          [fixture.communityId, channels, CHANNELS, ownerId, offset, offset + BATCH - 1]
        );
        await client.query('COMMIT');
      } finally {
        client.release();
      }
    }
    const insertMs = Date.now() - insertStarted;
    await space.pool.query('VACUUM ANALYZE');
    await space.pool.query('CHECKPOINT');
    const syncs = { ...syncCounter, order: undefined };
    const check = await checkStore(space.pool);
    const counts = await space.pool.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM entries WHERE community_id=$1 GROUP BY channel_id',
      [fixture.communityId]
    );
    expect(check.problems).toEqual([]);
    expect(counts.rows.map((r) => Number(r.n))).toEqual(Array(CHANNELS).fill(PER_CHANNEL));
    writeFileSync(
      join(dir, 'seed-summary.json'),
      JSON.stringify(
        { bootMs, insertMs, totalMs: Date.now() - started, syncs, fixture, channels },
        null,
        2
      )
    );
    console.log(JSON.stringify({ bootMs, insertMs, totalMs: Date.now() - started }));
  } finally {
    await space.stop();
  }
}, 1_800_000);
