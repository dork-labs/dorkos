/**
 * Ending a chat's processes is proven against the operating system (spec
 * `space-computer-contract` O9). The processes are this test's own children,
 * each ended by its own pid.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSession } from '../../../agent-types.js';
import {
  chatProcessesOf,
  endChatProcesses,
  holdChatProcess,
  listChatProcesses,
} from '../chat-processes.js';
import { systemProcessProbe } from '../../warm-process-ledger.js';

const mine: number[] = [];

afterEach(() => {
  for (const pid of mine.splice(0)) systemProcessProbe.signal(pid, 'SIGKILL');
});

const alive = (pid: number) => systemProcessProbe.signal(pid, 0);
const owned = (pid: number) => ({ pid, startedAt: systemProcessProbe.startTimeOf(pid)! });

/** A process that ignores nothing and does nothing. */
async function idle(): Promise<ChildProcess & { pid: number }> {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  await once(child, 'spawn');
  mine.push(child.pid!);
  return child as ChildProcess & { pid: number };
}

/** A process with a child in a group of its own, which ignores a polite end: a background shell. */
async function withShell(): Promise<{ parent: ChildProcess & { pid: number }; shell: number }> {
  const shell = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('up')";
  const parent = spawn(process.execPath, [
    '-e',
    `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(shell)}], { detached: true });
     c.stdout.once('data', () => console.log(c.pid)); setInterval(() => {}, 1000)`,
  ]);
  const [line] = await once(parent.stdout!, 'data');
  const pid = Number(String(line));
  mine.push(parent.pid!, pid);
  return { parent: parent as ChildProcess & { pid: number }, shell: pid };
}

const endOf = (child: ChildProcess) => async () => {
  child.kill('SIGKILL');
  await once(child, 'exit');
};

describe('ending a chat’s processes', () => {
  it('ends a child that outlives its parent, and only then says they are gone', async () => {
    const { parent, shell } = await withShell();
    let shellAfterParent = false;
    const gone = await endChatProcesses([owned(parent.pid)], async () => {
      await endOf(parent)();
      shellAfterParent = alive(shell);
    });
    expect(shellAfterParent).toBe(true);
    expect(gone).toBe(true);
    expect(alive(shell)).toBe(false);
  }, 20_000);

  it('ends a shell listed before its parent was closed by somebody else', async () => {
    const { parent, shell } = await withShell();
    const listed = listChatProcesses([owned(parent.pid)]);
    expect(listed!.map((one) => one.pid)).toEqual(expect.arrayContaining([parent.pid, shell]));
    await endOf(parent)();
    expect(alive(shell)).toBe(true);
    expect(await endChatProcesses(listed!, async () => undefined)).toBe(true);
    expect(alive(shell)).toBe(false);
  }, 20_000);

  it('leaves alone a stranger that was given the same pid', async () => {
    const { parent, shell } = await withShell();
    const past = { pid: parent.pid, startedAt: 'Thu Dec 24 01:02:03 2026' };
    expect(await endChatProcesses([past], async () => undefined)).toBe(true);
    expect(alive(parent.pid)).toBe(true);
    expect(alive(shell)).toBe(true);
  }, 20_000);

  it.each([
    ['the children can’t be listed', { processTable: () => null }],
    [
      'one of them won’t go',
      { signal: (pid: number, sig: NodeJS.Signals | 0) => sig !== 0 || alive(pid) },
    ],
  ])(
    'does not say they are gone when %s',
    async (_name, broken) => {
      const child = await idle();
      const root = owned(child.pid);
      const probe = { ...systemProcessProbe, ...broken };
      const end = 'signal' in broken ? async () => undefined : endOf(child);
      expect(await endChatProcesses([root], end, { probe })).toBe(false);
    },
    20_000
  );
});

describe('naming a chat’s processes', () => {
  const ledger = (pids: number[]) => ({
    read: () => ({
      owner: { pid: 1, startedAt: 'then' },
      processes: pids.map((pid) => ({ pid, startedAt: `start-${pid}` })),
    }),
  });

  it('names each from spawn to exit, and says when it cannot', () => {
    const session = {} as AgentSession;
    expect(chatProcessesOf(session, false, ledger([]))).toEqual([]);
    expect(chatProcessesOf(session, true, ledger([]))).toBeUndefined();
    const exited = holdChatProcess(session, 11);
    expect(chatProcessesOf(session, true, ledger([11, 12]))).toEqual([
      { pid: 11, startedAt: 'start-11' },
    ]);
    // Its start time was never read, so nothing can prove which process it is.
    expect(chatProcessesOf(session, true, ledger([12]))).toBeUndefined();
    exited();
    expect(chatProcessesOf(session, false, ledger([12]))).toEqual([]);
  });
});
