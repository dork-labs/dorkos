/**
 * `http.retryAfter`: a handler that refuses may say how long to wait, in whole seconds rounded
 * up, on both doors; nothing else carries the header.
 */
import { describe, expect, it } from 'vitest';
import { CapabilityToolError } from '../../services/core/capabilities/index.js';
import { RoomError } from '../../services/rooms/index.js';
import { mountPieceHarness, probe, type ProbeHandler } from './mount-piece-harness.js';

const serve = mountPieceHarness();
/** Say when to come back, then do what the input asks. */
const wait: ProbeHandler = (input, context) => {
  context.httpAnswer?.retryAfter(1_200);
  const { then } = input as { then?: 'refuse' | 'room' };
  if (then === 'refuse') throw new CapabilityToolError({ code: 'IN_FLIGHT', error: 'Busy.' });
  if (then === 'room') throw new RoomError('MERGE_IN_FLIGHT', 'Another merge is running.');
  return { ok: true };
};
const waits = probe(
  'probe.waits',
  { method: 'post', path: '/api/probe-waits', retryAfter: true },
  wait
);
const undeclared = probe(
  'probe.undeclared',
  { method: 'post', path: '/api/probe-undeclared', successes: [201] },
  wait
);

describe('http.retryAfter', () => {
  it('goes out beside a refusal on both doors, rounded up to a second', async () => {
    const { call, invoke } = serve([waits]);
    for (const then of ['refuse', 'room']) {
      for (const res of [
        await call('post', '/api/probe-waits').send({ then }),
        await invoke('probe.waits', { then }),
      ]) {
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.headers['retry-after']).toBe('2');
      }
    }
  });

  it('never goes out on a success', async () => {
    const res = await serve([waits]).call('post', '/api/probe-waits').send({});
    expect([res.status, res.headers['retry-after']]).toEqual([200, undefined]);
  });

  it('is refused to a handler whose surface does not declare it', async () => {
    const res = await serve([undeclared])
      .call('post', '/api/probe-undeclared')
      .send({ then: 'refuse' });
    expect([res.status, res.headers['retry-after']]).toEqual([500, undefined]);
  });
});
