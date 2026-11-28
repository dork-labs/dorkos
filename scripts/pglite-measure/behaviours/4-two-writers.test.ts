/**
 * Behaviour 4: two writers queue, and never corrupt or deadlock. (a) 20 writers at once, on one
 * channel and on different channels: all commit, no error, no gap, no second-connection error.
 * (b) the SKIP LOCKED sweep workers tick while writers post: nothing hangs. (c) for the record:
 * one transaction held open for 2 s while a post arrives: the post commits afterwards; the wait
 * is reported. Assertions from post-concurrency.integration.test.ts:116 (its second-connection
 * probes cannot run on one session and are not ported).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sweepExpiredAdmissions } from '../../../apps/server/src/services/spaces/admission/sweep.ts';
import { sweepErasures } from '../../../apps/server/src/services/spaces/erasure/worker.ts';
import { pruneNoticeOutbox } from '../../../apps/server/src/services/spaces/mail/outbox.ts';
import { sweepExpiredPairings } from '../../../apps/server/src/services/spaces/routes/community/pairings.ts';
import { sessionStats } from '../pg-on-pglite.ts';
import {
  addChannel,
  loadFixture,
  post,
  startSpace,
  type Fixture,
  type RunningSpace,
} from '../space-harness.ts';
import { BACKEND, freePort, record } from './backend.ts';

let space: RunningSpace;
let fixture: Fixture;
let channels: string[];

const secondConnectionErrors = () =>
  BACKEND === 'pglite' ? sessionStats(space.databaseUrl).secondConnectionErrors : 0;

async function numbersHaveNoGap(channelId: string): Promise<void> {
  const rows = await space.pool.query<{ seq: string }>(
    'SELECT seq FROM entries WHERE channel_id=$1 ORDER BY seq',
    [channelId]
  );
  expect(rows.rows.map((r) => Number(r.seq))).toEqual(
    Array.from({ length: rows.rows.length }, (_, i) => i + 1)
  );
}

beforeAll(async () => {
  space = await startSpace({ backend: BACKEND, port: await freePort() });
  fixture = await loadFixture(space, 20);
  channels = [fixture.channelId];
  for (let i = 1; i < 20; i += 1) channels.push(await addChannel(space, fixture, `desk-${i}`));
});
afterAll(async () => {
  await space.stop();
});

describe(`two writers on ${BACKEND}`, () => {
  it('(a) 20 writers on one channel all commit, with no gap', async () => {
    const answers = await Promise.all(
      fixture.writers.map((w, i) => post(space, fixture, channels[0], w.token, `one-${i}`))
    );
    expect(answers.filter((a) => a.status !== 201).map((a) => a.status)).toEqual([]);
    await numbersHaveNoGap(channels[0]);
    expect(secondConnectionErrors()).toBe(0);
  });

  it('(a) 20 writers on 20 channels all commit, with no gap', async () => {
    const answers = await Promise.all(
      fixture.writers.map((w, i) => post(space, fixture, channels[i], w.token, `many-${i}`))
    );
    expect(answers.filter((a) => a.status !== 201).map((a) => a.status)).toEqual([]);
    for (const channelId of channels) await numbersHaveNoGap(channelId);
    expect(secondConnectionErrors()).toBe(0);
  });

  it('(b) SKIP LOCKED sweeps tick while writers post, and nothing hangs', async () => {
    let posting = true;
    let ticks = 0;
    let answered = 0;
    const sweeps = (async () => {
      while (posting) {
        await Promise.all([
          sweepExpiredAdmissions(space.pool),
          sweepExpiredPairings(space.pool),
          pruneNoticeOutbox(space.pool),
          sweepErasures(space.pool),
        ]);
        ticks += 1;
        // The real sweeps tick on timers. A loop of PGlite queries alone never yields to I/O
        // (each query finishes on the main thread, with no socket wait), so give the turn back
        // as a timer would.
        await new Promise((resolve) => setImmediate(resolve));
      }
    })();
    const rounds = await Promise.all(
      Array.from({ length: 5 }, (_, round) =>
        Promise.all(
          fixture.writers.map((w, i) =>
            post(space, fixture, channels[(i + round) % 20], w.token, `sweep-${round}-${i}`).then(
              (a) => {
                answered += 1;
                return a;
              }
            )
          )
        )
      )
    );
    posting = false;
    await Promise.race([
      sweeps,
      new Promise((_, reject) => setTimeout(() => reject(new Error('sweeps hung')), 15_000)),
    ]);
    record(
      `sweeps ticked ${ticks} times while ${answered} posts were answered; session ${JSON.stringify(
        BACKEND === 'pglite' ? sessionStats(space.databaseUrl) : null
      )}`
    );
    expect(ticks).toBeGreaterThan(0);
    expect(
      rounds
        .flat()
        .filter((a) => a.status !== 201)
        .map((a) => a.status)
    ).toEqual([]);
    for (const channelId of channels) await numbersHaveNoGap(channelId);
    expect(secondConnectionErrors()).toBe(0);
  });

  it('(c) a post waits behind a transaction held for 2 s, then commits', async () => {
    const holder = await space.pool.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM channels WHERE id=$1 FOR UPDATE', [channels[0]]);
    const started = Date.now();
    const posting = post(space, fixture, channels[0], fixture.writers[0].token, 'after the hold');
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await holder.query('COMMIT');
    holder.release();
    const answer = await posting;
    const waitedMs = Date.now() - started;
    record(`post behind a 2 s transaction answered after ${waitedMs} ms`);
    expect(answer.status).toBe(201);
    expect(waitedMs).toBeGreaterThanOrEqual(1_900);
    await numbersHaveNoGap(channels[0]);
  });
});
