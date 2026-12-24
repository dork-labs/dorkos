import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { scriptsBuildArgs } from './scripts-build.ts';

/**
 * The lighter checks `pnpm check preopen` runs before a PR opens (DOR-4728).
 *
 * The full `pnpm check verify` runs four steps. Preopen keeps the one that catches the
 * most, the affected typecheck and lint, narrows the rest, and adds the repo-wide
 * checks a PR's first CI run fails on most often
 * (ci/ledger/261224-000015-preopen-repo-wide.md):
 *
 *   scripts-build    the build prerequisites when `typecheck:scripts` or the full
 *                     scripts suite needs them and they are missing
 *   nul-bytes         `scripts/check-nul-bytes.sh`, as the required `typecheck` job runs it
 *   dead-doc-paths    `scripts/check-dead-doc-paths.sh`, the same
 *   vocab-gate        `pnpm run check:vocab-gate`, the same
 *   typecheck:scripts `pnpm typecheck:scripts`, as the `harness` job runs it, when the
 *                     full scripts suite does not (it starts with that typecheck)
 *   test:scripts      the whole scripts suite, when the change can reach it (the
 *                     scope `scripts/scripts-test-scope.sh` holds, plus `.agents/`,
 *                     `.claude/`, `.github/` and the root `package.json`)
 *   scripts-repo      otherwise, the repo-wide scripts suites alone
 *                     (the `scripts-repo` project of `scripts/vitest.config.ts`): they
 *                     read the whole tree, so any change can break them, and the
 *                     required `typecheck` workflow runs them on every PR
 *   lint:changed      ESLint on the changed files from the root, in place of `eslint .`
 *   lint:root         the full `eslint .`, when the root lint setup itself changed or
 *                     too many files did to list
 *   typecheck-lint    `pnpm check:preopen:turbo`, the same lock, base pin and heap
 *                     as the full gate's typecheck and lint step
 *   tool-census       the server's tool census tests ({@link TOOL_CENSUS_TESTS}), when
 *                     the change reaches them ({@link reachesToolCensus}). Last,
 *                     because they load the server's built workspace dependencies,
 *                     which the typecheck step (turbo's `^build`) has just built
 *
 * It never runs the package test sweep; CI's test shards do. So a preopen proof
 * is recorded apart from the full one, and the arming check never reads it.
 */

/** One preopen step: a name for the log, and the arguments `pnpm` gets. */
export interface PreopenStep {
  /** What the step is, as the log names it. */
  name:
    | 'scripts-build'
    | 'nul-bytes'
    | 'dead-doc-paths'
    | 'vocab-gate'
    | 'typecheck:scripts'
    | 'test:scripts'
    | 'scripts-repo'
    | 'lint:changed'
    | 'lint:root'
    | 'typecheck-lint'
    | 'tool-census';
  /** Arguments to `pnpm`, run from the repository root. */
  args: readonly string[];
}

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** The extensions `.claude/hooks/lint-changed.sh` lints; the same list, so the two agree. */
const LINTABLE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/**
 * Paths that reach the scripts suite beyond the scope script's own list: the
 * agent and CI configuration a scripts-suite test may pin, and the root
 * `package.json` that names every script.
 */
const ALSO_RUNS_SCRIPTS = /^(\.agents\/|\.claude\/|\.github\/|package\.json$)/;

/**
 * Paths that change what `eslint .` from the root does to files nobody touched: the
 * root config, the shared config package, and the dependencies both resolve.
 */
const RELINTS_ROOT =
  /^(eslint\.config\.js$|packages\/eslint-config\/|package\.json$|pnpm-lock\.yaml$)/;

/**
 * The server tests that check every tool in the whole composed capability registry,
 * relative to `apps/server`. A new tool, or a new key in a tool's input, fails one
 * of them in CI's `test` shards whatever package the change is in, and a builder's
 * hand-picked test list rarely holds them (#6104, #6120).
 * @internal Exported for testing.
 */
