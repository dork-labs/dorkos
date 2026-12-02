/**
 * How the test budget counts (`check-test-ratio.ts`, `test-delta.ts`): which
 * files are tests, which package a file is in, and what a line is.
 *
 * @module scripts/test-ratio/counting
 */

/** Test files, wherever they sit. */
export const TEST_FILE = /(^|\/)__tests__\/|\.(test|spec)\.tsx?$/;

/** Declaration and generated files: neither source anyone writes nor tests. */
export const SKIPPED_FILE = /\.d\.ts$|\.gen\.tsx?$|(^|\/)generated\//;

/**
 * The package a repo-relative path belongs to.
 *
 * @param file - A repo-relative path.
 */
export function packageOf(file: string): string {
  const parts = file.split('/');
  if ((parts[0] === 'apps' || parts[0] === 'packages') && parts.length > 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts.length > 1 ? (parts[0] ?? '.') : '.';
}

/**
 * Whether a repo-relative path is a test file.
 *
 * @param file - A repo-relative path.
 */
export function isTestFile(file: string): boolean {
  return TEST_FILE.test(file);
}

/**
 * Non-blank lines in a file's text.
 *
 * @param text - The file's contents.
 */
export function countLines(text: string): number {
  let n = 0;
  for (const line of text.split('\n')) if (line.trim()) n += 1;
  return n;
}
