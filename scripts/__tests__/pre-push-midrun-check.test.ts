/**
 * The pre-push mid-run guard (`scripts/pre-push-midrun-check.mjs`).
 *
 * A push to a branch with an open PR cancels the `test` and `browser-test`
 * runs still going on its previous head (both workflows set
 * `cancel-in-progress` on `pull_request`). Over Nov 12 00Z to Nov 15 16Z that
 * threw away 74 job-hours. The guard refuses a push while one of those runs is
 * under ten minutes old, and gets out of the way in every other case: an old
 * run, a finished run, `CI_PUSH_ANYWAY=1`, or any failure to ask GitHub. An
 * override of a real refusal is logged outside git, under the common git dir.
 *
 * Every case runs the real script against a throwaway git repository with a
 * fake `gh` (scripts/fixtures/midrun-gh/gh) first on PATH. Nothing here talks to GitHub. PATH holds only a
 * directory with `git` linked into it (and the fake `gh` when a case wants
 * one), so "gh is not installed" is true even on a runner that ships it.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const SCRIPT = path.join(repoRoot, 'scripts', 'pre-push-midrun-check.mjs');

/** The real git binary, found on the PATH vitest was started with. */
function realGit(): string {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const candidate = path.join(dir, 'git');
    if (dir && existsSync(candidate)) return candidate;
  }
  throw new Error('no git on PATH');
}

let work: string;
let bin: string;
let repo: string;

