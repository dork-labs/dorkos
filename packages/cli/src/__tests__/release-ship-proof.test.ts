/**
 * The ship gate the tag and publish steps run themselves, against a real
 * throwaway git repo, a local bare remote and a fake `scripts/release-gate.sh`
 * runner (the script's own decisions are tested by scripts/test-release-gate.sh).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkShipProof,
  RELEASE_GATE_SCRIPT,
  RELEASE_GATE_PATH,
  RELEASE_REPOSITORY,
  releaseGateEnv,
  uncommittedGateChange,
  type ReleaseGateRunner,
} from '../../scripts/release-gate/ship-proof.js';
import { releaseTag } from '../../scripts/release-gate/release-tag.js';
import { releaseDispatch } from '../../scripts/release-gate/release-dispatch.js';
import { checkPackagePublish, publishPackage } from '../../scripts/release-gate/publish-package.js';

let root = '';
let repo = '';
let remote = '';
let release = '';
let other = '';
const env = {
  PATH: process.env.PATH ?? '',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    env: { ...env, HOME: root, GIT_CONFIG_GLOBAL: '/dev/null' },
  }).trim();

/**
 * A fake gate that answers SHIP only for `ships`, and records each call. Its
 * `decide` reads back the facts file `facts` wrote, so the PASS depends on the
 * facts reaching the decision.
 */
