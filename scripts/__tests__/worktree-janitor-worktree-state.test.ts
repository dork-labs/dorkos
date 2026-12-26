/**
 * Pins what scripts/worktree-janitor.sh reads from a worktree itself: whether it
 * is locked, and whether its `.build` folder is only build output.
 *
 * Every worktree here sits at a tip whose PR merged, so nothing but the state
 * under test can keep it. A wrong reading shows up as the opposite verdict.
 *
 * Hermetic: a throwaway repo and bare origin in a temp dir, and a fake `gh` that
 * answers every branch it is asked about with a PR merged at main's tip.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const JANITOR = join(import.meta.dirname, '..', 'worktree-janitor.sh');

let tmp: string;
let repo: string;
let env: NodeJS.ProcessEnv;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { env, encoding: 'utf8' });
}

function write(root: string, file: string): void {
  mkdirSync(join(root, file, '..'), { recursive: true });
  writeFileSync(join(root, file), 'x\n');
}

/** Commit `files` on main and push, so every worktree made next starts from them. */
function commitOnMain(files: string[]): void {
  for (const file of files) write(repo, file);
  // -f: a tracked file inside an ignored folder is one of the cases.
  git(repo, 'add', '-f', ...files);
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'files');
  git(repo, 'push', '--quiet', 'origin', 'main');
}

function addWorktree(name: string): string {
  const path = join(tmp, name);
  git(repo, 'worktree', 'add', '--quiet', '-b', name, path);
  return path;
}

function janitor(mode: '--json' | '--fix', sha = git(repo, 'rev-parse', 'main').trim()) {
  return spawnSync('bash', [JANITOR, mode], {
    cwd: repo,
    env: { ...env, FAKE_GH_SHA: sha },
    encoding: 'utf8',
  });
}

