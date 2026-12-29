/**
 * A package whose catalog entry names a release branch installs and updates
 * from that branch, while `main` already holds changes nobody released.
 *
 * This is how `dork-labs/marketplace` publishes: each entry is a `git-subdir`
 * source with `ref: released`, and work lands on `main` first. Reading the
 * wrong branch looks healthy, because `main` usually carries the same version
 * number as the release, so these tests compare file contents and commits, not
 * only versions.
 *
 * Nothing stands in for the fetch: the harness's git spies call the real
 * `gitTreeSource`, against a real repository on disk. The catalog schema
 * refuses a local address, so the entry has an https one, and git's own
 * `insteadOf` setting, inherited from the environment, sends it over ssh to a
 * command that serves that repository from this machine.
 *
 * @vitest-environment node
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { initBoundary } from '../../../lib/boundary.js';
import { UpdateFlow } from '../flows/update.js';
import { scanInstallationRecords } from '../installed-scanner.js';
import { gitTreeSource } from '../lib/git/git-tree.js';
import { applyAsShown } from './apply-as-shown.js';
import { buildInstallerForTests } from './installer-harness.js';

const REMOTE_URL = 'https://git.example.com/acme/marketplace.git';

/** The repository {@link REMOTE_URL} reaches; new for each test. */
let repo = '';

const PACKAGE = 'valid-skill-pack';
const MARKETPLACE = 'release-branch-fixtures';
const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'valid-skill-pack'
);

const AUTHOR_ENV = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
};

function git(...args: string[]): string {
  const env = { ...process.env, ...AUTHOR_ENV };
  return execFileSync('git', args, { cwd: repo, env, encoding: 'utf-8' }).trim();
}

/**
 * Make {@link REMOTE_URL} reach {@link repo} for every git the server starts.
 * Call it before any git: it first forgets every inherited git variable, since
 * a `GIT_DIR` left by a hook would send this test's commits to a real
 * repository. Git runs its ssh command as `<command> <host> <remote command>`, so running
 * that last argument here serves the repository without a network.
 */
function serveRepo(): void {
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('GIT_')) vi.stubEnv(name, undefined);
  }
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_COUNT', '1');
  vi.stubEnv('GIT_CONFIG_KEY_0', `url.ssh://local${repo}.insteadOf`);
  vi.stubEnv('GIT_CONFIG_VALUE_0', REMOTE_URL);
  vi.stubEnv('GIT_SSH_VARIANT', 'simple');
  vi.stubEnv('GIT_SSH_COMMAND', `sh -c 'eval "$2"' sh`);
}

/** Set the package's version and notes on `main`, commit, and return the commit. */
function commitToMain(version: string, notes: string): string {
  const pkg = path.join(repo, 'plugins', PACKAGE);
  for (const file of ['.dork/manifest.json', '.claude-plugin/plugin.json']) {
    const target = path.join(pkg, file);
    const json = JSON.parse(readFileSync(target, 'utf-8')) as Record<string, unknown>;
    writeFileSync(target, JSON.stringify({ ...json, version }));
  }
  writeFileSync(path.join(pkg, 'NOTES.md'), notes);
  git('add', '-A');
  git('commit', '-qm', notes);
  return git('rev-parse', 'HEAD');
}

/** Move the release branch to `commit`. `main` stays checked out, and stays the default. */
function release(commit: string): void {
  git('branch', '-f', 'released', commit);
}

