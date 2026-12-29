/**
 * The limit on sending a run again to a computer that keeps letting it go
 * (spec `space-computer-contract` §5.2 item 6; step W20 S2), through the real
 * hand-over, status handler and run record: where the count is kept, what
 * counts, and when a run is not given up yet. The whole of it over the wire is
 * in `startup/computers/__tests__/remote-start-again.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RemoteStartOutcome } from '../../../core/hub-relay/remote-face/remote-face.js';
import { RELAY_TIMED_OUT } from '../../../core/hub-relay/relay-call-errors.js';
import { EFFECT_MAX_ATTEMPTS, retryDelayMs } from '../../effects/worker.js';
import { START_GIVEN_UP, countUnsavedStart, nextStartAt } from '../unsaved-starts.js';
import { HOST, OneComputer, TAKEN } from './one-computer.js';

const OTHER_HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH02';
/** Past the longest wait before a run is sent again. */
const LONG = 3_600_000;
/** Past the wait before a run back in line is looked at again. */
const SHORT = 1_000;

let home: OneComputer;
beforeEach(() => {
  home = new OneComputer();
});
afterEach(() => home.close());

const count = () => home.run().endingDetail.unsavedStarts?.count;

/** Send the run, and have it let go, until it has been let go as often as it may. */
async function spend(): Promise<void> {
  while ((count() ?? 0) < EFFECT_MAX_ATTEMPTS) {
    home.pass(LONG);
    await home.handOver();
    home.status();
  }
}

describe('the limit on sending a run its computer lets go', () => {
  it('waits longer each time, then cancels instead of sending once more', async () => {
    await home.handOver();
    home.status();
    home.pass(LONG);
    await home.handOver();
    home.status();
    home.pass(SHORT);
    // Looked at early: it waits out its own five seconds.
    expect(await home.handOver()).toMatchObject({ kind: 'wait' });
    expect(home.sent).toBe(2);
    await spend();
    expect(home.run().status).toBe('queued');
    home.pass(SHORT);
    expect(await home.handOver()).toEqual({ kind: 'done' });
    expect(home.run()).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: START_GIVEN_UP },
    });
    expect(home.sent).toBe(EFFECT_MAX_ATTEMPTS);
    expect(home.queue.list(home.chat)).toEqual([
      expect.objectContaining({ id: home.runId, restored: true }),
    ]);
  });

  it('knows the last start is over though its answer came after the run was let go', async () => {
    let arrive = (_outcome: RemoteStartOutcome): void => {};
    home.answer = () => new Promise((resolve) => (arrive = resolve));
    while ((count() ?? 0) < EFFECT_MAX_ATTEMPTS) {
      home.pass(LONG);
      const before = home.sent;
      const handing = home.handOver();
      while (home.sent === before) await Promise.resolve();
      home.status();
      arrive(TAKEN);
      await handing;
    }
    home.pass(SHORT);
    await home.handOver();
    expect(home.run().status).toBe('cancelled');
  });

  it('gives no run up while its last start may still arrive: until that start’s rules ran out', async () => {
    home.answer = async () =>
      home.sent === EFFECT_MAX_ATTEMPTS ? { kind: 'no_answer', error: RELAY_TIMED_OUT } : TAKEN;
    await spend();
    home.pass(SHORT);
    expect(await home.handOver()).toMatchObject({ kind: 'wait' });
    expect(home.run().status).toBe('queued');
    home.pass(LONG);
    expect(await home.handOver()).toEqual({ kind: 'done' });
    expect([home.sent, home.run().status]).toEqual([EFFECT_MAX_ATTEMPTS, 'cancelled']);
  });

  it('goes on counting after the home restarts, which knows of no start still on its way', async () => {
    await spend();
    home.boot('home-boot-2');
    expect(count()).toBe(EFFECT_MAX_ATTEMPTS);
    home.pass(LONG);
    await home.handOver();
    home.status();
    home.pass(SHORT);
    await home.handOver();
    expect([home.sent, home.run().status]).toEqual([EFFECT_MAX_ATTEMPTS + 1, 'cancelled']);
  });

  it('counts nothing while the home is still building the start, and sends it once', async () => {
    let built = (): void => {};
    home.build = () => new Promise((resolve) => (built = resolve));
    const handing = home.handOver();
    for (let n = 0; n < EFFECT_MAX_ATTEMPTS + 1; n++) {
      home.pass(30_000);
      home.status();
    }
    expect([home.run().status, count()]).toEqual(['starting', undefined]);
    built();
    expect(await handing).toEqual({ kind: 'await' });
    expect(home.sent).toBe(1);
    // Asked now: the same status puts it back in line.
    home.status();
    expect([home.run().status, count()]).toEqual(['queued', 1]);
  });

  it('counts each computer apart, and a clock set back holds a run no longer than its own wait', () => {
    const before = { hostId: OTHER_HOST, count: 5, nextAt: 0 };
    const unsavedStarts = countUnsavedStart({ unsavedStarts: before }, HOST, 1_000_000);
    expect(unsavedStarts).toMatchObject({ hostId: HOST, count: 1 });
    expect(nextStartAt({ unsavedStarts }, OTHER_HOST, 0)).toBeNull();
    expect(nextStartAt({ unsavedStarts }, HOST, 0)).toBe(retryDelayMs(1));
  });
});