function verdicts(mergedSha?: string): Record<string, string> {
  const r = janitor('--json', mergedSha);
  const plan = JSON.parse(r.stdout) as { entries: { branch: string; verdict: string }[] };
  return Object.fromEntries(plan.entries.map((e) => [e.branch, e.verdict]));
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'janitor-state-')));
  const bin = join(tmp, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'gh'),
    [
      '#!/usr/bin/env bash',
      'out=""',
      'for a in "$@"; do',
      '  [[ "$a" =~ ^h([0-9]+)= ]] || continue',
      '  out+="${out:+,}\\"b${BASH_REMATCH[1]}\\":{\\"totalCount\\":1,\\"nodes\\":[{\\"state\\":\\"MERGED\\",\\"headRefOid\\":\\"$FAKE_GH_SHA\\"}]}"',
      'done',
      'printf \'{"data":{"repository":{%s}}}\\n\' "$out"',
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
  repo = join(tmp, 'repo');
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', `${repo}-origin.git`], { env });
  execFileSync('git', ['init', '--quiet', '-b', 'main', repo], { env });
  git(repo, 'remote', 'add', 'origin', `${repo}-origin.git`);
  writeFileSync(join(repo, '.gitignore'), '.build/\nnotes/\n');
  git(repo, 'add', '.gitignore');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'init');
  git(repo, 'push', '--quiet', 'origin', 'main');
  git(repo, 'remote', 'set-head', 'origin', 'main');
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('worktree-janitor.sh reading a worktree', () => {
  it('treats .build as rebuildable when git ignores it and tracks nothing in it', () => {
    // git folds an ignored folder up into its parent when it tracks nothing there.
    commitOnMain(['apps/mac/main.swift']);
    write(addWorktree('at-root'), '.build/CACHEDIR.TAG');
    write(addWorktree('nested'), 'apps/mac/.build/debug/app');
    write(addWorktree('build-and-notes'), '.build/CACHEDIR.TAG');
    write(join(tmp, 'build-and-notes'), 'notes/plan.md');
    // Looks like .build, is not .build.
    write(addWorktree('inside-notes'), 'notes/.build/plan.md');

    expect(verdicts()).toMatchObject({
      'at-root': 'REAP',
      nested: 'REAP',
      'build-and-notes': 'KEEP ignored-content',
      'inside-notes': 'KEEP ignored-content',
    });
  });

  it('keeps a .build folder that git tracks a file in, or does not ignore', () => {
    commitOnMain(['.build/keep.txt']);
    write(addWorktree('tracked-inside'), '.build/debug/app');

    git(repo, 'rm', '--quiet', '--cached', '.build/keep.txt');
    writeFileSync(join(repo, '.gitignore'), 'notes/\n*.db\n');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'stop ignoring');
    git(repo, 'push', '--quiet', 'origin', 'main');
    write(addWorktree('not-ignored'), '.build/debug/app');
    // Only the file is ignored here, but git still prints one `.build/` entry.
    write(addWorktree('only-a-file-ignored'), '.build/dev.db');

    const plan = verdicts();
    expect(plan['not-ignored']).toBe('KEEP uncommitted-changes');
    expect(plan['only-a-file-ignored']).toBe('KEEP ignored-content');
    // Its tip merged earlier than the sha the fake gh gives, so ask at that sha.
    expect(verdicts(git(repo, 'rev-parse', 'tracked-inside').trim())['tracked-inside']).toBe(
      'KEEP ignored-content'
    );
  });

  it('keeps a worktree that holds another worktree', () => {
    const host = addWorktree('host');
    const guest = join(host, '.build', 'guest');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'guest', guest);
    write(guest, 'unsaved.txt');

    expect(verdicts()).toMatchObject({
      host: 'KEEP ignored-content',
      guest: 'KEEP uncommitted-changes',
    });
    janitor('--fix');
    expect(existsSync(join(guest, 'unsaved.txt'))).toBe(true);
  });

  it('refuses when it cannot count the ignored files', () => {
    write(addWorktree('uncounted'), 'notes/plan.md');
    // The one filter that counts them fails; every other grep still works.
    const real = execFileSync('which', ['grep'], { encoding: 'utf8' }).trim();
    writeFileSync(
      join(tmp, 'bin', 'grep'),
      `#!/usr/bin/env bash\n[[ "$1" == -vE* ]] && exit 2\nexec ${real} "$@"\n`,
      { mode: 0o755 }
    );

    expect(verdicts()['uncounted']).toBe('KEEP unreadable-payload');
  });

  it('leaves the branch of a locked worktree alone when its folder is gone', () => {
    const gone = addWorktree('locked-and-gone');
    git(repo, 'worktree', 'lock', gone);
    rmSync(gone, { recursive: true });

    const fix = janitor('--fix');
    expect(fix.status).toBe(0);
    expect(fix.stdout + fix.stderr).toContain(`locked worktree ${gone} could not be read`);
    expect(git(repo, 'branch', '--list', 'locked-and-gone')).toContain('locked-and-gone');
  });

  it('reports a locked worktree as kept, and a --fix run still succeeds', () => {
    const free = addWorktree('free');
    const locked = addWorktree('locked-with-reason');
    const bare = addWorktree('locked-no-reason');
    git(repo, 'worktree', 'lock', '--reason', 'parked on purpose', locked);
    git(repo, 'worktree', 'lock', bare);

    expect(verdicts()).toMatchObject({
      free: 'REAP',
      'locked-with-reason': 'KEEP locked-worktree',
      'locked-no-reason': 'KEEP locked-worktree',
    });

    const fix = janitor('--fix');
    expect(fix.status).toBe(0);
    expect(fix.stdout).toMatch(/KEEP\s+locked-with-reason\s+locked-worktree/);
    expect(existsSync(free)).toBe(false);
    expect(existsSync(locked)).toBe(true);
    expect(existsSync(bare)).toBe(true);
    expect(git(repo, 'branch', '--list', 'locked-*').trim().split('\n')).toHaveLength(2);
  });
});
