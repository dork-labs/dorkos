/**
 * Commit whole files through GitHub's Git Data API onto a new
 * `release-backmerge/vX.Y.Z` branch, for a shell step (DOR-5574). It writes
 * nothing else: the release commit goes only through `release-commit.ts
 * --commit`, with its plan and tree checks.
 *
 *   GH_TOKEN=… GITHUB_REPOSITORY=dork-labs/dorkos \
 *   node scripts/release/git-data-commit.ts --base <40-hex> \
 *     --branch release-backmerge/v0.144.1 --message-file <file> \
 *     --changes-dir <dir> [--delete-list <file>]
 *
 * - `--changes-dir`: every regular file under it is written at the same
 *   relative path. A symlink anywhere in it is refused.
 * - `--delete-list`: one repo path per line, each deleted; blank lines skip.
 * - Prints only the new commit's SHA.
 *
 * Exit 0: committed. Exit 1: refused (a bad path, an answer GitHub got wrong,
 * a branch that already exists). Exit 2: bad arguments.
 *
 * @module scripts/release/git-data-commit
 */
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runIfMain } from '../../packages/cli/scripts/release-branch/entry.ts';
import { ReleaseCommitError } from './errors.ts';
import { ghFetchCaller } from './gh-fetch.ts';
import {
  BACKMERGE_BRANCH,
  commitFilesViaGitData,
  EXPECTED_REPO,
  type FileWrite,
  type GhCaller,
} from './git-data.ts';
import { settleExit } from './release-commit.ts';

/** The message a call missing one of its inputs is refused with. */
export const BACKMERGE_NEEDS =
  '--base, --branch, --message-file and --changes-dir are required, and GH_TOKEN and GITHUB_REPOSITORY set.';

const OPTIONS = {
  base: { type: 'string' },
  branch: { type: 'string' },
  'message-file': { type: 'string' },
  'changes-dir': { type: 'string' },
  'delete-list': { type: 'string' },
} as const;

/** What the tool reaches outside its arguments; injected in tests. */
export interface BackmergeDeps {
  /** The environment, for `GH_TOKEN` and `GITHUB_REPOSITORY`. */
  env: NodeJS.ProcessEnv;
  /** Builds the GitHub caller; {@link ghFetchCaller} otherwise. */
  caller?: (token: string, repo: string) => GhCaller;
}

/** Every regular file under `dir`, as writes at their relative paths. */
export function readChangesDir(dir: string): FileWrite[] {
  if (!lstatSync(dir).isDirectory())
    throw new ReleaseCommitError(`--changes-dir ${dir} is not a directory.`);
  const writes: FileWrite[] = [];
  const walk = (relative: string) => {
    for (const entry of readdirSync(path.join(dir, relative), { withFileTypes: true })) {
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink())
        throw new ReleaseCommitError(`${child} is a symlink; only real files are written.`);
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile())
        writes.push({ path: child, contents: readFileSync(path.join(dir, child), 'utf8') });
      else throw new ReleaseCommitError(`${child} is not a regular file.`);
    }
  };
  walk('');
  return writes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Run the CLI over `argv`; resolves to the exit code. */
export async function main(
  argv: readonly string[],
  deps: BackmergeDeps = { env: process.env }
): Promise<number> {
  let values: ReturnType<typeof parseArgs<{ options: typeof OPTIONS; strict: true }>>['values'];
  try {
    values = parseArgs({ args: [...argv], options: OPTIONS, strict: true }).values;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  const token = deps.env.GH_TOKEN;
  const repo = deps.env.GITHUB_REPOSITORY;
  const { base, branch } = values;
  const messageFile = values['message-file'];
  const changesDir = values['changes-dir'];
  if (!base || !branch || !messageFile || !changesDir || !token || !repo) {
    console.error(BACKMERGE_NEEDS);
    return 2;
  }
  if (repo !== EXPECTED_REPO) {
    console.error(`GITHUB_REPOSITORY must be ${EXPECTED_REPO}.`);
    return 2;
  }
  if (!BACKMERGE_BRANCH.test(branch)) {
    console.error(`--branch must be release-backmerge/vX.Y.Z, not ${branch}.`);
    return 2;
  }
  try {
    const deletes = values['delete-list']
      ? readFileSync(values['delete-list'], 'utf8')
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
      : [];
    const gh = (deps.caller ?? ((t, r) => ghFetchCaller({ token: t, repo: r })))(token, repo);
    const result = await commitFilesViaGitData(gh, {
      repo,
      parent: base,
      branch,
      message: readFileSync(messageFile, 'utf8'),
      writes: readChangesDir(changesDir),
      deletes,
    });
    console.log(result.commit);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return error instanceof ReleaseCommitError ? 1 : 2;
  }
}

runIfMain(import.meta.url, () => settleExit(() => main(process.argv.slice(2))));