describe('a package released from a branch, with unreleased changes on main', () => {
  let root: string;
  let dorkHome: string;

  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'dorkos-release-branch-'));
    repo = path.join(root, 'repo');
    dorkHome = path.join(root, 'home');
    mkdirSync(path.join(dorkHome, 'plugins'), { recursive: true });
    mkdirSync(path.join(repo, 'plugins'), { recursive: true });
    serveRepo();
    git('init', '-q', '-b', 'main');
    cpSync(FIXTURE, path.join(repo, 'plugins', PACKAGE), { recursive: true });

    // The catalog is its own folder, so what it lists never depends on a branch.
    const catalog = path.join(root, 'catalog');
    mkdirSync(path.join(catalog, '.claude-plugin'), { recursive: true });
    writeFileSync(
      path.join(catalog, '.claude-plugin', 'marketplace.json'),
      JSON.stringify({
        name: MARKETPLACE,
        owner: { name: 'DorkOS tests' },
        plugins: [
          {
            name: PACKAGE,
            description: 'A skill pack released from a branch',
            source: {
              source: 'git-subdir',
              url: REMOTE_URL,
              path: `plugins/${PACKAGE}`,
              ref: 'released',
            },
          },
        ],
      })
    );
    await initBoundary(root);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  /** A real installer and update flow that read the catalog and fetch with real git. */
  async function setup() {
    const { installer, fetcher, sourceManager, spies } = buildInstallerForTests(dorkHome);
    spies.gitLookup.mockImplementation(gitTreeSource.lookup);
    spies.gitFetch.mockImplementation(gitTreeSource.fetch);
    const source = await sourceManager.add({
      name: MARKETPLACE,
      source: pathToFileURL(path.join(root, 'catalog')).href,
    });
    await fetcher.fetchMarketplaceJson(source);
    const flow = new UpdateFlow({
      dorkHome,
      installer,
      sourceManager,
      fetcher,
      logger: noopLogger,
    });
    return { installer, flow };
  }

  /** What is on disk now: the package's notes, and where its record says it came from. */
  function installed() {
    const dir = path.join(dorkHome, 'plugins', PACKAGE);
    const record = JSON.parse(
      readFileSync(path.join(dir, '.dork', 'install-metadata.json'), 'utf-8')
    ) as Record<string, unknown>;
    return {
      notes: readFileSync(path.join(dir, 'NOTES.md'), 'utf-8'),
      version: record.version,
      commitSha: record.commitSha,
      sourceRef: record.sourceRef,
    };
  }

  const scan = () => scanInstallationRecords(dorkHome, { agents: [] });

  it('installs the released files, not the newer ones on main', async () => {
    const released = commitToMain('1.0.0', 'released 1.0.0');
    release(released);
    // The same version on purpose: only the files and the commit tell them apart.
    commitToMain('1.0.0', 'unreleased work');

    const { installer } = await setup();
    await installer.install({ name: PACKAGE, marketplace: MARKETPLACE });

    expect(installed()).toEqual({
      notes: 'released 1.0.0',
      version: '1.0.0',
      commitSha: released,
      sourceRef: 'released',
    });
  });

  it('updates to the next release, and ignores main before and after it', async () => {
    release(commitToMain('1.0.0', 'released 1.0.0'));
    const { installer, flow } = await setup();
    await installer.install({ name: PACKAGE, marketplace: MARKETPLACE });

    // Main moves ahead, even to a higher version: nothing to offer yet.
    commitToMain('1.1.0', 'unreleased work');
    const before = await flow.planInstallations({ installations: await scan() });
    expect(before.checks).toEqual([
      expect.objectContaining({ status: 'current', installedVersion: '1.0.0' }),
    ]);

    // The release goes out, and main moves ahead again.
    const next = commitToMain('1.1.0', 'released 1.1.0');
    release(next);
    commitToMain('1.2.0', 'more unreleased work');
    // The check above is remembered for a minute; Refresh in the app forgets it.
    flow.clearMemos();

    const { checks } = await applyAsShown(flow, await scan());
    expect(checks).toEqual([
      expect.objectContaining({
        status: 'update-available',
        installedVersion: '1.0.0',
        latestVersion: '1.1.0',
      }),
    ]);
    expect(installed()).toEqual({
      notes: 'released 1.1.0',
      version: '1.1.0',
      commitSha: next,
      sourceRef: 'released',
    });

    const after = await flow.planInstallations({ installations: await scan() });
    expect(after.checks).toEqual([
      expect.objectContaining({ status: 'current', installedVersion: '1.1.0' }),
    ]);
  });
});
