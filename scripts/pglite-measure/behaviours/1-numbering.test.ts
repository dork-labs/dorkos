/**
 * Behaviour 1: numbering by a trigger at commit (migration 0037). 200 posts land at once across
 * 5 channels: each channel's numbers have no gap and follow commit order, and the number read
 * back with the COMMIT is the stored one. Assertions from post-concurrency.integration.test.ts:197.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addChannel,
  loadFixture,
  post,
  startSpace,
  type Fixture,
  type RunningSpace,
} from '../space-harness.ts';
import { BACKEND, freePort } from './backend.ts';

let space: RunningSpace;
let fixture: Fixture;
let channels: string[];

beforeAll(async () => {
  space = await startSpace({ backend: BACKEND, port: await freePort() });
  fixture = await loadFixture(space, 20);
  channels = [fixture.channelId];
  for (let i = 1; i < 5; i += 1) channels.push(await addChannel(space, fixture, `room-${i}`));
});
afterAll(async () => {
  await space.stop();
});

describe(`numbering at commit on ${BACKEND}`, () => {
  it('numbers 200 posts across 5 channels with no gap, in commit order', async () => {
    let watching = true;
    const gaps: string[] = [];
    const watcher = (async () => {
      while (watching) {
        for (const channelId of channels) {
          const seen = await space.pool.query<{ seq: string }>(
            'SELECT seq FROM entries WHERE channel_id=$1 AND seq>0 ORDER BY seq',
            [channelId]
          );
          seen.rows.forEach((row, index) => {
            if (Number(row.seq) !== index + 1) gaps.push(`${channelId}:${row.seq}@${index}`);
          });
        }
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
    })();
    const sent = Array.from({ length: 200 }, (_, n) => ({
      channelId: channels[n % 5],
      token: fixture.writers[n % 20].token,
      text: `Acme note ${n}`,
    }));
    const answers = await Promise.all(
      sent.map((s) => post(space, fixture, s.channelId, s.token, s.text))
    );
    watching = false;
    await watcher;
    expect(answers.filter((a) => a.status !== 201).map((a) => a.status)).toEqual([]);
    expect(gaps).toEqual([]);
    for (const channelId of channels) {
      const acked = answers
        .map((a, i) => ({ a, s: sent[i] }))
        .filter(({ s }) => s.channelId === channelId)
        .map(({ a }) => (a.body as { entry: { id: string; seq: number } }).entry);
      const seqs = acked.map((e) => Number(e.seq)).sort((x, y) => x - y);
      expect(seqs).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
      const stored = await space.pool.query<{ id: string; seq: string }>(
        'SELECT id, seq::text FROM entries WHERE channel_id=$1',
        [channelId]
      );
      const byId = new Map(stored.rows.map((r) => [r.id, Number(r.seq)]));
      for (const entry of acked) expect(byId.get(entry.id)).toBe(Number(entry.seq));
      const last = await space.pool.query<{ last_seq: string }>(
        'SELECT last_seq FROM channels WHERE id=$1',
        [channelId]
      );
      expect(Number(last.rows[0].last_seq)).toBe(40);
    }
  });
});
