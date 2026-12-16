/**
 * What the repo's turn reads from the process table (`scripts/load-gate/process-tree.ts`):
 * ancestry, a job tree's CPU time, and when that tree has gone idle. The last
 * case reads the real table for two child processes this test starts and ends.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import {
  IDLE_EXEMPT_JOBS,
  IdleWatch,
  ancestorsFrom,
  idleWatcher,
  parentMap,
  parseCpuTime,
  processTable,
  treeCpu,
} from '../load-gate/process-tree.ts';

describe('ancestry', () => {
  const parents = parentMap(' 1     0\n  40    1\n 300   40\n4000  300\nnot a line\n');

  it('follows the chain to the top', () => {
    expect([...ancestorsFrom(4000, parents)!]).toEqual([4000, 300, 40]);
  });

  it('is unknown when a pid on the way is not listed', () => {
    expect(ancestorsFrom(5000, parents)).toBeNull();
  });

  it('is unknown when the chain loops', () => {
    expect(
      ancestorsFrom(
        7,
        new Map([
          [7, 8],
          [8, 7],
        ])
      )
    ).toBeNull();
  });
});

describe('parseCpuTime', () => {
  it('reads macOS minutes and seconds, and Linux hours with days', () => {
    expect(parseCpuTime('985:21.39')).toBeCloseTo(985 * 60 + 21.39);
    expect(parseCpuTime('0:00.05')).toBeCloseTo(0.05);
    expect(parseCpuTime('01:02:03')).toBe(3_723);
    expect(parseCpuTime('2-01:00:00')).toBe(2 * 86_400 + 3_600);
  });

  it('refuses anything else', () => {
    expect(parseCpuTime('soon')).toBeNull();
    expect(parseCpuTime('')).toBeNull();
  });
});

describe('treeCpu', () => {
  const table = processTable(
    ['  1 0 9:00.00', ' 10 1 0:01.00', ' 11 10 0:02.50', ' 12 11 0:00.25', ' 20 1 5:00.00'].join(
      '\n'
    )
  );

  it('sums a process and every descendant, and nothing beside them', () => {
    expect(treeCpu(10, table)).toEqual(
      new Map([
        [10, 1],
        [11, 2.5],
        [12, 0.25],
      ])
    );
  });

  it('is unknown once the top process is gone', () => {
    expect(treeCpu(99, table)).toBeNull();
  });
});

describe('IdleWatch', () => {
  const MINUTE = 60_000;
  const tree = (...cpu: number[]) => new Map(cpu.map((seconds, index) => [100 + index, seconds]));

  it('calls a tree idle once it has done next to nothing for the whole window', () => {
    const watch = new IdleWatch(10 * MINUTE);
    // What it used before the first reading is not this window's work.
    expect(watch.observe(0, tree(500))).toBe('quiet');
    for (let minute = 1; minute < 10; minute += 1) {
      expect(watch.observe(minute * MINUTE, tree(500 + minute * 0.1))).toBe('quiet');
    }
    expect(watch.observe(10 * MINUTE, tree(501))).toBe('idle');
  });

  it('never calls a working tree idle, and starts the window again at each burst', () => {
    const watch = new IdleWatch(10 * MINUTE);
    watch.observe(0, tree(0));
    expect(watch.observe(5 * MINUTE, tree(30))).toBe('working');
    expect(watch.observe(14 * MINUTE, tree(30))).toBe('quiet');
    expect(watch.observe(15 * MINUTE, tree(30))).toBe('idle');
  });

  it('judges each window on its own, so slow ticking never adds up to work', () => {
    const watch = new IdleWatch(10 * MINUTE);
    watch.observe(0, tree(0));
    // 0.5% of a core for an hour: idle every window, never working.
    const states = Array.from({ length: 60 }, (_, i) =>
      watch.observe((i + 1) * MINUTE, tree((i + 1) * 0.3))
    );
    expect(states).not.toContain('working');
    expect(states.filter((state) => state === 'idle')).toHaveLength(6);
  });

  it('counts a new process with everything it has used', () => {
    const watch = new IdleWatch(10 * MINUTE);
    watch.observe(0, tree(0));
    expect(watch.observe(5 * MINUTE, tree(0, 20))).toBe('working');
    expect(watch.observe(10 * MINUTE, tree(0, 20))).toBe('quiet');
  });

  it('starts the window again when the table cannot be read', () => {
    const watch = new IdleWatch(10 * MINUTE);
    watch.observe(0, tree(0));
    expect(watch.observe(9 * MINUTE, null)).toBe('quiet');
    expect(watch.observe(10 * MINUTE, tree(0))).toBe('quiet');
    expect(watch.observe(20 * MINUTE, tree(0))).toBe('idle');
  });
});

describe('idleWatcher', () => {
  it('reads nothing before the job has a pid, then at most once a sample', () => {
    const job: { pid?: number } = {};
    const reads: number[] = [];
    const check = idleWatcher(
      () => job.pid,
      1_000,
      (root) => {
        reads.push(root);
        return new Map([[root, 0]]);
      }
    );
    expect(check(0)).toBe('quiet');
    job.pid = 42;
    check(0);
    check(50);
    check(100);
    expect(reads).toEqual([42, 42]);
    expect(check(1_100)).toBe('idle');
  });

  it('leaves out jobs whose work runs outside their own tree', () => {
    expect(IDLE_EXEMPT_JOBS.has('docker')).toBe(true);
    expect(IDLE_EXEMPT_JOBS.has('docker-compose')).toBe(true);
    expect(IDLE_EXEMPT_JOBS.has('pnpm')).toBe(false);
  });

  const started: ChildProcess[] = [];
  afterEach(() => {
    // Only the processes this test started, by their own handle.
    for (const child of started.splice(0)) child.kill('SIGKILL');
  });

  /** Watch one real child for `forMs`, returning every state it was judged in. */
  async function watchChild(args: string[], forMs: number): Promise<Set<string>> {
    const child = spawn(process.execPath, args, { stdio: 'ignore' });
    started.push(child);
    // Over a second: Linux `ps` prints whole seconds of CPU, so a shorter window
    // would read a busy child's first second as no work at all.
    const check = idleWatcher(() => child.pid, 2_500);
    const seen = new Set<string>();
    const until = Date.now() + forMs;
    while (Date.now() < until && !seen.has('idle')) {
      seen.add(check(Date.now()));
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return seen;
  }

  it('calls a sleeping process idle and a busy one not, from the real process table', async () => {
    expect(await watchChild(['-e', 'setTimeout(() => {}, 30_000)'], 6_000)).toContain('idle');
    const busy = await watchChild(['-e', 'for (;;) {}'], 4_000);
    expect(busy).not.toContain('idle');
    expect(busy).toContain('working');
  }, 15_000);
});