/** Runs git in the fixture repository and fails the test if git does. */
function git(...args: string[]): string {
  const r = spawnSync(realGit(), args, { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Minutes ago, as the ISO timestamp `gh run list --json createdAt` gives. */
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** A commit SHA no fixture commit has, standing in for the last pushed head. */
const PUSHED = 'a'.repeat(40);

/** A `pull_request` run on the last pushed head, the only kind a push cancels. */
const pr = (run: Record<string, unknown>) => ({
  event: 'pull_request',
  headSha: PUSHED,
  ...run,
});

/** The committed fake `gh` (see its header for why it is not written here). */
const FAKE_GH = path.join(repoRoot, 'scripts', 'fixtures', 'midrun-gh', 'gh');

/**
 * Puts the fake `gh` on PATH, answering `run list` for each workflow file with
 * the JSON given for it (`[]` for a workflow not named). A `body` replaces that
 * with a shell snippet the fake sources. Only data is written: the executable
 * is a committed file, linked in.
 */
function fakeGh(runs: Record<string, unknown[]>, opts: { body?: string } = {}) {
  for (const [wf, list] of Object.entries(runs)) {
    writeFileSync(path.join(work, `runs-${wf}`), JSON.stringify(list) + '\n');
  }
  if (opts.body !== undefined) writeFileSync(path.join(work, 'body.sh'), opts.body + '\n');
  symlinkSync(FAKE_GH, path.join(bin, 'gh'));
}

/** Runs the guard in the fixture repo with a PATH of only the fake bin dir. */
function runCheck(env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [SCRIPT], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 20_000,
    env: { PATH: bin, HOME: work, FAKE_GH_DIR: work, ...env },
  });
}

beforeEach(() => {
  work = mkdtempSync(path.join(os.tmpdir(), 'midrun-'));
  bin = path.join(work, 'bin');
  repo = path.join(work, 'repo');
  spawnSync(realGit(), ['init', '-q', '-b', 'feature/x', repo]);
  // `mkdir -p` by hand: the symlink needs its directory.
  spawnSync('mkdir', ['-p', bin]);
  symlinkSync(realGit(), path.join(bin, 'git'));
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('commit', '-q', '--allow-empty', '-m', 'one');
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

describe('a run still going from the last push', () => {
  it('refuses the push when test.yml started under ten minutes ago', () => {
    fakeGh({ 'test.yml': [pr({ status: 'in_progress', createdAt: ago(3), databaseId: 101 })] });
    const r = runCheck();
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toMatch(/test/);
    expect(r.stdout + r.stderr).toMatch(/3 min/);
    expect(r.stdout + r.stderr).toMatch(/cancel/i);
    expect(r.stdout + r.stderr).toContain('CI_PUSH_ANYWAY=1');
    // It names when the refusal lifts, and never says to wait for the run.
    expect(r.stdout + r.stderr).toMatch(/Push again at \d\d:\d\d UTC \(in 7 min\)/);
    expect(r.stdout + r.stderr).toMatch(/Do not wait for the runs to finish/);
  });

  it('refuses for a queued browser-test run too, and asks about this branch', () => {
    fakeGh({ 'browser-test.yml': [pr({ status: 'queued', createdAt: ago(1), databaseId: 7 })] });
    const r = runCheck();
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toMatch(/browser-test/);
    const calls = readFileSync(path.join(work, 'gh-calls'), 'utf8');
    expect(calls).toMatch(/--branch feature\/x/);
  });

  it('reads all of a long answer before parsing it', () => {
    // On Linux the child's `exit` can arrive before the last of its stdout has
    // been read, which the first version parsed as "not JSON" and let the push
    // through. An answer far larger than a pipe buffer makes that window wide.
    const filler = Array.from({ length: 4000 }, (_, i) => ({
      status: 'completed',
      createdAt: ago(60),
      databaseId: i,
      pad: 'x'.repeat(100),
    }));
    fakeGh({
      'test.yml': [...filler, pr({ status: 'in_progress', createdAt: ago(2), databaseId: 9 })],
    });
    const r = runCheck();
    expect(r.stdout + r.stderr).not.toMatch(/not JSON/);
    expect(r.status).not.toBe(0);
  });

  it('lets the push through when the run is over ten minutes old', () => {
    fakeGh({ 'test.yml': [pr({ status: 'in_progress', createdAt: ago(12), databaseId: 1 })] });
    expect(runCheck().status).toBe(0);
  });

  it('lets the push through when the last run has finished', () => {
    fakeGh({ 'test.yml': [pr({ status: 'completed', createdAt: ago(2), databaseId: 1 })] });
    expect(runCheck().status).toBe(0);
  });

  it('lets the push through with CI_PUSH_ANYWAY=1, and logs the override outside git', () => {
    fakeGh({ 'test.yml': [pr({ status: 'in_progress', createdAt: ago(2), databaseId: 55 })] });
    const before = Date.now();
    const r = runCheck({ CI_PUSH_ANYWAY: '1', USER: 'pat' });
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).toMatch(/overrode a refusal/);

    // Under the common git dir: shared by every worktree, never in the work tree.
    const log = path.join(repo, '.git', 'ci-midrun', 'overrides.jsonl');
    const lines = readFileSync(log, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0] as string);
    expect(entry.gitUser).toBe('Test');
    expect(entry.gitEmail).toBe('test@example.com');
    expect(entry.user).toBe('pat');
    expect(entry.branch).toBe('feature/x');
    expect(entry.head).toBe(git('rev-parse', 'HEAD'));
    expect(entry.head).toMatch(/^[0-9a-f]{40}$/);
    expect(Date.parse(entry.time)).toBeGreaterThanOrEqual(before - 1000);
    expect(entry.runs).toEqual([{ workflow: 'test.yml', minutes: 2, id: 55 }]);
    expect(git('status', '--porcelain')).toBe('');

    // A second override appends rather than overwrites.
    runCheck({ CI_PUSH_ANYWAY: '1', USER: 'pat' });
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(2);
  });

  it('logs nothing when CI_PUSH_ANYWAY=1 overrides no refusal', () => {
    fakeGh({ 'test.yml': [pr({ status: 'completed', createdAt: ago(2), databaseId: 1 })] });
    expect(runCheck({ CI_PUSH_ANYWAY: '1' }).status).toBe(0);
    expect(existsSync(path.join(repo, '.git', 'ci-midrun'))).toBe(false);
  });

  it('a failed read still allows under CI_PUSH_ANYWAY=1, and logs nothing', () => {
    fakeGh({}, { body: 'exit 4' });
    expect(runCheck({ CI_PUSH_ANYWAY: '1' }).status).toBe(0);
    expect(existsSync(path.join(repo, '.git', 'ci-midrun'))).toBe(false);
  });
});

describe('a run this push cannot cancel never blocks it', () => {
  it('a run on an older commit than the last push is stale', () => {
    const first = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/feature/x', first);
    git('commit', '-q', '--allow-empty', '-m', 'two');
    fakeGh({ 'test.yml': [pr({ status: 'in_progress', createdAt: ago(2), databaseId: 3 })] });
    expect(runCheck().status).toBe(0);
  });

  it('a run on the last pushed commit still refuses', () => {
    const first = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/feature/x', first);
    git('commit', '-q', '--allow-empty', '-m', 'two');
    fakeGh({
      'test.yml': [pr({ status: 'in_progress', createdAt: ago(2), databaseId: 3, headSha: first })],
    });
    expect(runCheck().status).not.toBe(0);
  });

  it('with no tracking ref, only runs on the newest listed commit count', () => {
    fakeGh({
      'test.yml': [
        pr({ status: 'completed', createdAt: ago(1), databaseId: 2, headSha: 'b'.repeat(40) }),
        pr({ status: 'in_progress', createdAt: ago(4), databaseId: 1 }),
      ],
    });
    expect(runCheck().status).toBe(0);
  });

  it('a run from another event (merge_group, push) is never cancelled by a push', () => {
    fakeGh({
      'test.yml': [pr({ status: 'in_progress', createdAt: ago(2), databaseId: 1, event: 'push' })],
    });
    expect(runCheck().status).toBe(0);
  });
});

describe('anything that goes wrong lets the push through with one warning', () => {
  it('gh is not installed', () => {
    const r = runCheck();
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).toMatch(/pre-push midrun/);
  });

  it('gh fails (no auth, no network)', () => {
    fakeGh({}, { body: "echo 'gh: To get started, run gh auth login' >&2; exit 4" });
    const r = runCheck();
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).toMatch(/pre-push midrun/);
  });

  it('gh prints something that is not JSON', () => {
    fakeGh({}, { body: "echo 'not json'" });
    const r = runCheck();
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).toMatch(/pre-push midrun/);
  });

  it('gh hangs: the call is cut off and the push goes through', () => {
    fakeGh({}, { body: 'sleep 30' });
    const started = Date.now();
    const r = runCheck({ CI_MIDRUN_TIMEOUT_MS: '500' });
    expect(r.status).toBe(0);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(r.stdout + r.stderr).toMatch(/pre-push midrun/);
  });

  it('a detached HEAD has no branch to ask about', () => {
    fakeGh({ 'test.yml': [pr({ status: 'in_progress', createdAt: ago(2), databaseId: 1 })] });
    git('checkout', '-q', '--detach');
    expect(runCheck().status).toBe(0);
  });
});

describe('pushes that cannot cancel anything are not asked about', () => {
  it('main is skipped', () => {
    fakeGh({ 'test.yml': [pr({ status: 'in_progress', createdAt: ago(2), databaseId: 1 })] });
    git('checkout', '-q', '-b', 'main');
    expect(runCheck().status).toBe(0);
    expect(existsSync(path.join(work, 'gh-calls'))).toBe(false);
  });

  it('a branch already at its pushed tip (a delete-only push) is skipped', () => {
    fakeGh({ 'test.yml': [pr({ status: 'in_progress', createdAt: ago(2), databaseId: 1 })] });
    git('update-ref', 'refs/remotes/origin/feature/x', 'HEAD');
    expect(runCheck().status).toBe(0);
    expect(existsSync(path.join(work, 'gh-calls'))).toBe(false);
  });
});
