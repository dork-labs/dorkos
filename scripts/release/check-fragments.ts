/**
 * Check changelog fragments with the release commit's own parser, so a
 * fragment the daily release would refuse can't merge in the first place.
 *
 * The release commit parses every fragment with {@link parseFragments} and
 * stops at the first one it can't place. On 2026-12-24 that was a `# comment`
 * line inside a `covers:` list, which no pull request check had read. This
 * runs the same parser, one file at a time, so every bad file is named.
 *
 * --help
 * Purpose: parse each changelog fragment given with the daily release's own
 *          parser (scripts/release/fragments.ts) and name every one it refuses.
 * Runs in: the required `fragment-present` job, on the fragments a pull request
 *          added, changed or renamed (pull_request and merge_group).
 * To fix:  edit the named fragment as the message says: only a `covers:` list
 *          of `- item` lines in frontmatter (no comments), then `### Category`
 *          headings with bullets (changelog/README.md).
 * Usage:   node scripts/release/check-fragments.ts <fragment.md>...
 *          (no files: passes. Exit 1: a fragment is refused. Exit 2: unreadable.)
 * --help end
 *
 * @module scripts/release/check-fragments
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { runIfMain } from '../../packages/cli/scripts/release-branch/entry.ts';
import { exitOnHelp } from '../lib/gate-help.mjs';
import { ReleaseCommitError } from './errors.ts';
import { parseFragments } from './fragments.ts';

/** One file to check: its name inside `changelog/unreleased/` and its text. */
export interface FragmentFile {
  readonly name: string;
  readonly text: string;
}

/** Return why each file would stop the release commit; empty when none would. */
export function fragmentProblems(files: readonly FragmentFile[]): string[] {
  const problems: string[] = [];
  for (const file of files) {
    if (file.name === '.gitkeep') continue;
    try {
      parseFragments([file]);
    } catch (error) {
      if (!(error instanceof ReleaseCommitError)) throw error;
      problems.push(error.message);
    }
  }
  return problems;
}

/** Run the CLI over `argv` (file paths); returns the exit code. */
export function main(argv: readonly string[]): number {
  let files: FragmentFile[];
  try {
    files = argv.map((path) => ({ name: basename(path), text: readFileSync(path, 'utf8') }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  const problems = fragmentProblems(files);
  for (const problem of problems) console.error(`::error::${problem}`);
  if (problems.length) {
    console.error('The daily release would refuse these. See changelog/README.md.');
    return 1;
  }
  console.log(`${files.length} fragment(s) parse as the release commit reads them.`);
  return 0;
}

runIfMain(import.meta.url, () => {
  exitOnHelp(import.meta.url);
  return main(process.argv.slice(2));
});
