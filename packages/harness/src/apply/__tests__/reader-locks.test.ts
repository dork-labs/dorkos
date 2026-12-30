/**
 * The reader tests' rule for failed reads: a short Windows lock passes, a gap never does (DOR-5802).
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { expectOnlyShortLocks, LONGEST_LOCK_MS } from './reader-locks.fixtures.js';

describe('expectOnlyShortLocks', () => {
  it('AP-10: passes when every read worked', () => {
    expect(() => expectOnlyShortLocks({ codes: {}, longestMs: 0 }, 'linux')).not.toThrow();
  });

  it('AP-10: passes a short lock on Windows, and only there', () => {
    const lock = { codes: { EPERM: 34_359 }, longestMs: 1_100 };
    expect(() => expectOnlyShortLocks(lock, 'win32')).not.toThrow();
    expect(() => expectOnlyShortLocks(lock, 'linux')).toThrow();
  });

  it('AP-10: fails a missing file on Windows, even beside a lock', () => {
    expect(() =>
      expectOnlyShortLocks({ codes: { EPERM: 3, ENOENT: 1 }, longestMs: 2 }, 'win32')
    ).toThrow(/ENOENT/);
  });

  it('AP-10: fails a lock that does not let go', () => {
    expect(() =>
      expectOnlyShortLocks({ codes: { EPERM: 9 }, longestMs: LONGEST_LOCK_MS }, 'win32')
    ).toThrow(/kept the file locked/);
  });
});
