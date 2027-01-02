import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TurnRun } from '../../run-store.js';
import { SENT_NOW_WAIT_MS, sentNow } from '../room-turns/sent-now.js';

/** One run, whose status the test sets as the record would. */
function oneRun(status: TurnRun['status']) {
  const run = { id: 'run-1', status } as TurnRun;
  const hearers = new Set<(run: TurnRun) => void>();
  const cancel = vi.fn(() => {
    run.status = 'cancelled';
    return true;
  });
  const answer = sentNow(
    {
      runs: { get: () => run },
      port: {
        watch: (hear) => {
          hearers.add(hear);
          return () => void hearers.delete(hear);
        },
      },
      starts: { cancel } as never,
    },
    run.id
  );
  return { run, hearers, cancel, answer };
}

describe('a room’s side turn sent to another computer', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('is taken back when it is still in line once its time is up', async () => {
    const { answer, cancel, hearers } = oneRun('queued');
    await vi.advanceTimersByTimeAsync(SENT_NOW_WAIT_MS);
    expect(await answer).toBe(false);
    expect(cancel).toHaveBeenCalledWith('run-1', 'refused_busy');
    expect(hearers.size).toBe(0);
  });

  it('counts as gone when it is already on its way by then', async () => {
    const { answer, cancel } = oneRun('starting');
    await vi.advanceTimersByTimeAsync(SENT_NOW_WAIT_MS);
    expect(await answer).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
  });
});
