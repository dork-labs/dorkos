/**
 * Build the daily release commit for a release point P (DOR-5123, design §3).
 *
 * Runs from main's tools with P checked out as data: it reads P's files and
 * never imports, installs or runs anything from P. No clock, no network. Same
 * inputs, same bytes.
 *
 *   node scripts/release/release-commit.ts --repo <P checkout> --previous 0.141.0 \
 *     --date 2026-11-24 [--version X.Y.Z | --rollback X.Y.Z] [--commits <file>] [--out <dir>] [--json]
 *
 * - `--previous`: the last released version; P's VERSION must equal it.
 * - `--date`: the release date. Required, never taken from the clock.
 * - `--version`: overrides the bump; must be greater than `--previous`. With
 *   `--commit` it is the version a manual release's dispatch named, which
 *   daily-release.yml's plan job checked against npm and the tags.
 * - `--rollback`: the published version this release rolls back (design §6).
 *   `--repo` is then the commit the release before it was cut at, so its
 *   fragments are that release's; the version is the next patch after the
 *   rolled-back one, and the section opens with "Rolled back X.Y.Z."
 * - `--commits`: one line per commit in `v<previous>..P`, which the workflow
 *   writes: `<sha> <subject>`, then optionally a tab and the tab-separated
 *   paths the commit added. The PR body lists its `feat`/`fix` commits that
 *   neither added a fragment nor are named by one's `covers:`.
 * - `--out`: an empty directory outside the checkout. Gets `tree/<path>` for
 *   every added or modified file, `plan.json`, `notes.md` and `pr-body.md`.
 * - `--json`: print `plan.json` instead of the summary.
 * - `--dry-run` is the default. `--commit` also commits the plan through the
 *   Git Data API onto `--target` (exactly `release-commit/v<version>`) with
 *   `--parent` (P, which must be the checkout's detached HEAD) as its only
 *   parent, writes `--out` first (the workflow opens the release PR from its
 *   `pr-body.md`), and prints only the new commit's SHA. It needs `GH_TOKEN`
 *   and `GITHUB_REPOSITORY`, which must be exactly `dork-labs/dorkos`. Any of
 *   them missing exits 2 before anything is read or written.
 *
 * Exit 0: planned (and written, with `--out`). Exit 1: refused, for example a
 * malformed fragment or a commit `release-branch-contents` would reject.
 * Exit 2: bad arguments or an unreadable checkout. Exit 3: nothing to release
 * (no fragments at P), which is no release today rather than a failure.
 *
 * @module scripts/release/release-commit
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runIfMain } from '../../packages/cli/scripts/release-branch/entry.ts';
import { NothingToReleaseError, ReleaseCommitError } from './errors.ts';
import { ghFetchCaller } from './gh-fetch.ts';
import { commitViaGitData, EXPECTED_REPO, type GhCaller } from './git-data.ts';
import { buildReleasePlan, planJson, type ReleasePlan, type RepoReader } from './plan.ts';

/** The exit code for a release point with no fragments: no release today. */
export const NOTHING_TO_RELEASE_EXIT = 3;

/** The message a `--commit` missing one of its inputs is refused with. */
export const COMMIT_NEEDS =
  '--commit needs --repo, --previous, --date, --out, --target and --parent, and GH_TOKEN and GITHUB_REPOSITORY set.';

/**
 * P as the checkout says it: `.git` must be a real directory (not a file
 * pointing elsewhere, not a link) and `HEAD` a detached 40-character SHA, not a
 * symbolic ref. Read from the files, so no git hook or tool runs in P's checkout.
 */
export function readDetachedHead(repoDir: string): string {
  const gitDir = path.join(repoDir, '.git');
  if (!existsSync(gitDir) || !lstatSync(gitDir).isDirectory())
    throw new ReleaseCommitError('The release point checkout has no .git directory of its own.');
  const headFile = path.join(gitDir, 'HEAD');
  if (!existsSync(headFile) || !lstatSync(headFile).isFile())
    throw new ReleaseCommitError('The release point checkout has no plain HEAD file.');
  const head = readFileSync(headFile, 'utf8');
  if (!/^[0-9a-f]{40}\n?$/.test(head))
    throw new ReleaseCommitError('The release point checkout is not on a detached HEAD.');
  return head.trim();
}

