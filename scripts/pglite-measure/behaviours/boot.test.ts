/** The space app boots on this backend, passes its notice self-test, and takes posts. */
import { describe, expect, it } from 'vitest';
import { loadFixture, post, startSpace } from '../space-harness.ts';
import { BACKEND, freePort } from './backend.ts';

describe(`space app on ${BACKEND}`, () => {
  it('boots, signs in a writer, and numbers a post', async () => {
    const space = await startSpace({ backend: BACKEND, port: await freePort() });
    try {
      const fixture = await loadFixture(space, 2);
      const first = await post(
        space,
        fixture,
        fixture.channelId,
        fixture.writers[0].token,
        'Hello from Maya'
      );
      expect(first.status).toBe(201);
      const second = await post(
        space,
        fixture,
        fixture.channelId,
        fixture.writers[1].token,
        'Hello from Ana'
      );
      expect(second.status).toBe(201);
      const seqs = await space.pool.query<{ seq: string }>(
        'SELECT seq::text FROM entries WHERE channel_id=$1 ORDER BY seq',
        [fixture.channelId]
      );
      expect(seqs.rows.map((r) => r.seq)).toEqual(['1', '2']);
    } finally {
      await space.stop();
    }
  });
});
