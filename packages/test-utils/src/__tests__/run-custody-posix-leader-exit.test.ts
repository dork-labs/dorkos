import { execFile } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

type Identity = { pid: number; parent: number; group: number; birth: string; executable: string };
type Receipt = {
  root: string;
  version: number;
  platform: string;
  node: string;
  passed: boolean;
  errors: string[];
  before: { leader: Identity; descendant: Identity; positive: Identity };
  afterLeaderExit: {
    leaderExit: { kind: string; code: number; signal: null };
    leaderMissing: boolean;
    descendant: Identity;
    challenge: boolean;
    mainAlive: boolean;
  };
  afterCleanup: {
    descendantMissing: boolean;
    groupAbsent: boolean;
    positive: Identity;
    challenge: boolean;
  };
};

function readReceipt(stdout: string, executable: string): Receipt {
  const receipt = JSON.parse(stdout.trim()) as Receipt;
  expect(receipt).toMatchObject({
    version: 1,
    platform: 'linux',
    passed: true,
    errors: [],
    leaderExitedDescendantLive: true,
    cleanedOwned: true,
    unrelatedPositiveAlive: true,
  });
  expect(receipt.node).toBe(process.version);
  const { leader, descendant, positive } = receipt.before;
  for (const identity of [leader, descendant, positive]) {
    expect(Number.isSafeInteger(identity.pid) && identity.pid > 0).toBe(true);
    expect(Number.isSafeInteger(identity.parent) && identity.parent > 0).toBe(true);
    expect(Number.isSafeInteger(identity.group) && identity.group > 0).toBe(true);
    expect(identity.executable).toBe(executable);
    expect(identity.birth).toMatch(/^\d+$/);
  }
  expect(new Set([leader.pid, descendant.pid, positive.pid]).size).toBe(3);
  expect(descendant.parent).toBe(leader.pid);
  expect(descendant.group).toBe(leader.group);
  expect(positive.group).not.toBe(leader.group);
  expect(receipt.afterLeaderExit).toMatchObject({
    leaderExit: { kind: 'exited', code: 23, signal: null },
    leaderMissing: true,
    challenge: true,
    mainAlive: true,
  });
  for (const key of ['pid', 'birth', 'group', 'executable'] as const)
    expect(receipt.afterLeaderExit.descendant[key]).toBe(descendant[key]);
  expect(receipt.afterCleanup).toEqual({
    descendantMissing: true,
    groupAbsent: true,
    positive,
    challenge: true,
  });
  return receipt;
}

// Only this new native row needs Linux procfs; no existing case or host support is changed.
it.runIf(process.platform === 'linux')(
  'joins an ordinary descendant after its leader exits while an unrelated owned control stays live (Linux)',
  async () => {
    const fixture = fileURLToPath(new URL('./fixtures/posix-leader-exit.mjs', import.meta.url));
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [fixture, '--witness'], {
      env: {},
      shell: false,
      timeout: 30_000,
      maxBuffer: 64 * 1024,
    });
    expect(stderr).toBe('');
    const receipt = readReceipt(stdout, await realpath(process.execPath));
    expect(dirname(receipt.root)).toBe(await realpath('/tmp'));
    expect(basename(receipt.root)).toMatch(/^custody-leader-[a-zA-Z0-9]+$/);
    await expect(lstat(receipt.root)).rejects.toMatchObject({ code: 'ENOENT' });
  },
  35_000
);

it('requires actual after-leader identity and cleanup evidence rather than summary flags alone', () => {
  const leader = { pid: 101, parent: 90, group: 90, birth: '1001', executable: '/fixture/node' };
  const descendant = {
    pid: 102,
    parent: 101,
    group: 90,
    birth: '1002',
    executable: '/fixture/node',
  };
  const positive = { pid: 103, parent: 80, group: 80, birth: '1003', executable: '/fixture/node' };
  const receipt = {
    version: 1,
    platform: 'linux',
    node: process.version,
    passed: true,
    errors: [],
    leaderExitedDescendantLive: true,
    cleanedOwned: true,
    unrelatedPositiveAlive: true,
    before: { leader, descendant, positive },
    afterLeaderExit: {
      leaderExit: { kind: 'exited', code: 23, signal: null },
      leaderMissing: true,
      descendant: { ...descendant, parent: 1 },
      challenge: true,
      mainAlive: true,
    },
    afterCleanup: { descendantMissing: true, groupAbsent: true, positive, challenge: true },
  };
  expect(() => readReceipt(JSON.stringify(receipt), '/fixture/node')).not.toThrow();
  for (const changed of [
    {
      ...receipt,
      afterLeaderExit: { ...receipt.afterLeaderExit, descendant: { ...descendant, birth: '9999' } },
    },
    { ...receipt, afterCleanup: { ...receipt.afterCleanup, groupAbsent: false } },
    { ...receipt, afterCleanup: { ...receipt.afterCleanup, positive: { ...positive, pid: 102 } } },
    { ...receipt, afterLeaderExit: undefined },
  ])
    expect(() => readReceipt(JSON.stringify(changed), '/fixture/node')).toThrow();
});
