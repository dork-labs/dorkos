/**
 * A test's identity and the flat shape every report reader produces.
 *
 * No imports, on purpose. `known-failures` runs from main's copy of this
 * package in a job with no install (DOR-5579, S3), so everything it loads must
 * be plain Node. `quarantine.ts` re-exports these, so its callers are unchanged.
 */

/** A test runner the lane knows how to read. */
export const RUNNERS = ['playwright', 'vitest'] as const;
/** A test runner the lane knows how to read. */
export type Runner = (typeof RUNNERS)[number];

/** One test the runner reported, reduced to what the gates care about. */
export interface ReportedTest {
  runner: Runner;
  file: string;
  title: string;
  /** `failed` is an unexpected failure that survived its retries. */
  outcome: 'failed' | 'passed' | 'flaky' | 'skipped';
  /**
   * For a failure only: its first message line, cleaned, plus where in the
   * test file it failed (`failureSignature` in `flaky.ts`). Empty when the
   * report carried no message.
   */
  signature?: string;
}

/**
 * A test's identity across the lane: `<runner>:<file> › <title>`.
 *
 * The separator is the one Playwright's own reporters and
 * `scripts/assert-browser-tests-executed.sh` already print, so an id can be
 * copied straight out of a job log.
 *
 * Compared byte for byte, with no Unicode normalisation: a title that differs
 * only by normal form does not match, and the lane then excuses nothing for it.
 * That is the safe direction — see the note in `flaky.ts` — and it is why the
 * tooling tells you to copy a test's name rather than retype it.
 *
 * @param t - Anything carrying the three fields.
 */
export function testId(t: { runner: Runner; file: string; title: string }): string {
  return `${t.runner}:${t.file} › ${t.title}`;
}
