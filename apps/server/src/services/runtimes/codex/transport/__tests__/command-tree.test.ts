import { describe, expect, it } from 'vitest';
import { endLeftovers, stopCommands, stopTasks, type ProcessTable } from '../command-tree.js';

type Procs = Record<number, { parent: number; start: string }>;

/** A fake process table; signals are recorded, never sent (SIGKILL removes the entry). */
function fakeTable(procs: Procs) {
  const signals: string[] = [];
  const table: ProcessTable = {
    childrenOf: async (pid) =>
      Object.entries(procs)
        .filter(([, p]) => p.parent === pid)
        .map(([id]) => Number(id)),
    startedAt: async (pid) => procs[pid]?.start,
    signal: (pid, signal) => {
      signals.push(`${pid}:${signal}`);
      if (signal === 'SIGKILL') delete procs[pid];
    },
  };
  return { table, signals };
}

/**
 * A fake Codex app-server (pid 50) that lists no `osPid` (as Codex 0.163
 * does, unless `osPids` names one) and runs `onTerminate` for each terminate.
 */
function fakeHost(
  onTerminate: (processId: string) => void | Promise<never>,
  osPids: Record<string, number> = {}
) {
  return {
    pid: 50,
    client: {
      request: async (method: string, params: { processId?: string }) => {
        if (method === 'thread/backgroundTerminals/list')
          return {
            data: Object.entries(osPids).map(([processId, osPid]) => ({ processId, osPid })),
          };
        await onTerminate(params.processId!);
        return { terminated: true };
      },
    },
  } as never;
}

const ref = (processId: string) => ({ threadId: 'thread-1', processId });

/** App-server 50: terminal 100 (with a plain and an own-group child), and terminal 200. */
function twoTerminals(): Procs {
  return {
    100: { parent: 50, start: 'Mon 10:00:00' },
    101: { parent: 100, start: 'Mon 10:00:01' },
    102: { parent: 100, start: 'Mon 10:00:02' },
    200: { parent: 50, start: 'Mon 10:05:00' },
    201: { parent: 200, start: 'Mon 10:05:01' },
  };
}

describe('stopCommands', () => {
  it('ends the own-group grandchild of the terminal Codex stopped, and nothing of another', async () => {
    const procs = twoTerminals();
    const { table, signals } = fakeTable(procs);
    const host = fakeHost(() => {
      delete procs[100]; // Codex ends the terminal's process group
      delete procs[101];
    });
    await expect(stopCommands(host, [ref('a')], 1_000, table, 0)).resolves.toEqual({
      terminated: [true],
      leftovers: 'ended',
    });
    expect(signals).toEqual(['102:SIGTERM', '102:SIGKILL']);
  });

  it('leaves alone a stranger that took a freed pid, and anything started after the listing', async () => {
    const procs = twoTerminals();
    const { table, signals } = fakeTable(procs);
    const host = fakeHost(() => {
      delete procs[100];
      delete procs[101];
      procs[102] = { parent: 1, start: 'Mon 11:30:00' }; // 102 ended; a stranger has its pid
      procs[103] = { parent: 102, start: 'Mon 11:30:01' };
    });
    const outcome = await stopCommands(host, [ref('a')], 1_000, table, 0);
    expect(signals).toEqual([]);
    expect(outcome.leftovers).toBe('none');
  });

  it('bails out when more terminals died than Codex stopped: ends nothing, says some may still run', async () => {
    const procs: Procs = {
      ...twoTerminals(),
      300: { parent: 50, start: 'Mon 09:00:00' }, // a tool server the app-server runs
      301: { parent: 300, start: 'Mon 09:00:01' },
    };
    const { table, signals } = fakeTable(procs);
    const host = fakeHost(() => {
      delete procs[100];
      delete procs[200]; // another command ended by itself at the same moment
    });
    const outcome = await stopCommands(host, [ref('a')], 1_000, table, 0);
    expect(signals).toEqual([]);
    expect(outcome).toEqual({ terminated: [true], leftovers: 'may-remain' });
    expect(Object.keys(procs).map(Number)).toEqual([101, 102, 201, 300, 301]);
  });

  it('says some work may still run when it cannot list the commands', async () => {
    const { table, signals } = fakeTable(twoTerminals());
    const host = { ...(fakeHost(() => {}) as object), pid: undefined } as never;
    const outcome = await stopCommands(host, [ref('a')], 1_000, table, 0);
    expect(signals).toEqual([]);
    expect(outcome.leftovers).toBe('may-remain');
  });

  it('says some work may still run for a command whose app-server is gone', async () => {
    const task = { processKey: 'k', threadId: 'thread-1', processId: 'a' };
    await expect(stopTasks([task], () => undefined, 1_000)).resolves.toBe('may-remain');
  });

  it('runs stops on one app-server one at a time, so each sees only its own terminal die', async () => {
    const procs = twoTerminals();
    procs[202] = { parent: 200, start: 'Mon 10:05:02' };
    const { table, signals } = fakeTable(procs);
    const ends: Record<string, number[]> = { a: [100, 101], b: [200, 201] };
    const host = fakeHost((id) => ends[id]!.forEach((pid) => delete procs[pid]));
    await Promise.all([
      stopCommands(host, [ref('a')], 1_000, table, 0),
      stopCommands(host, [ref('b')], 1_000, table, 0),
    ]);
    expect(signals.sort()).toEqual(['102:SIGKILL', '102:SIGTERM', '202:SIGKILL', '202:SIGTERM']);
  });

  it('uses the terminal Codex names as osPid, when it names one', async () => {
    const procs = twoTerminals();
    const { table, signals } = fakeTable(procs);
    const host = fakeHost(
      () => {
        delete procs[100];
        delete procs[101];
        delete procs[200]; // not listed: osPid named only 100
      },
      { a: 100 }
    );
    await stopCommands(host, [ref('a')], 1_000, table, 0);
    expect(signals).toEqual(['102:SIGTERM', '102:SIGKILL']);
  });

  it('rethrows a single failed terminate and ends nothing', async () => {
    const { table, signals } = fakeTable(twoTerminals());
    const host = fakeHost(() => Promise.reject(new Error('timed out')));
    await expect(stopCommands(host, [ref('a')], 1_000, table, 0)).rejects.toThrow('timed out');
    expect(signals).toEqual([]);
  });
});

describe('endLeftovers', () => {
  it('sends SIGKILL only to a leftover still matching after SIGTERM', async () => {
    const procs: Procs = { 7: { parent: 1, start: 'a' }, 8: { parent: 1, start: 'b' } };
    const { table, signals } = fakeTable(procs);
    table.signal = (pid, signal) => {
      signals.push(`${pid}:${signal}`);
      if (pid === 7) delete procs[7]; // 7 honours SIGTERM
    };
    const listed = [
      { pid: 6, startedAt: 'gone', terminal: 6 },
      { pid: 7, startedAt: 'a', terminal: 6 },
      { pid: 8, startedAt: 'b', terminal: 6 },
    ];
    await endLeftovers(listed, 1, table, 0);
    expect(signals).toEqual(['7:SIGTERM', '8:SIGTERM', '8:SIGKILL']);
  });
});