export const TOOL_CENSUS_TESTS: readonly string[] = [
  'src/services/core/capabilities/__tests__/dorkos-tool-reads.test.ts',
  'src/services/core/turn-power/mark-record/__tests__/room-write-census.test.ts',
  'src/services/connectors/__tests__/agent-allowance-census.test.ts',
  'src/services/connectors/__tests__/same-source-writes-census.test.ts',
];

/**
 * Whether a changed path can move one of {@link TOOL_CENSUS_TESTS}: what those four
 * read, and nothing narrower, because a miss here is a red first CI run.
 *
 * - Any non-test `.ts` file under `apps/server/src/`. All four compose the whole
 *   registry (`composeCapabilityRegistryForDocs`), which imports tool definitions from
 *   some hundred files across nearly every server folder, under no one naming rule
 *   (`core/config/backups/backup-capabilities.ts`, `docs/doc-reads.ts`,
 *   `publishing/index.ts`). The allowance and same-source censuses also read the text
 *   of every non-test `.ts` file there, startup and routes included.
 * - The census test files themselves.
 * - `packages/shared/src/`, `packages/db/src/` and `packages/test-utils/src/`: the
 *   workspace packages the censuses import (the config schema, the connections table,
 *   the test database), and the shared schemas tool inputs are built from.
 *
 * @param file - A repository-relative path.
 * @returns `true` when the tool census tests should run.
 * @internal Exported for testing.
 */