/**
 * A {@link RepoReader} over a checkout on disk. It refuses a path outside the
 * checkout and any path with a symlink in it, the file itself or any folder
 * above it: the real path must be exactly the path asked for.
 */
export function diskReader(repoDir: string): RepoReader {
  const root = realpathSync(repoDir);
  const resolve = (relative: string) => {
    const full = path.resolve(root, relative);
    if (full !== root && !full.startsWith(root + path.sep))
      throw new ReleaseCommitError(`${relative} is outside the checkout.`);
    if (realpathOfNearest(full) !== full)
      throw new ReleaseCommitError(
        `${relative} goes through a symlink; the release reads only real files.`
      );
    return full;
  };
  return {
    read(relative) {
      const full = resolve(relative);
      if (!existsSync(full) || !lstatSync(full).isFile())
        throw new ReleaseCommitError(`The release point has no file ${relative}.`);
      return readFileSync(full, 'utf8');
    },
    list(relative) {
      const full = resolve(relative);
      if (!existsSync(full)) return [];
      return readdirSync(full, { withFileTypes: true })
        .map((entry) => (entry.isFile() ? entry.name : `${entry.name}/`))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    },
  };
}

/**
 * Write the plan's outputs into `outDir`, which must be empty (or absent) and
 * outside `repoDir`, so the release point is never written to.
 */
export function writeOutputs(plan: ReleasePlan, outDir: string, repoDir: string): string[] {
  const out = path.resolve(outDir);
  const repo = realpathSync(repoDir);
  const outReal = realpathOfNearest(out);
  if (outReal === repo || outReal.startsWith(repo + path.sep))
    throw new ReleaseCommitError('--out must be outside the release point checkout.');
  if (existsSync(out) && readdirSync(out).length)
    throw new ReleaseCommitError(`--out ${outDir} is not empty.`);
  const written: string[] = [];
  const put = (relative: string, text: string) => {
    const full = path.join(out, relative);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
    written.push(relative);
  };
  for (const change of plan.changes)
    if (change.after !== undefined) put(path.join('tree', change.path), change.after);
  put('plan.json', planJson(plan));
  put('notes.md', plan.notes);
  put('pr-body.md', plan.prBody);
  return written;
}

/**
 * The real path of `target`, resolving symlinks in the part of it that exists:
 * on macOS the temp folder is a link (`/var` to `/private/var`), so comparing a
 * not-yet-created path with a real one would miss that it sits inside it.
 */
function realpathOfNearest(target: string): string {
  let existing = target;
  while (!existsSync(existing) && path.dirname(existing) !== existing)
    existing = path.dirname(existing);
  return path.join(realpathSync(existing), path.relative(existing, target));
}

/** A few lines for a person reading the workflow log. */
export function summarize(plan: ReleasePlan): string {
  const { decision } = plan;
  return [
    `Release v${plan.version} (from ${plan.previous}, ${decision.bump}: ${decision.reason})`,
    `  breaking: ${decision.breaking ? 'yes' : 'no'}`,
    `  config migration key: ${decision.migrationKey ?? 'none pending'}${decision.raisedFrom ? ` (raised from ${decision.raisedFrom})` : ''}`,
    `  fragments: ${plan.fragments.length}`,
    `  files: ${plan.changes.map((change) => `${change.status} ${change.path}`).join('\n         ')}`,
    `  commits with no fragment: ${plan.unfragmented.length}`,
    '  release-branch-contents: pass',
  ].join('\n');
}

const OPTIONS = {
  repo: { type: 'string' },
  previous: { type: 'string' },
  date: { type: 'string' },
  version: { type: 'string' },
  rollback: { type: 'string' },
  commits: { type: 'string' },
  out: { type: 'string' },
  json: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  commit: { type: 'boolean' },
  target: { type: 'string' },
  parent: { type: 'string' },
} as const;

