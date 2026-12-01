/**
 * Lines of test each package added since a base commit (DOR-5581).
 *
 * The count part of a ceiling is what lets a package delete source without
 * failing. Once a package's tests have grown past its count (allowed, under its
 * ratio), it rides on the ratio alone, and deleting source pushes the ratio up:
 * on Nov 30 2026 apps/server held 928,789 test lines against a count of
 * 872,150, at 1.199 against 1.2, so a PR that removed 1.5k lines of source
 * failed. With `--base`, `check-test-ratio.ts` fails a package past both parts
 * only when this says it added lines of test: deleting source never fails a
 * package that added no tests, as the header promises.
 *
 * Only the test files that differ from the base are read, in the working tree
 * (tracked and untracked, as `measure` reads it) and at the base, with no rename
 * detection, so a moved test file counts as removed in one place and added in
 * the other.
 *
 * @module scripts/test-ratio/test-delta
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { countLines, isTestFile, packageOf, SKIPPED_FILE } from './counting.ts';

function git(root: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * Lines of test added, per package, from `base` to the working tree. Negative
 * when a package removed more test lines than it added; a package whose test
 * files did not change is absent.
 *
 * @param root - The tree to measure.
 * @param base - A commit this checkout has.
 */
export function testLinesAdded(root: string, base: string): Record<string, number> {
  const paths = ['--', '*.ts', '*.tsx'];
  const changed = [
    ...git(root, ['diff', '--no-renames', '--name-only', '-z', base, ...paths]).split('\0'),
    ...git(root, ['ls-files', '-z', '--others', '--exclude-standard', ...paths]).split('\0'),
  ];
  const added: Record<string, number> = {};
  for (const file of new Set(changed)) {
    if (!file || SKIPPED_FILE.test(file) || !isTestFile(file)) continue;
    let now = 0;
    try {
      now = countLines(readFileSync(join(root, file), 'utf8'));
    } catch {
      // deleted in the working tree
    }
    let then = 0;
    try {
      then = countLines(git(root, ['show', `${base}:${file}`]));
    } catch {
      // added since the base
    }
    const pkg = packageOf(file);
    added[pkg] = (added[pkg] ?? 0) + now - then;
  }
  return added;
}