export function reachesToolCensus(file: string): boolean {
  if (/^packages\/(shared|db|test-utils)\/src\//.test(file)) return true;
  if (!file.startsWith('apps/server/')) return false;
  const inServer = file.slice('apps/server/'.length);
  if (TOOL_CENSUS_TESTS.includes(inServer)) return true;
  return /^src\/.*\.ts$/.test(inServer) && !inServer.includes('/__tests__/');
}

/** Past this many changed files the list stops being cheaper than `eslint .` itself. */
const MAX_LINT_FILES = 200;

/**
 * Where the change starts: the merge base with `origin/main`, or with `main`
 * in a clone that has no `origin`.
 *
 * @param cwd - A directory inside the checkout.
 * @returns The merge-base commit.
 * @throws When neither `origin/main` nor `main` shares history with HEAD.
 */
function preopenBase(cwd: string): string {
  for (const ref of ['origin/main', 'main']) {
    try {
      return git(cwd, 'merge-base', ref, 'HEAD').trim();
    } catch {
      // No such ref, or no shared history: try the next one.
    }
  }
  throw new Error('pnpm check preopen found no merge base with origin/main or main');
}

/**
 * Every path the change touches, from the merge base to the working tree: committed,
 * staged, unstaged, deleted and untracked alike, repository-relative.
 *
 * @param cwd - The repository root.
 * @param base - The commit the change starts from.
 * @returns The paths, each once, sorted.
 */
function changedPaths(cwd: string, base: string): string[] {
  const split = (out: string) => out.split('\0').filter((entry) => entry !== '');
  const tracked = split(git(cwd, 'diff', '--no-renames', '--name-only', '-z', base, '--'));
  const untracked = split(git(cwd, 'ls-files', '--others', '--exclude-standard', '-z'));
  return [...new Set([...tracked, ...untracked])].sort();
}

/**
 * Whether the change can reach the scripts suite. The scope script decides, from its
 * one copy of the list, and the extra paths above widen it.
 *
 * @param root - The repository holding `scripts/scripts-test-scope.sh`.
 * @param changed - Repository-relative changed paths.
 * @returns `true` when `pnpm test:scripts` must run. A scope script that fails also
 *   answers `true`, so a broken check runs more, never less.
 */
function needsScriptsSuite(root: string, changed: readonly string[]): boolean {
  if (changed.some((file) => ALSO_RUNS_SCRIPTS.test(file))) return true;
  const result = spawnSync('bash', [path.join(root, 'scripts/scripts-test-scope.sh')], {
    input: changed.join('\n'),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const verdict = result.stdout?.trim();
  if (result.status === 0 && verdict === 'false') return false;
  if (result.status !== 0 || verdict !== 'true') {
    console.warn('pnpm check preopen could not read the scripts scope, so it runs test:scripts');
  }
  return true;
}

/**
 * The changed files ESLint should see, by the rules `.claude/hooks/lint-changed.sh`
 * uses: a JS or TS extension, a file that still exists, and a real path inside the
 * repository (a symlink out of it is not ours to lint).
 *
 * @param cwd - The repository root.
 * @param changed - Repository-relative changed paths.
 * @returns Absolute paths, in the order given.
 */
function lintableFiles(cwd: string, changed: readonly string[]): string[] {
  const top = realpathSync(cwd);
  return changed
    .filter((file) => LINTABLE.test(file))
    .map((file) => path.join(top, file))
    .filter((file) => {
      try {
        return statSync(file).isFile() && realpathSync(file).startsWith(top + path.sep);
      } catch {
        return false; // deleted, or a dangling link
      }
    });
}

/**
 * The steps a preopen run takes for the checkout's current change.
 *
 * @param cwd - The checkout to verify.
 * @param root - The repository the scope script is read from: this script's own, so
 *   the scope matches the checks it ships with.
 * @returns The steps in run order: the fast repo-wide gates first, then the scripts
 *   checks, lint, the typecheck and lint step, and the tool census tests last.
 */
export function planPreopen(cwd: string, root: string): PreopenStep[] {
  const top = git(cwd, 'rev-parse', '--show-toplevel').trim();
  const changed = changedPaths(top, preopenBase(top));
  const steps: PreopenStep[] = [];
  // `typecheck:scripts` runs either way (inside test:scripts or on its own), and it
  // needs the harness build, as the hosted `harness` job knows.
  const build = scriptsBuildArgs(top);
  if (build) steps.push({ name: 'scripts-build', args: build });
  // The required `typecheck` job's own invocations, cheapest first.
  steps.push(
    { name: 'nul-bytes', args: ['exec', 'bash', 'scripts/check-nul-bytes.sh'] },
    { name: 'dead-doc-paths', args: ['exec', 'bash', 'scripts/check-dead-doc-paths.sh'] },
    { name: 'vocab-gate', args: ['run', 'check:vocab-gate'] }
  );
  if (needsScriptsSuite(root, changed)) {
    steps.push({ name: 'test:scripts', args: ['run', 'test:scripts'] });
  } else {
    steps.push({ name: 'typecheck:scripts', args: ['run', 'typecheck:scripts'] });
    steps.push({
      name: 'scripts-repo',
      args: [
        'exec',
        'vitest',
        'run',
        '--config',
        'scripts/vitest.config.ts',
        '--project',
        'scripts-repo',
      ],
    });
  }
  const files = lintableFiles(top, changed);
  if (changed.some((file) => RELINTS_ROOT.test(file)) || files.length > MAX_LINT_FILES) {
    steps.push({ name: 'lint:root', args: ['run', 'lint:root'] });
  } else if (files.length > 0) {
    steps.push({ name: 'lint:changed', args: ['exec', 'eslint', '--no-warn-ignored', ...files] });
  }
  steps.push({ name: 'typecheck-lint', args: ['run', 'check:preopen:turbo'] });
  if (changed.some(reachesToolCensus)) {
    // From apps/server with its own vitest config, as CI's test shards run it.
    steps.push({
      name: 'tool-census',
      args: ['--filter', '@dorkos/server', 'exec', 'vitest', 'run', ...TOOL_CENSUS_TESTS],
    });
  }
  return steps;
}

/**
 * Run the steps in order, stopping at the first that fails.
 *
 * @param steps - The plan from {@link planPreopen}.
 * @param exec - Runs one step and returns its exit code.
 * @returns 0 when every step passed, otherwise the failing step's exit code.
 */
export async function runPreopen(
  steps: readonly PreopenStep[],
  exec: (step: PreopenStep) => number | Promise<number>
): Promise<number> {
  for (const step of steps) {
    const status = await exec(step);
    if (status !== 0) return status;
  }
  return 0;
}
