/**
 * Fail when a GitHub workflow does not set `DO_NOT_TRACK: '1'` for the whole run.
 *
 * --help
 * Purpose: keep test, QA and CI runs of DorkOS out of analytics. A published or
 *          packaged build can send by default, so every workflow sets the kill
 *          switch once, at the top, and a new workflow can't forget it (DOR-5726).
 * Runs in: the required `typecheck` job; by hand.
 * To fix:  add `DO_NOT_TRACK: '1'` to the workflow's top-level `env:` block
 *          (create the block above `jobs:` if there is none).
 * Usage:   pnpm check:ci-do-not-track [repo-root]
 * --help end
 *
 * The read is line-based on purpose: a top-level `env:` key sits at column 0, and
 * its entries sit two spaces in. A job-level or step-level `env:` never counts,
 * because a step that forgets it would not be covered.
 *
 * @module scripts/ci/do-not-track
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exitOnHelp } from '../lib/gate-help.mjs';

/**
 * Workflows that never run DorkOS code, each with the reason. Keep this short:
 * a workflow that starts any DorkOS build or test belongs under the rule.
 *
 * `claude-code-review.yml` only runs the review action over a diff. It is also
 * on `ci/security/lens-refused-paths`, so an edit to it needs Security's read
 * before a PR may open.
 */
export const EXEMPT_WORKFLOWS: ReadonlySet<string> = new Set(['claude-code-review.yml']);

/** Matches the one accepted spelling of the entry, with an optional trailing comment. */
const ENTRY = /^ {2}DO_NOT_TRACK:\s*(?:'1'|"1"|1)\s*(?:#.*)?$/;

/**
 * Whether a workflow's text sets `DO_NOT_TRACK` to 1 in its top-level `env:` block.
 *
 * @param text - The workflow file's text.
 * @returns True when the top-level `env:` block carries the entry.
 * @internal Exported for testing.
 */
export function setsDoNotTrack(text: string): boolean {
  let inEnv = false;
  for (const line of text.split('\n')) {
    if (/^env:\s*(?:#.*)?$/.test(line)) {
      inEnv = true;
      continue;
    }
    // A new top-level key (column 0, not a comment) ends the block.
    if (inEnv && /^\S/.test(line) && !line.startsWith('#')) inEnv = false;
    if (inEnv && ENTRY.test(line)) return true;
  }
  return false;
}

/**
 * The workflow files under a repo that do not set `DO_NOT_TRACK` at the top.
 *
 * @param repoRoot - The repository root.
 * @returns Repo-relative paths, sorted.
 */
export function workflowsMissingDoNotTrack(repoRoot: string): string[] {
  const dir = join(repoRoot, '.github', 'workflows');
  return readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name) && !EXEMPT_WORKFLOWS.has(name))
    .filter((name) => !setsDoNotTrack(readFileSync(join(dir, name), 'utf8')))
    .map((name) => `.github/workflows/${name}`)
    .sort();
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];

if (isMain) {
  exitOnHelp(import.meta.url);
  const repoRoot =
    process.argv[2] ?? join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
  const missing = workflowsMissingDoNotTrack(repoRoot);
  if (missing.length > 0) {
    console.error(`check-ci-do-not-track: ${missing.length} workflow(s) without DO_NOT_TRACK:\n`);
    for (const file of missing) console.error(`  ${file}`);
    console.error(
      "\nAdd `DO_NOT_TRACK: '1'` to the top-level `env:` block (contributing/ci.md, 'Telemetry in test runs')."
    );
    process.exit(1);
  }
  console.log('check-ci-do-not-track: every workflow sets DO_NOT_TRACK.');
}
