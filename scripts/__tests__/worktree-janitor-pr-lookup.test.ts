/**
 * Pins how scripts/worktree-janitor.sh asks GitHub about pull requests.
 *
 * It asks only about the branches it will judge, by head name, in one GraphQL
 * call per batch. Anything short of a complete answer for a branch must reach
 * the gate as UNKNOWN, never NONE: a branch at main's tip with no branch on
 * origin is reaped under NONE (rule 2), so every fixture here uses one, and a
 * wrong NONE shows up as a REAP.
 *
 * Hermetic: a throwaway repo and bare origin in a temp dir, and a fake `gh` that
 * records its arguments and prints a canned reply. --json writes nothing.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const JANITOR = join(import.meta.dirname, '..', 'worktree-janitor.sh');
const BRANCH = 'feat-done';

let tmp: string;
let env: NodeJS.ProcessEnv;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { env, encoding: 'utf8' });
}

/** A repo with one commit on main, pushed, plus a local branch at main's tip. */
function newRepo(): { repo: string; sha: string } {
  const repo = join(tmp, 'repo');
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', `${repo}-origin.git`], { env });
  execFileSync('git', ['init', '--quiet', '-b', 'main', repo], { env });
  git(
    repo,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    'commit',
    '--quiet',
    '--allow-empty',
    '-m',
    'init'
  );
  git(repo, 'remote', 'add', 'origin', `${repo}-origin.git`);
  git(repo, 'push', '--quiet', 'origin', 'main');
  git(repo, 'remote', 'set-head', 'origin', 'main');
  git(repo, 'branch', BRANCH);
  return { repo, sha: git(repo, 'rev-parse', BRANCH).trim() };
}

/** Run the janitor with the fake gh answering `reply` (or failing), and return the verdict for BRANCH. */
function verdictFor(repo: string, reply: unknown, ghExit = 0): string {
  writeFileSync(join(tmp, 'reply.json'), typeof reply === 'string' ? reply : JSON.stringify(reply));
  const r = spawnSync('bash', [JANITOR, '--json'], {
    cwd: repo,
    env: { ...env, FAKE_GH_EXIT: String(ghExit) },
    encoding: 'utf8',
  });
  const plan = JSON.parse(r.stdout) as { entries: { branch: string; verdict: string }[] };
  return plan.entries.find((e) => e.branch === BRANCH)?.verdict ?? `missing: ${r.stderr}`;
}

function prs(nodes: { state: string; headRefOid: string }[], totalCount = nodes.length) {
  return { data: { repository: { b0: { totalCount, nodes } } } };
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'janitor-pr-lookup-')));
  const bin = join(tmp, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'gh'),
    [
      '#!/usr/bin/env bash',
      `printf '%s\\n' "$@" >> "${join(tmp, 'gh-args')}"`,
      `cat "${join(tmp, 'reply.json')}"`,
      'exit "${FAKE_GH_EXIT:-0}"',
      '',
    ].join('\n'),
    { mode: 0o755 }
  );
  env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    DORK_HOME: join(tmp, 'dork-home'),
    DORKOS_JANITOR_IDLE_HOURS: '0',
  };
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('worktree-janitor.sh pull request lookup', () => {
  it('asks by head name and reaps a branch whose PR merged at its tip', () => {
    const { repo, sha } = newRepo();

    expect(verdictFor(repo, prs([{ state: 'MERGED', headRefOid: sha }]))).toBe('REAP');

    const args = readFileSync(join(tmp, 'gh-args'), 'utf8').split('\n');
    expect(args.slice(0, 2)).toEqual(['api', 'graphql']);
    expect(args).toContain(`h0=${BRANCH}`);
    // The default branch is protected whatever its PRs say, so it is not asked about.
    expect(args).not.toContain('h1=main');
  });

  it('keeps an open PR over an older merged one on the same branch', () => {
    const { repo, sha } = newRepo();
    const reply = prs([
      { state: 'OPEN', headRefOid: sha },
      { state: 'MERGED', headRefOid: sha },
    ]);

    expect(verdictFor(repo, reply)).toBe('KEEP pr-open');
  });

  it('reports UNKNOWN when the branch has more PRs than one page holds', () => {
    const { repo, sha } = newRepo();

    expect(verdictFor(repo, prs([], 101))).toBe('KEEP pr-state-unknown');
    expect(verdictFor(repo, prs([{ state: 'MERGED', headRefOid: sha }], 2))).toBe(
      'KEEP pr-state-unknown'
    );
  });

  it('reports UNKNOWN when gh fails, errors, or leaves the branch out', () => {
    const { repo } = newRepo();

    expect(verdictFor(repo, prs([]), 1)).toBe('KEEP pr-state-unknown');
    expect(verdictFor(repo, '')).toBe('KEEP pr-state-unknown');
    expect(verdictFor(repo, { ...prs([]), errors: [{ message: 'rate limited' }] })).toBe(
      'KEEP pr-state-unknown'
    );
    expect(verdictFor(repo, { data: { repository: {} } })).toBe('KEEP pr-state-unknown');
    expect(verdictFor(repo, '[]')).toBe('KEEP pr-state-unknown');
  });

  it('takes a complete answer of zero PRs as NONE', () => {
    const { repo } = newRepo();

    // At main's tip and not on origin: rule 2 reaps it, and only from a real answer.
    expect(verdictFor(repo, prs([]))).toBe('REAP');
  });
});
