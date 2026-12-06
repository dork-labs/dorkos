import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { armFixtureEnvironment } from './arm-fixture.mjs';
import { absent, applicationEnvironment, checkMenu, checkTerminal, requireDraft } from './run.mjs';

test('build-only, stale, non-draft and fork requests cannot launch Desktop', () => {
  const sha = 'a'.repeat(40);
  const repo = { full_name: 'example/fixture' };
  const event = {
    action: 'labeled',
    label: { name: 'run:windows-desktop-exit' },
    pull_request: { draft: true, head: { sha, repo }, base: { ref: 'main', repo } },
  };
  const check = (input) => requireDraft(input, sha, repo.full_name);
  check(event);
  const cli = { ...event, label: { name: 'run:windows-cli-exit' } };
  requireDraft(cli, sha, repo.full_name, 'cli');
  assert.throws(() => check(cli));
  assert.throws(() => requireDraft(event, sha, repo.full_name, 'cli'));
  assert.throws(() => check({ ...event, label: { name: 'run:windows-desktop-owner' } }));
  for (const patch of [
    { draft: false },
    { head: { sha: 'b'.repeat(40), repo } },
    { head: { sha, repo: { full_name: 'other/fixture' } } },
  ])
    assert.throws(() => check({ ...event, pull_request: { ...event.pull_request, ...patch } }));
});

test('requires the actual terminal roles of each packaged entry point', () => {
  const owned = { owner: 0, subject: 1, member: 1 };
  const desktop = { ...owned, server: 1, desktop: 1 };
  const cli = { ...owned, cli: 1 };
  checkTerminal(desktop, 'desktop');
  checkTerminal(cli, 'cli');
  for (const terminal of [desktop, owned, { ...cli, member: null }, { ...cli, server: 1 }])
    assert.throws(() => checkTerminal(terminal, 'cli'));
  assert.throws(() => checkTerminal(cli, 'desktop'));
});

test('a feed or profile left in place stops startup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'desktop-fixture-'));
  try {
    const feed = join(dir, 'app-update.yml');
    await absent(feed);
    await writeFile(feed, '');
    await assert.rejects(absent(feed));
    await assert.rejects(absent(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the application gets only local backend endpoints and no inherited overrides', () => {
  const env = applicationEnvironment(
    {
      SystemRoot: 'system',
      APPDATA: 'roaming',
      LOCALAPPDATA: 'local',
      DORKOS_TEST_RUNTIME: 'true',
      DORKOS_CLOUD_URL: 'https://example.invalid',
      PRIVATE_FIXTURE: 'x',
    },
    'home',
    'folder',
    2000,
    2001
  );
  assert.equal(env.PRIVATE_FIXTURE, undefined);
  assert.equal(env.DORKOS_TEST_RUNTIME, undefined);
  for (const key of ['ANTHROPIC_BASE_URL', 'DORKOS_CLOUD_URL', 'DORKOS_CLOUD_API_URL'])
    assert.equal(env[key], 'http://127.0.0.1:2001');
  assert.equal(env.DORKOS_TELEMETRY_DISABLED, '1');
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
  assert.equal(env.DORKOS_CLAUDE_CLI_PATH, undefined);
  const cli = applicationEnvironment(env, 'fresh', 'folder', 2000, 2001, 'synthetic');
  assert.equal(cli.APPDATA, join('fresh', 'AppData', 'Roaming'));
  assert.equal(cli.DORK_HOME, join('fresh', '.dork'));
  assert.equal(cli.DORKOS_HOST, '127.0.0.1');
  assert.equal(cli.DORKOS_CLAUDE_CLI_PATH, 'synthetic');
});

test('only the current synthetic catalog proves a managed start', () => {
  const row = { value: 'fixture/current' };
  checkMenu({ models: [row] }, 'current');
  for (const models of [[], [{ value: 'fixture/earlier' }], [row, row]])
    assert.throws(() => checkMenu({ models }, 'current'));
});

test('the native ARM compiler gives NuGet only disposable settings and package paths', () => {
  const cwd = join('fixture', 'build');
  const env = armFixtureEnvironment('system', 'fixture', cwd);
  assert.equal(env.PROGRAMFILES, join(cwd, 'program-files'));
  assert.equal(env.PROGRAMDATA, join(cwd, 'program-data'));
  assert.equal(env.APPDATA, join(cwd, 'app-data'));
  assert.equal(env.LOCALAPPDATA, join(cwd, 'local-app-data'));
  assert.equal(env.NUGET_PACKAGES, join(cwd, 'packages'));
  assert.equal(env.USERPROFILE, 'fixture');
  assert.equal(env.DOTNET_CLI_TELEMETRY_OPTOUT, '1');
});