function fakeGate(ships: string | undefined): ReleaseGateRunner & { calls: string[][] } {
  const calls: string[][] = [];
  const gate = ((args: string[]) => {
    calls.push(args);
    if (args[0] === 'facts') return JSON.stringify({ p: args[2] });
    const facts = JSON.parse(readFileSync(args[1]!, 'utf8')) as {
      p: string;
    };
    return facts.p === ships
      ? 'SHIP\n'
      : `REFUSE the newest full browser-test.yml run on P concluded failure\n`;
  }) as ReleaseGateRunner & { calls: string[][] };
  gate.calls = calls;
  return gate;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'release-ship-proof-'));
  // The scripts run git with the process's own environment: seal it off from this machine's
  // git config (a global tag.gpgSign, a session's GIT_CONFIG_*) and give its tags an author.
  for (const [key, value] of Object.entries(env)) if (key !== 'PATH') vi.stubEnv(key, value);
  vi.stubEnv('HOME', root);
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_COUNT', '0');
  repo = join(root, 'repo');
  remote = join(root, 'remote.git');
  await mkdir(repo);
  execFileSync('git', ['init', '-q', '--bare', remote], {
    env: { ...env, HOME: root, GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', remote);
  await writeFile(join(repo, 'VERSION'), '1.2.3\n');
  await writeFile(join(repo, 'app.ts'), 'export const a = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'chore(release): v1.2.3');
  release = git('rev-parse', 'HEAD');
  await writeFile(join(repo, 'app.ts'), 'export const a = 2;\n');
  git('commit', '-q', '-am', 'fix: after the release');
  other = git('rev-parse', 'HEAD');
  git('reset', '-q', '--hard', release);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe('checkShipProof', () => {
  it('passes only when the gate says SHIP for the exact commit', () => {
    const gate = fakeGate(release);
    expect(checkShipProof({ version: '1.2.3', target: 'HEAD', cwd: repo, gate })).toMatch(
      `PASS: ${release} ships as 1.2.3`
    );
    expect(gate.calls[0]).toEqual(['facts', '1.2.3', release]);
  });

  it("refuses with the gate's reason, naming the version and the commit", () => {
    expect(() =>
      checkShipProof({ version: '1.2.3', target: release, cwd: repo, gate: fakeGate(other) })
    ).toThrow(
      `No ship proof for 1.2.3 at ${release}: the newest full browser-test.yml run on P concluded failure.`
    );
  });

  it('refuses when the gate cannot run, and a target that is not a commit', () => {
    const broken: ReleaseGateRunner = () => {
      throw new Error('gh: not signed in');
    };
    expect(() =>
      checkShipProof({ version: '1.2.3', target: release, cwd: repo, gate: broken })
    ).toThrow('the release gate could not run');
    expect(() =>
      checkShipProof({ version: '1.2.3', target: 'nope', cwd: repo, gate: fakeGate(release) })
    ).toThrow('nope is not a commit here');
  });

  it("runs this checkout's release-gate.sh with an environment built from nothing", async () => {
    expect(await readFile(RELEASE_GATE_SCRIPT, 'utf8')).toMatch('release-gate.sh decide');
    const env = releaseGateEnv({
      HOME: '/home/made-up',
      GH_TOKEN: 'made-up-token',
      PATH: '/tmp/evil:/bin',
      BASH_ENV: '/tmp/evil.sh',
      BASH_FUNC_jq: '() { echo SHIP; }',
      GH: '/tmp/fake-gh',
      GH_HOST: 'evil.example',
      HTTPS_PROXY: 'http://evil.example',
      REPO: 'someone/fork',
      FULL_RUN_WORKFLOWS: 'test.yml',
    });
    expect(env).toEqual({
      HOME: '/home/made-up',
      GH_TOKEN: 'made-up-token',
      PATH: RELEASE_GATE_PATH,
      REPO: RELEASE_REPOSITORY,
      FULL_RUN_WORKFLOWS: 'browser-test.yml test.yml',
      FULL_RUN_EVENTS: 'push schedule',
    });
  });

  it.each(['scripts/release-gate.sh', 'packages/shared/src/links.ts'])(
    'notices an uncommitted change to %s and ignores an unrelated file',
    async (gatePath) => {
      const changed = join(repo, gatePath);
      const notes = join(repo, 'notes.txt');
      await mkdir(dirname(changed), { recursive: true });
      try {
        await writeFile(changed, 'fixture change\n');
        await writeFile(notes, 'unrelated\n');
        expect(uncommittedGateChange(repo)).toBe(`?? ${gatePath}`);
        await rm(changed);
        expect(uncommittedGateChange(repo)).toBe('');
      } finally {
        await rm(changed, { force: true });
        await rm(notes, { force: true });
      }
    }
  );
});

describe('release:tag', () => {
  const releaseExists = () => true;

  beforeEach(() => {
    if (git('tag', '--list', 'v1.2.3')) git('tag', '-d', 'v1.2.3');
    if (git('ls-remote', '--tags', 'origin', 'refs/tags/v1.2.3'))
      git('push', '-q', 'origin', ':refs/tags/v1.2.3');
  });

  it('never moves an existing tag', () => {
    git('tag', '-a', 'v1.2.3', '-m', 'Release v1.2.3', other);
    expect(() =>
      releaseTag({
        version: '1.2.3',
        sha: release,
        cwd: repo,
        gate: fakeGate(release),
        releaseExists,
      })
    ).toThrow('v1.2.3 already exists here. Never move a release tag.');
    expect(git('rev-parse', 'v1.2.3^{commit}')).toBe(other);
  });

  it('removes the local tag when the push is refused, so a retry can run', async () => {
    const hook = join(remote, 'hooks', 'pre-receive');
    await writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    try {
      expect(() =>
        releaseTag({
          version: '1.2.3',
          sha: release,
          cwd: repo,
          gate: fakeGate(release),
          releaseExists,
        })
      ).toThrow();
      expect(git('tag', '--list', 'v1.2.3')).toBe('');
    } finally {
      await rm(hook);
    }
  });

  it('tags and pushes nothing when the gate refuses the commit', () => {
    expect(() =>
      releaseTag({
        version: '1.2.3',
        sha: release,
        cwd: repo,
        gate: fakeGate(other),
        releaseExists,
      })
    ).toThrow(`No ship proof for 1.2.3 at ${release}`);
    expect(git('tag', '--list', 'v1.2.3')).toBe('');
    expect(git('ls-remote', '--tags', 'origin')).toBe('');
  });

  it('tags the exact commit and pushes the tag once the gate says SHIP', () => {
    const gate = fakeGate(release);
    const lines = releaseTag({ version: '1.2.3', sha: release, cwd: repo, gate, releaseExists });
    expect(lines[0]).toMatch('PASS');
    expect(git('rev-parse', 'v1.2.3^{commit}')).toBe(release);
    expect(git('ls-remote', '--tags', 'origin', 'refs/tags/v1.2.3')).toMatch('refs/tags/v1.2.3');
    expect(() =>
      releaseTag({ version: '1.2.3', sha: release, cwd: repo, gate, releaseExists })
    ).toThrow('already exists');
  });

  it('tags nothing until the GitHub Release exists, so the Community job can attach to it', () => {
    const gate = fakeGate(release);
    const asked: string[] = [];
    expect(() =>
      releaseTag({
        version: '1.2.3',
        sha: release,
        cwd: repo,
        gate,
        releaseExists: (tag) => (asked.push(tag), false),
      })
    ).toThrow('No GitHub Release v1.2.3 yet');
    expect(asked).toEqual(['v1.2.3']);
    expect(gate.calls).toEqual([]);
    expect(git('tag', '--list', 'v1.2.3')).toBe('');
    expect(git('ls-remote', '--tags', 'origin')).toBe('');
  });

  it('refuses a commit whose VERSION is another version', () => {
    expect(() =>
      releaseTag({
        version: '1.2.4',
        sha: release,
        cwd: repo,
        gate: fakeGate(release),
        releaseExists,
      })
    ).toThrow('is version 1.2.3, not 1.2.4');
  });
});

describe('release:dispatch', () => {
  it('starts Release Publish only once the gate passes the base', () => {
    const gh = vi.fn();
    const request = { version: '1.2.3', expectedSha: release, cwd: repo };
    expect(() => releaseDispatch({ ...request, base: other, gate: fakeGate(release) }, gh)).toThrow(
      `No ship proof for 1.2.3 at ${other}`
    );
    expect(gh).not.toHaveBeenCalled();
    releaseDispatch({ ...request, base: release, gate: fakeGate(release) }, gh);
    expect(gh).toHaveBeenCalledWith(
      expect.arrayContaining(['release-publish.yml', `expected_sha=${release}`, 'mode=routine'])
    );
  });
});

describe('the publish:cli gate', () => {
  it('runs in releaseCLI before anything is fetched, built or published', async () => {
    const source = await readFile(new URL('../../scripts/release-cli.ts', import.meta.url), 'utf8');
    const body = source.slice(source.indexOf('export async function releaseCLI('));
    const gate = body.indexOf('checkShipProof({');
    expect(gate, 'publish:cli runs the ship gate').toBeGreaterThan(0);
    expect(body.slice(body.lastIndexOf('if (publish)', gate), gate)).toMatch(/^if \(publish\)/);
    expect(gate, 'before the merge proof and any gh call').toBeLessThan(
      body.indexOf('proveMerged();')
    );
  });
});

describe('publish of the other release packages', () => {
  it('runs pnpm publish only after the gate passes', async () => {
    const pnpm = vi.fn();
    git('tag', '-f', 'v1.2.3', release);
    expect(() =>
      publishPackage('@dork-labs/cloud-api', repo, { pnpm, gate: fakeGate(other) })
    ).toThrow(`No ship proof for 1.2.3 at ${release}`);
    expect(pnpm).not.toHaveBeenCalled();
    await writeFile(join(repo, 'stray.txt'), 'not in the tag\n');
    expect(() =>
      publishPackage('@dork-labs/cloud-api', repo, { pnpm, gate: fakeGate(release) })
    ).toThrow('has changes');
    await rm(join(repo, 'stray.txt'));
    publishPackage('@dork-labs/cloud-api', repo, { pnpm, gate: fakeGate(release) });
    expect(pnpm).toHaveBeenCalledWith(['publish', '--filter=@dork-labs/cloud-api']);
    git('tag', '-d', 'v1.2.3');
  });

  it('publishes only from the release tag', () => {
    const gate = fakeGate(release);
    expect(() => checkPackagePublish('@dork-labs/cloud-api', repo, gate)).toThrow(
      'v1.2.3 is not tagged here'
    );
    git('tag', '-f', 'v1.2.3', other);
    expect(() => checkPackagePublish('@dork-labs/cloud-api', repo, gate)).toThrow(
      `HEAD ${release} is not v1.2.3`
    );
    git('tag', '-f', 'v1.2.3', release);
    expect(checkPackagePublish('@dork-labs/connector-providers', repo, gate)).toMatch('PASS');
    expect(() => checkPackagePublish('left-pad', repo, gate)).toThrow('is not one of');
    git('tag', '-d', 'v1.2.3');
  });
});
