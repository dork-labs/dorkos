/** Native packaged lifetime witness. Desktop and CLI share one inert child and observer. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { checkPackagedOwner } from '../../../apps/desktop/scripts/windows-opencode-owner.mjs';
import { windowsOwnerFileNames } from '../../../scripts/windows-opencode-owner.mjs';

export const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
export const writeJson = (file, value) => writeFile(file, JSON.stringify(value), { flag: 'wx' });
const live = (child) => child.pid && child.exitCode === null && child.signalCode === null;

/** Admit only an explicit lifetime check of this exact same-repository draft. */
export function requireDraft(event, head, repo, kind = 'desktop') {
  assert.ok(kind === 'desktop' || kind === 'cli');
  assert.match(head, /^[a-f0-9]{40}$/);
  assert.ok(repo);
  assert.equal(event.action, 'labeled');
  assert.equal(event.label.name, 'run:windows-' + kind + '-exit');
  const pr = event.pull_request;
  assert.equal(pr.draft, true);
  assert.equal(pr.head.sha, head);
  assert.equal(pr.head.repo.full_name, repo);
  assert.equal(pr.base.repo.full_name, repo);
  assert.equal(pr.base.ref, 'main');
}

/** Any entry, including a dangling link or unreadable path, prevents launch. */
export async function absent(file) {
  await assert.rejects(
    lstat(file),
    { code: 'ENOENT' },
    'Expected an unused profile or absent update feed'
  );
}

export async function fileDigest(path) {
  assert.equal(await realpath(path), path);
  const digest = createHash('sha256');
  for await (const bytes of createReadStream(path)) digest.update(bytes);
  return digest.digest('hex');
}

