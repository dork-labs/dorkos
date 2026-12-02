/**
 * Which ending DorkOS chose for a warm process, and the background jobs it took
 * with it (DOR-3844): the pump saves both before the close and reports them
 * once the process is gone, so the chat can say why. An idle end reports
 * nothing, because it only happens once nothing runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSIONS } from '../../../../../config/constants.js';
import { SessionPump, type PumpWorkEnding } from '../session-pump.js';
import { backgroundTasksMessage, FakeQuery, initMessage } from './fake-pump-query.js';

/** A process that ignores the forceful close, as a wedged CLI would. */
class WedgedQuery extends FakeQuery {
  override close(): void {
    this.closed += 1;
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

/**
 * A warm pump running `jobs` background tasks, and the endings it reports,
 * each with how many times the process had been closed when it was told.
 */
async function warmPump(
  jobs: Array<{ id: string; type: 'local_bash' | 'local_agent' }>,
  wedged = false
) {
  const endings: Array<Omit<PumpWorkEnding, 'at'> & { closed: number }> = [];
  const keys = new Set<number>();
  let query: FakeQuery | undefined;
  const pump = new SessionPump({
    sessionId: 'chat-lark',
    launch: () => {
      const q = wedged ? new WedgedQuery() : new FakeQuery();
      query = q;
      queueMicrotask(() => q.emit(initMessage()));
      return q;
    },
    drainGraceMs: 20,
    onWorkEnded: ({ at, ...ending }) => {
      keys.add(at);
      endings.push({ ...ending, closed: query!.closed });
    },
  });
  await pump.warm();
  query!.emit(backgroundTasksMessage(jobs));
  await flush();
  return { pump, endings, keys };
}

/** Run an ending, letting both grace windows elapse under the fake clock. */
async function settle<T>(ending: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(100);
  return ending;
}

const TWO_SHELLS = [
  { id: 'shell-1', type: 'local_bash' as const },
  { id: 'shell-2', type: 'local_bash' as const },
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the ending a warm process reports', () => {
  it('reports the four-hour ceiling once, with the jobs it held', async () => {
    const { pump, endings, keys } = await warmPump([{ id: 'helper-1', type: 'local_agent' }]);
    vi.advanceTimersByTime(SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS);
    expect(await settle(pump.reap())).toBe(true);
    // Saved before the close, settled after it, under one key.
    expect(endings).toEqual([
      { reason: 'ceiling', jobs: 1, outcome: 'pending', closed: 0 },
      { reason: 'ceiling', jobs: 1, outcome: 'ended', closed: 1 },
    ]);
    expect(keys.size).toBe(1);
  });

  it('reports a slot reclaim of a process holding only shells', async () => {
    const { pump, endings } = await warmPump(TWO_SHELLS);
    expect(await settle(pump.reapReclaimable())).toBe(true);
    expect(endings).toEqual([
      { reason: 'reclaim', jobs: 2, outcome: 'pending', closed: 0 },
      { reason: 'reclaim', jobs: 2, outcome: 'ended', closed: 1 },
    ]);
  });

  it.each(['pause', 'credits'] as const)('reports a %s stop with its own reason', async (why) => {
    const { pump, endings } = await warmPump(TWO_SHELLS);
    await settle(pump.teardown('stop', why));
    expect(endings).toEqual([
      { reason: why, jobs: 2, outcome: 'pending', closed: 0 },
      { reason: why, jobs: 2, outcome: 'ended', closed: 1 },
    ]);
  });

  it('says some may still run when the process outlives its grace', async () => {
    const { pump, endings } = await warmPump(TWO_SHELLS, true);
    await settle(pump.teardown('stop', 'pause'));
    expect(endings).toEqual([
      { reason: 'pause', jobs: 2, outcome: 'pending', closed: 0 },
      { reason: 'pause', jobs: 2, outcome: 'may-remain', closed: 1 },
    ]);
  });

  it('reports a record sweep past the ceiling as the ceiling, the only time it ends work', async () => {
    const { pump, endings } = await warmPump(TWO_SHELLS);
    vi.advanceTimersByTime(SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS);
    await settle(pump.teardown('sweep'));
    expect(endings).toEqual([
      { reason: 'ceiling', jobs: 2, outcome: 'pending', closed: 0 },
      { reason: 'ceiling', jobs: 2, outcome: 'ended', closed: 1 },
    ]);
  });

  it('reports nothing for an idle end, which waits until nothing runs', async () => {
    const { pump, endings } = await warmPump([]);
    expect(await settle(pump.reap())).toBe(true);
    expect(endings).toEqual([]);
  });

  it.each(['shutdown', 'sweep', 'replace'] as const)(
    'reports nothing for a %s teardown, which is not one of these endings',
    async (reason) => {
      const { pump, endings } = await warmPump(TWO_SHELLS);
      await settle(pump.teardown(reason));
      expect(endings).toEqual([]);
    }
  );
});