/** What `--commit` reaches outside the checkout; injected in tests. */
export interface CommitDeps {
  /** The environment, for `GH_TOKEN` and `GITHUB_REPOSITORY`. */
  env: NodeJS.ProcessEnv;
  /** Builds the GitHub caller; {@link ghFetchCaller} otherwise. */
  caller?: (token: string, repo: string) => GhCaller;
}

/**
 * Run the CLI over `argv`; returns the exit code, or a promise of it for
 * `--commit`, which talks to GitHub.
 */
export function main(
  argv: readonly string[],
  deps: CommitDeps = { env: process.env }
): number | Promise<number> {
  let parsed: ReturnType<typeof parseArgs<{ options: typeof OPTIONS; strict: true }>>;
  try {
    parsed = parseArgs({ args: [...argv], options: OPTIONS, strict: true });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  const { values } = parsed;
  if (values.commit) return commit(values, deps);
  if (!values.repo || !values.previous || !values.date) {
    console.error('--repo, --previous and --date are all required.');
    return 2;
  }
  try {
    const plan = buildReleasePlan({
      reader: diskReader(values.repo),
      previous: values.previous,
      date: values.date,
      ...(values.version === undefined ? {} : { version: values.version }),
      ...(values.rollback === undefined ? {} : { rollback: values.rollback }),
      ...(values.commits === undefined ? {} : { commits: readFileSync(values.commits, 'utf8') }),
    });
    if (values.out) writeOutputs(plan, values.out, values.repo);
    console.log(values.json ? planJson(plan).trimEnd() : summarize(plan));
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    if (error instanceof NothingToReleaseError) return NOTHING_TO_RELEASE_EXIT;
    return error instanceof ReleaseCommitError ? 1 : 2;
  }
}

/** `--commit`: plan, check every pin, write `--out`, then commit through GitHub. */
async function commit(values: Values, deps: CommitDeps): Promise<number> {
  const token = deps.env.GH_TOKEN;
  const repo = deps.env.GITHUB_REPOSITORY;
  const { repo: repoDir, previous, date, out, target, parent } = values;
  if (!repoDir || !previous || !date || !out || !target || !parent || !token || !repo) {
    console.error(COMMIT_NEEDS);
    return 2;
  }
  if (values.json) {
    console.error('--commit prints only the new commit; drop --json.');
    return 2;
  }
  if (repo !== EXPECTED_REPO) {
    console.error(`GITHUB_REPOSITORY must be ${EXPECTED_REPO}.`);
    return 2;
  }
  try {
    const head = readDetachedHead(repoDir);
    if (!/^[0-9a-f]{40}$/.test(parent) || parent !== head)
      throw new ReleaseCommitError(`--parent must be the checkout's HEAD, ${head}.`);
    const plan = buildReleasePlan({
      reader: diskReader(repoDir),
      previous,
      date,
      ...(values.version === undefined ? {} : { version: values.version }),
      ...(values.rollback === undefined ? {} : { rollback: values.rollback }),
      ...(values.commits === undefined ? {} : { commits: readFileSync(values.commits, 'utf8') }),
    });
    if (target !== `release-commit/v${plan.version}`)
      throw new ReleaseCommitError(`--target must be release-commit/v${plan.version}.`);
    writeOutputs(plan, out, repoDir);
    const gh = (deps.caller ?? ((t, r) => ghFetchCaller({ token: t, repo: r })))(token, repo);
    const result = await commitViaGitData(plan, gh, { repo, parent, branch: target });
    console.error(summarize(plan));
    console.log(result.commit);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    if (error instanceof NothingToReleaseError) return NOTHING_TO_RELEASE_EXIT;
    return error instanceof ReleaseCommitError ? 1 : 2;
  }
}

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; strict: true }>>['values'];

/**
 * Start `run` and set the exit code when it settles: a rejection is never a
 * silent 0.
 */
export function settleExit(run: () => number | Promise<number>): void {
  try {
    const code = run();
    if (typeof code === 'number') {
      process.exitCode = code;
      return;
    }
    code.then(
      (settled) => {
        process.exitCode = settled;
      },
      (error: unknown) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 2;
      }
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}

runIfMain(import.meta.url, () => settleExit(() => main(process.argv.slice(2))));