async function reservePort() {
  const server = createServer();
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

async function makeFixture(home, cwd, sidecarPort, token) {
  // Read the same pin without importing or initializing the server in this process.
  const provision = await readFile(
    'apps/server/src/services/runtimes/opencode/providers/provision.ts',
    'utf8'
  );
  const version = /^export const OPENCODE_PACKAGE_VERSION = '(\d+\.\d+\.\d+)';$/m.exec(
    provision
  )?.[1];
  assert.ok(version, 'Cannot determine the managed package version');
  const data = join(home, '.dork');
  await mkdir(data);
  await writeJson(join(data, 'config.json'), {
    runtimes: {
      opencode: { enabled: true, port: sidecarPort },
      codex: { enabled: false },
      doe: { enabled: false },
    },
  });
  const modules = join(data, 'runtimes', 'opencode', 'node_modules');
  const pkg = join(modules, 'opencode-ai');
  const subject = join(pkg, 'bin', 'opencode.exe');
  await mkdir(dirname(subject), { recursive: true });
  await mkdir(join(modules, '.bin'));
  await writeFile(join(modules, '.bin', 'opencode.cmd'), '@exit /b 1\r\n', { flag: 'wx' });
  await writeJson(join(pkg, 'package.json'), {
    name: 'opencode-ai',
    version,
    bin: { opencode: 'bin/opencode.exe' },
  });
  if (process.arch === 'arm64') {
    const { buildArmFixture } = await import('./arm-fixture.mjs');
    await buildArmFixture(home, subject);
  } else {
    assert.equal(process.arch, 'x64');
    const compiler = join(
      process.env.SystemRoot,
      'Microsoft.NET',
      'Framework64',
      'v4.0.30319',
      'csc.exe'
    );
    execFileSync(
      compiler,
      [
        '/nologo',
        '/platform:x64',
        '/target:exe',
        '/out:' + subject,
        join(import.meta.dirname, 'fixture.cs'),
      ],
      { timeout: 30000 }
    );
  }
  const model = { id: token, name: 'Fixture', limit: { context: 1000, output: 100 } };
  await writeJson(join(cwd, 'menu.json'), {
    all: [{ id: 'fixture', name: 'Fixture', models: { [token]: model } }],
    connected: ['fixture'],
    default: { fixture: token },
  });
  return subject;
}

/** Pass only the Windows environment and supported local backend settings. */
export function applicationEnvironment(host, home, cwd, port, blockedPort, cliSubject) {
  const blocked = 'http://127.0.0.1:' + blockedPort;
  return {
    SystemRoot: host.SystemRoot,
    WINDIR: host.SystemRoot,
    PATH: join(host.SystemRoot, 'System32'),
    APPDATA: host.APPDATA,
    LOCALAPPDATA: host.LOCALAPPDATA,
    HOME: home,
    USERPROFILE: home,
    TEMP: cwd,
    TMP: cwd,
    DORKOS_BOUNDARY: cwd,
    DORKOS_DEFAULT_CWD: cwd,
    DORKOS_PORT: String(port),
    DORKOS_TELEMETRY_DISABLED: '1',
    DORKOS_UPDATE_CHECK_DISABLED: '1',
    DO_NOT_TRACK: '1',
    CLAUDE_CONFIG_DIR: join(cwd, 'claude'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DORKOS_CLOUD_URL: blocked,
    DORKOS_CLOUD_API_URL: blocked,
    ANTHROPIC_BASE_URL: blocked,
    ...(cliSubject && {
      APPDATA: join(home, 'AppData', 'Roaming'),
      LOCALAPPDATA: join(home, 'AppData', 'Local'),
      DORKOS_HOST: '127.0.0.1',
      DORK_HOME: join(home, '.dork'),
      // The CLI probes Claude with --version. Our inert subject declines unknown arguments.
      DORKOS_CLAUDE_CLI_PATH: cliSubject,
    }),
  };
}

async function waitReady(origin, app, signal) {
  while (live(app)) {
    signal.throwIfAborted();
    const health = await globalThis
      .fetch(origin + '/api/health', { signal, redirect: 'error' })
      .catch(() => null);
    if (health?.ok) return;
    await delay(200, undefined, { signal });
  }
  throw new Error('Application exited before health');
}

/** A successful empty response is possible when startup fails. Require the fresh marker. */
export function checkMenu(menu, token) {
  assert.deepEqual(
    menu.models.map((model) => model.value),
    ['fixture/' + token]
  );
}

/** Demand an exit code for every role held by the independent observer. */
export function checkTerminal(terminal, kind) {
  const roles = kind === 'desktop' ? ['desktop', 'server'] : ['cli'];
  assert.deepEqual(Object.keys(terminal).sort(), [...roles, 'member', 'owner', 'subject'].sort());
  assert.ok(Object.values(terminal).every(Number.isInteger));
}

async function observe(app, kind, image, helper, subject, pair, env, signal) {
  assert.equal(pair.length, 2);
  assert.ok(pair.every((pid) => Number.isSafeInteger(pid) && pid > 0));
  assert.equal(new Set([app.pid, ...pair]).size, 3);
  const powershell = join(process.env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe');
  const watcher = spawn(
    powershell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      join(import.meta.dirname, 'observe.ps1'),
      app.pid,
      ...pair,
      image,
      helper,
      subject,
      kind,
    ],
    { signal, env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true }
  );
  const closed = once(watcher, 'close');
  void closed.catch(() => {});
  const lines = createInterface({ input: watcher.stdout })[Symbol.asyncIterator]();
  try {
    assert.equal((await lines.next()).value, 'held', 'Observer did not acquire the exact chain');
    signal.throwIfAborted();
    assert.ok(live(app) && app.kill('SIGKILL'), 'Application parent was already gone');
    const terminal = JSON.parse((await lines.next()).value);
    checkTerminal(terminal, kind);
    assert.deepEqual(await closed, [0, null]);
    return terminal;
  } finally {
    if (live(watcher)) watcher.kill();
  }
}

/** Both packaged entry points must run on their native hosted runner. */
export async function requireRunner(kind, arch) {
  const env = process.env;
  assert.equal(process.platform, 'win32');
  assert.ok(arch === 'x64' || arch === 'arm64');
  assert.equal(process.arch, arch);
  assert.equal(env.RUNNER_ARCH, arch.toUpperCase());
  assert.equal(env.GITHUB_ACTIONS, 'true');
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.equal(env.GITHUB_EVENT_NAME, 'pull_request');
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.equal(head, env.EXPECTED_HEAD);
  requireDraft(await readJson(env.GITHUB_EVENT_PATH), head, env.GITHUB_REPOSITORY, kind);
  return head;
}

async function run() {
  const env = process.env;
  const head = await requireRunner('desktop', 'x64');
  const build = await readJson(join(env.RUNNER_TEMP, 'windows-desktop-owner.json'));
  assert.equal(build.head, head);
  const dir = await realpath('apps/desktop/release/win-unpacked');
  const desktop = join(dir, 'DorkOS.exe');
  const resources = join(dir, 'resources');
  const helper = join(
    resources,
    'app.asar.unpacked',
    'dist',
    'server',
    windowsOwnerFileNames('x64').image
  );
  const verify = async () => {
    // The --dir target omits the updater's only feed. Refuse any package that could fetch updates.
    await absent(join(resources, 'app-update.yml'));
    await checkPackagedOwner(dir, {
      entry: build.serverEntrySha256,
      image: build.artifactSha256,
      receipt: build.receiptSha256,
      bytes: build.artifactBytes,
    });
  };
  await verify();
  const archive = join(resources, 'app.asar');
  const desktopSha256 = await fileDigest(desktop);
  const archiveSha256 = await fileDigest(archive);
  // Electron's packaged data directory always follows the real Windows home.
  const home = await realpath(userInfo().homedir);
  assert.equal(await realpath(env.USERPROFILE), home);
  for (const path of ['.dork', '.claude', '.claude.json', '.codex', '.config/opencode'])
    await absent(join(home, path));
  for (const [key, subdir] of [
    ['APPDATA', 'Roaming'],
    ['LOCALAPPDATA', 'Local'],
  ]) {
    assert.equal(await realpath(env[key]), join(home, 'AppData', subdir));
    for (const name of ['DorkOS', '@dorkos/desktop', 'dorkos-desktop-updater'])
      await absent(join(env[key], name));
  }
  const proof = await observeLifetime({ kind: 'desktop', image: desktop, args: [], helper, home });
  await verify();
  assert.equal(await fileDigest(desktop), desktopSha256);
  assert.equal(await fileDigest(archive), archiveSha256);
  await writeJson(join(env.RUNNER_TEMP, 'windows-desktop-exit.json'), {
    ...build,
    desktopSha256,
    archiveSha256,
    ...proof,
  });
}

/** Observe the real package from model-menu startup through parent loss. */
export async function observeLifetime({ kind, image, args, helper, home }) {
  const addresses = await lookup('localhost', { all: true });
  assert.ok(
    addresses.length && addresses.every(({ address }) => ['127.0.0.1', '::1'].includes(address))
  );
  const cwd = await mkdtemp(join(home, 'fixture-'));
  const token = randomUUID();
  const port = await reservePort();
  const sidecarPort = await reservePort();
  assert.notEqual(port, sidecarPort);
  const subject = await makeFixture(home, cwd, sidecarPort, token);

  let contacts = 0;
  const sink = createServer((socket) => {
    contacts++;
    socket.destroy();
  });
  await once(sink.listen(0, '127.0.0.1'), 'listening');
  let app;
  try {
    const signal = globalThis.AbortSignal.timeout(120000);
    const blockedPort = sink.address().port;
    assert.ok(![port, sidecarPort].includes(blockedPort));
    const origin = (kind === 'cli' ? 'http://127.0.0.1:' : 'http://localhost:') + port;
    const environment = applicationEnvironment(
      process.env,
      home,
      cwd,
      port,
      blockedPort,
      kind === 'cli' ? subject : undefined
    );
    if (kind === 'cli') {
      await mkdir(environment.APPDATA, { recursive: true });
      await mkdir(environment.LOCALAPPDATA, { recursive: true });
    }
    app = spawn(image, args, { cwd, stdio: 'ignore', env: environment });
    const exit = once(app, 'exit', { signal });
    void exit.catch(() => {});
    await waitReady(origin, app, signal);
    const response = await globalThis.fetch(origin + '/api/models?runtime=opencode', {
      signal,
      redirect: 'error',
    });
    assert.equal(response.status, 200);
    checkMenu(await response.json(), token);
    const terminal = await observe(
      app,
      kind,
      image,
      helper,
      subject,
      await readJson(join(cwd, 'pair.json')),
      environment,
      signal
    );
    await exit;
    signal.throwIfAborted();
    await absent(join(cwd, 'unexpected-write'));
    assert.equal(contacts, 0, 'Unexpected request to local backend');
    return {
      terminal,
      syntheticMenu: true,
      exactImagesHeld: true,
      controlSurvived: true,
      backendContacts: contacts,
    };
  } finally {
    if (app && live(app)) app.kill();
    sink.close();
  }
}

if (import.meta.main) await run();
