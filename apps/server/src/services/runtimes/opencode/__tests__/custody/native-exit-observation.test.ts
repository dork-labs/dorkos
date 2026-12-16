import { expect, it } from 'vitest';
import { waitForNativeExit } from './fixtures/native-exit-observation.js';

it('requires ENOENT plus group absence after inconclusive reads and keeps identity checks', async () => {
  const observations = ['readable', 'ESRCH', 'ENOENT', 'ENOENT'];
  let now = 0;
  let reads = 0;
  let identities = 0;
  let groups = 0;
  await waitForNativeExit({
    async readStat() {
      const value = observations[reads++];
      if (value !== 'readable') throw Object.assign(new Error(value), { code: value });
    },
    async assertCurrent() {
      identities++;
    },
    groupAbsent() {
      return ++groups === 2;
    },
    deadline: 60,
    now: () => now,
    async pause() {
      now += 15;
    },
  });
  expect({ reads, identities, groups, now }).toEqual({
    reads: 4,
    identities: 1,
    groups: 2,
    now: 45,
  });
});

it('cannot finish on ESRCH alone even when the group is already absent', async () => {
  let now = 0;
  let groupQueries = 0;
  await expect(
    waitForNativeExit({
      async readStat() {
        throw Object.assign(new Error('task exited during read'), { code: 'ESRCH' });
      },
      async assertCurrent() {
        throw new Error('unexpected identity query');
      },
      groupAbsent() {
        groupQueries++;
        return true;
      },
      deadline: 30,
      now: () => now,
      async pause() {
        now += 15;
      },
    })
  ).rejects.toThrow('before its deadline');
  expect(now).toBe(30);
  expect(groupQueries).toBe(0);
});

it('preserves unexpected reads and mismatched live identity as failures', async () => {
  const denied = Object.assign(new Error('read denied'), { code: 'EACCES' });
  const mismatch = new Error('original process identity changed');
  for (const failure of [denied, mismatch]) {
    await expect(
      waitForNativeExit({
        async readStat() {
          if (failure === denied) throw denied;
        },
        async assertCurrent() {
          throw mismatch;
        },
        groupAbsent() {
          throw new Error('unexpected absence query');
        },
        deadline: 1,
        now: () => 0,
        async pause() {
          throw new Error('unexpected retry');
        },
      })
    ).rejects.toBe(failure);
  }
});
