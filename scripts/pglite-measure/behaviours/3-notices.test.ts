/**
 * Behaviour 3: notices in the same process. The boot self-test passes (startSpace awaits it); a
 * post reaches an open live stream; 1,000 notices in a row all arrive, in order.
 * Assertions from live-streams.integration.test.ts:336 (fan-out) and :1194 (the listener at boot).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import {
  loadFixture,
  openEvents,
  post,
  startSpace,
  type Fixture,
  type RunningSpace,
} from '../space-harness.ts';
import { BACKEND, freePort } from './backend.ts';

let space: RunningSpace;
let fixture: Fixture;

beforeAll(async () => {
  // startSpace resolves only after the space app's own notice self-test passed.
  space = await startSpace({ backend: BACKEND, port: await freePort() });
  fixture = await loadFixture(space, 2);
});
afterAll(async () => {
  await space.stop();
});

describe(`notices on ${BACKEND}`, () => {
  it('delivers a post to an open live stream', async () => {
    const events = await openEvents(space, fixture, fixture.channelId, fixture.writers[1].token);
    try {
      const answer = await post(
        space,
        fixture,
        fixture.channelId,
        fixture.writers[0].token,
        'Ana, the Acme report is in'
      );
      expect(answer.status).toBe(201);
      const frame = await events.waitFor('the Acme report is in');
      expect(frame).toContain('event:');
    } finally {
      events.close();
    }
  });

  it('delivers 1,000 notices in a row, all in order', async () => {
    const listener = new Client({ connectionString: space.databaseUrl });
    await listener.connect();
    const got: number[] = [];
    let done: () => void = () => undefined;
    const all = new Promise<void>((resolve) => {
      done = resolve;
    });
    listener.on('notification', (message: { channel: string; payload?: string }) => {
      if (message.channel !== 'measure_burst') return;
      got.push(Number(message.payload));
      if (got.length === 1000) done();
    });
    await listener.query('LISTEN measure_burst');
    try {
      for (let i = 0; i < 1000; i += 1)
        await space.pool.query('SELECT pg_notify($1, $2)', ['measure_burst', String(i)]);
      await Promise.race([
        all,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`got ${got.length}`)), 10_000)
        ),
      ]);
      expect(got).toEqual(Array.from({ length: 1000 }, (_, i) => i));
    } finally {
      await listener.end();
    }
  });
});
