/**
 * `release-commit.ts --commit`: every pin it checks before reading GitHub (the
 * inputs, the repository, P as the checkout's detached HEAD, the target branch),
 * the commit it makes against a fake GitHub, and that a failure is never a
 * silent 0 and never prints the token.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReleaseCommitError } from '../errors.ts';
import { gitBlobSha, type GhCaller } from '../git-data.ts';
import { COMMIT_NEEDS, main, readDetachedHead, settleExit } from '../release-commit.ts';
import { fixtureRepo, FIXTURE_DATE, FIXTURE_PREVIOUS, type FixtureRepo } from './fixture-repo.ts';

const P = '1'.repeat(40);
const BASE_TREE = '2'.repeat(40);
const TREE = '3'.repeat(40);
const COMMIT = '4'.repeat(40);
const TOKEN = 'ghs_made_up_token_for_tests_only';
const ENV = { GH_TOKEN: TOKEN, GITHUB_REPOSITORY: 'dork-labs/dorkos' };

let repo: FixtureRepo;
let scratch: string;
let out: string[];
let errors: string[];
beforeEach(() => {
  repo = fixtureRepo();
  mkdirSync(path.join(repo.dir, '.git'));
  writeFileSync(path.join(repo.dir, '.git/HEAD'), `${P}\n`);
  scratch = mkdtempSync(path.join(tmpdir(), 'release-commit-commit-'));
  out = [];
  errors = [];
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
});
afterEach(() => {
  vi.restoreAllMocks();
  repo.cleanup();
  rmSync(scratch, { recursive: true, force: true });
});

/** A fake GitHub holding P's tree as the plan saw it; `refAnswer` breaks the last call. */
function fakeGh(refAnswer?: () => unknown): { gh: GhCaller; calls: string[] } {
  const plan = repo.plan();
  const tree = [...plan.changes, ...plan.inputs].flatMap((change) =>
    change.before === undefined
      ? []
      : [{ path: change.path, mode: '100644', type: 'blob', sha: gitBlobSha(change.before) }]
  );
  for (const name of plan.fragments)
    if (!tree.some((entry) => entry.path === `changelog/unreleased/${name}`))
      tree.push({
        path: `changelog/unreleased/${name}`,
        mode: '100644',
        type: 'blob',
        sha: '6'.repeat(40),
      });
  const calls: string[] = [];
  let blobs = 0;
  const gh: GhCaller = async (method, p, body) => {
    calls.push(`${method} ${p}`);
    if (p.endsWith(`/git/commits/${P}`)) return { sha: P, tree: { sha: BASE_TREE } };
    if (p.endsWith(`/git/trees/${BASE_TREE}?recursive=1`))
      return { sha: BASE_TREE, tree, truncated: false };
    if (p.endsWith('/git/blobs')) return { sha: (++blobs).toString(16).padStart(40, 'a') };
    if (p.endsWith('/git/trees')) return { sha: TREE };
    if (p.endsWith('/git/commits')) return { sha: COMMIT, tree: { sha: TREE } };
    if (p.endsWith('/git/refs')) {
      if (refAnswer) return refAnswer();
      return { ref: body?.ref, object: { sha: body?.sha } };
    }
    throw new Error(`unexpected ${method} ${p}`);
  };
  return { gh, calls };
}

function args(...extra: string[]): string[] {
  return [
    '--repo',
    repo.dir,
    '--previous',
    FIXTURE_PREVIOUS,
    '--date',
    FIXTURE_DATE,
    '--out',
    path.join(scratch, 'out'),
    '--target',
    'release-commit/v0.20.1',
    '--parent',
    P,
    '--commit',
    ...extra,
  ];
}

