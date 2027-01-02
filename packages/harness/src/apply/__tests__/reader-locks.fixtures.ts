/**
 * What a reader polling a file through atomic replaces is allowed to run into.
 *
 * Windows can refuse to open a file for a moment while a rename replaces it.
 * That is a lock, not a gap: in 8.8 million reads on a Windows runner the only
 * two failures were `EPERM`, and the file was still listed in its folder both
 * times (DOR-5802).
 *
 * A read that finds NO file (`ENOENT`) fails on every platform. On Windows a
 * plain read really can find none while a rename lands, so there the tests look
 * again through `@dorkos/shared/file-swap` and record a failure only when that
 * reader found none either. On macOS and Linux the plain read is the verdict.
 */
import { expect } from 'vitest';

/** The codes Windows gives a reader that arrives while the file is locked. */
const LOCK_CODES: readonly string[] = ['EPERM', 'EBUSY', 'EACCES'];

/** The longest unbroken stretch of locked reads that still counts as a moment. */
export const LONGEST_LOCK_MS = 5_000;

/** The reads that threw while a file was being rewritten. */
export interface FailedReads {
  /** How many, by error code. */
  codes: Record<string, number>;
  /** The longest time that passed with no read succeeding, in milliseconds. */
  longestMs: number;
}

/**
 * Fail on any read that threw, except a short lock on Windows.
 *
 * @param failed - What the reader recorded.
 * @param platform - The platform to judge by; a test passes its own.
 */
export function expectOnlyShortLocks(
  failed: FailedReads,
  platform: NodeJS.Platform = process.platform
): void {
  const locksAllowed = platform === 'win32';
  const gaps = Object.entries(failed.codes).filter(
    ([code]) => !(locksAllowed && LOCK_CODES.includes(code))
  );
  expect(
    Object.fromEntries(gaps),
    `Reads failed while the file was being replaced (longest stretch ${failed.longestMs} ms). ` +
      `ENOENT means a reader found no file: a plain read on macOS or Linux, a read through ` +
      `@dorkos/shared/file-swap on Windows.`
  ).toEqual({});
  expect(
    failed.longestMs,
    `Windows kept the file locked: ${JSON.stringify(failed.codes)}`
  ).toBeLessThan(LONGEST_LOCK_MS);
}