describe('release-commit --commit', () => {
  it('commits onto release-commit/v<version> with P as parent and prints only the commit', async () => {
    const { gh, calls } = fakeGh();
    const code = await main(args(), { env: ENV, caller: () => gh });
    expect(
      errors.filter((line) => !line.startsWith('Release v') && !line.startsWith('  '))
    ).toEqual([]);
    expect(code).toBe(0);
    expect(out).toEqual([COMMIT]);
    expect(calls.at(-1)).toBe('POST /repos/dork-labs/dorkos/git/refs');
    expect(calls.every((call) => call.includes('/repos/dork-labs/dorkos/git/'))).toBe(true);
    expect([...out, ...errors].join('\n')).not.toContain(TOKEN);
  });

  it.each([
    ['no --target', ['--target']],
    ['no --parent', ['--parent']],
    ['no --out', ['--out']],
  ])('refuses %s with exit 2 and no call to GitHub', async (_why, [drop]) => {
    const argv = args();
    argv.splice(argv.indexOf(drop!), 2);
    const caller = vi.fn();
    await expect(main(argv, { env: ENV, caller })).resolves.toBe(2);
    expect(errors).toEqual([COMMIT_NEEDS]);
    expect(caller).not.toHaveBeenCalled();
  });

  it('refuses a bare --commit, the plan job probe, with exit 2 and no "not wired"', async () => {
    await expect(main(['--commit'], { env: {} })).resolves.toBe(2);
    expect(errors.join('\n')).not.toMatch(/not wired/);
  });

  it('refuses without GH_TOKEN, or with any GITHUB_REPOSITORY but dork-labs/dorkos', async () => {
    const caller = vi.fn();
    await expect(main(args(), { env: { ...ENV, GH_TOKEN: '' }, caller })).resolves.toBe(2);
    for (const name of ['dork-labs/dorkos.', 'someone/dorkos', '../..'])
      await expect(
        main(args(), { env: { ...ENV, GITHUB_REPOSITORY: name }, caller })
      ).resolves.toBe(2);
    expect(caller).not.toHaveBeenCalled();
  });

  it('refuses a --parent that is not the checkout HEAD, or a target for another version', async () => {
    const caller = vi.fn();
    const wrongParent = args();
    wrongParent[wrongParent.indexOf('--parent') + 1] = '9'.repeat(40);
    await expect(main(wrongParent, { env: ENV, caller })).resolves.toBe(1);
    const wrongTarget = args();
    wrongTarget[wrongTarget.indexOf('--target') + 1] = 'release-commit/v9.9.9';
    await expect(main(wrongTarget, { env: ENV, caller })).resolves.toBe(1);
    expect(errors.join('\n')).toMatch(/--target must be release-commit\/v0\.20\.1/);
    expect(caller).not.toHaveBeenCalled();
  });

  it('takes a dispatched --version: the commit lands on release-commit/v<that version>', async () => {
    const { gh, calls } = fakeGh();
    const argv = args('--version', '0.21.0');
    argv[argv.indexOf('--target') + 1] = 'release-commit/v0.21.0';
    await expect(main(argv, { env: ENV, caller: () => gh })).resolves.toBe(0);
    expect(out).toEqual([COMMIT]);
    expect(calls.at(-1)).toBe('POST /repos/dork-labs/dorkos/git/refs');
    expect(errors.join('\n')).toMatch(/Release v0\.21\.0 .*--version named 0\.21\.0/);
  });

  it('refuses a --version whose target is the plan default, one not above --previous, and --json', async () => {
    const caller = vi.fn();
    await expect(main(args('--version', '0.21.0'), { env: ENV, caller })).resolves.toBe(1);
    expect(errors.join('\n')).toMatch(/--target must be release-commit\/v0\.21\.0/);
    const same = args('--version', FIXTURE_PREVIOUS);
    same[same.indexOf('--target') + 1] = `release-commit/v${FIXTURE_PREVIOUS}`;
    await expect(main(same, { env: ENV, caller })).resolves.toBe(1);
    expect(errors.join('\n')).toMatch(/is not greater than the last release/);
    await expect(main(args('--json'), { env: ENV, caller })).resolves.toBe(2);
    expect(errors.at(-1)).toMatch(/drop --json/);
    expect(caller).not.toHaveBeenCalled();
  });

  it('exits 1 when GitHub refuses to create the ref (a 422), never 0', async () => {
    const { gh } = fakeGh(() => {
      throw new ReleaseCommitError('GitHub answered 422 to POST /repos/dork-labs/dorkos/git/refs.');
    });
    await expect(main(args(), { env: ENV, caller: () => gh })).resolves.toBe(1);
    expect(out).toEqual([]);
  });

  it('sets a non-zero exit code when the run rejects', async () => {
    const before = process.exitCode;
    settleExit(() => Promise.reject(new Error('boom')));
    await new Promise((resolve) => setImmediate(resolve));
    expect(process.exitCode).toBe(2);
    process.exitCode = before;
  });
});

describe('readDetachedHead', () => {
  it('reads a detached HEAD in a real .git directory', () => {
    expect(readDetachedHead(repo.dir)).toBe(P);
  });

  it('refuses a symbolic ref, and a short SHA', () => {
    writeFileSync(path.join(repo.dir, '.git/HEAD'), 'ref: refs/heads/main\n');
    expect(() => readDetachedHead(repo.dir)).toThrow(/not on a detached HEAD/);
    writeFileSync(path.join(repo.dir, '.git/HEAD'), `${P.slice(0, 12)}\n`);
    expect(() => readDetachedHead(repo.dir)).toThrow(/not on a detached HEAD/);
  });

  it('refuses a .git file pointing elsewhere, and a linked .git directory', () => {
    rmSync(path.join(repo.dir, '.git'), { recursive: true });
    writeFileSync(path.join(repo.dir, '.git'), `gitdir: ${scratch}\n`);
    expect(() => readDetachedHead(repo.dir)).toThrow(/no \.git directory of its own/);
    rmSync(path.join(repo.dir, '.git'));
    const elsewhere = path.join(scratch, 'gitdir');
    mkdirSync(elsewhere);
    writeFileSync(path.join(elsewhere, 'HEAD'), `${P}\n`);
    symlinkSync(elsewhere, path.join(repo.dir, '.git'));
    expect(() => readDetachedHead(repo.dir)).toThrow(/no \.git directory of its own/);
  });
});
