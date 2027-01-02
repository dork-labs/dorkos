import { execFileSync, spawn } from 'child_process';
import { createHash } from 'crypto';
import { createReadStream, existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { assertRendererPainted, probeHealth, type LaunchedApp } from '../smoke-packaged';
import { assertDataKept, plantData } from './kept-data';
import {
  allowUpdateChecks,
  fetchOlderRelease,
  pointAtFeed,
  readUpdaterLog,
  run,
  serveFeed,
  turnTelemetryOff,
  waitFor,
  waitUntilStaged,
} from './shared';

/**
 * Proves the packaged Windows app starts, and that a released DorkOS can update
 * itself to it with people's data kept.
 *
 * 1. This build, installed, starts with no DorkOS data but a settings file that
 *    turns telemetry off.
 * 2. The newest older release is installed over it and writes its own data.
 * 3. That release finds this build on a local feed and downloads it. The feed
 *    serves the installer and `latest.yml` electron-builder just wrote.
 * 4. A person's quit (`polite-quit.ps1`) installs it. The installed app must
 *    then be this build, byte for byte.
 * 5. It starts on the old release's data, with nothing lost (`kept-data.ts`).
 *
 * Nothing in either app is changed but the old one's update address. NOT proven:
 * finding the release on GitHub, partial downloads, the in-app "Restart" button,
 * and a signature, since Windows builds are not signed yet.
 *
 * CI only, after the packaging steps in `desktop-windows-package-dry-run.yml`:
 * it installs over whatever DorkOS the computer has. It refuses to start
 * anywhere else. The Mac half is `smoke-update.ts`.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_PKG = path.resolve(HERE, '..', '..');

/** Where electron-builder puts the installer, `latest.yml` and `win-unpacked`. */
const RELEASE_DIR = path.join(DESKTOP_PKG, 'release');

/** The app's port here. Set, not found: Windows has no quick way to ask which port a process holds. */
const PORT = 4877;

/** How long an installer may take. */
const INSTALL_BUDGET_MS = 4 * 60_000;

/** How long the app has to answer `/api/health`. */
const READY_BUDGET_MS = 3 * 60_000;

/** How long the app has to exit once its Quit button is pressed. */
const QUIT_BUDGET_MS = 45_000;

/** The files that say which build is installed: Electron itself, and the app's code. */
const IDENTITY_FILES = ['DorkOS.exe', path.join('resources', 'app.asar')];

/** The folders this proof works in. */
interface Places {
  /** The runner's home folder. Electron ignores a relocated one on Windows. */
  home: string;
  /** The window's own folder: caches, tabs and which notices were shown. */
  appData: string;
  /** Where the installer puts DorkOS. */
  installed: string;
}

/** Hash a file, or answer `null` when it is missing or still being written. */
async function hashFile(file: string): Promise<string | null> {
  try {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    return hash.digest('hex');
  } catch {
    return null;
  }
}

/** Whether the installed app is the build just packaged, byte for byte. */
async function isThisBuild(installed: string): Promise<boolean> {
  for (const name of IDENTITY_FILES) {
    const built = await hashFile(path.join(RELEASE_DIR, 'win-unpacked', name));
    if (!built) throw new Error(`The packaged build has no ${name}.`);
    if ((await hashFile(path.join(installed, name))) !== built) return false;
  }
  return true;
}

/** Whether a program with this file name is running. */
function isRunning(imageName: string): boolean {
  const list = run('tasklist', ['/FI', `IMAGENAME eq ${imageName}`, '/FO', 'CSV', '/NH']);
  return list.toLowerCase().includes(imageName.toLowerCase());
}

/** Start the installed app and wait until its server answers and its window has painted. */
async function startApp({ home, appData, installed }: Places, version: string) {
  if (isRunning('DorkOS.exe')) throw new Error('DorkOS is already running.');
  // The "still running" box shows once per computer, and quitting goes through it.
  rmSync(path.join(appData, 'shell-notices.json'), { force: true });
  const launchedAt = Date.now();
  const child = spawn(path.join(installed, 'DorkOS.exe'), [], {
    env: { ...process.env, DORKOS_PORT: String(PORT), ELECTRON_ENABLE_LOGGING: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const app: LaunchedApp = {
    pid: child.pid!,
    exitCode: null,
    exitSignal: null,
    exited: false,
    output: [],
    terminate: () => {
      if (!app.exited) execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F']);
    },
  };
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk: Buffer) => app.output.push(...chunk.toString().split(/\r?\n/)));
  }
  child.on('exit', (code, signal) =>
    Object.assign(app, { exited: true, exitCode: code, exitSignal: signal })
  );

  try {
    const health = await waitFor(
      'its server answered',
      READY_BUDGET_MS,
      () => probeHealth({ host: 'localhost', port: PORT }),
      app
    );
    if (health.version !== version) {
      throw new Error(`Expected DorkOS ${version} to start, but ${health.version} answered.`);
    }
    await assertRendererPainted(appData, app, launchedAt);
  } catch (err) {
    printApp(home, app);
    app.terminate('SIGKILL');
    throw err;
  }
  return app;
}

/** Quit the way a person does, and wait until the app and its server are gone. */
async function quitPolitely(app: LaunchedApp): Promise<void> {
  // Windows PowerShell can't load its own modules with PowerShell 7's path inherited.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath')
  );
  execFileSync(
    'powershell.exe',
    [
      ...['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'],
      ...['-File', path.join(HERE, 'polite-quit.ps1'), '-AppPid', String(app.pid)],
    ],
    { env, stdio: 'inherit', timeout: 120_000 }
  );
  await waitFor('the app quit', QUIT_BUDGET_MS, () => (app.exited ? true : null));
  if (app.exitCode !== 0) throw new Error(`The app quit with code ${app.exitCode}, not 0.`);
  await waitFor('its server stopped', QUIT_BUDGET_MS, async () =>
    (await probeHealth({ host: 'localhost', port: PORT })) === null ? true : null
  );
}

/** Print what the app and its updater said, for a failed run. */
function printApp(home: string, app: LaunchedApp): void {
  console.error(`\n--- updater.log ---\n${readUpdaterLog(home)}`);
  console.error(`--- app output ---\n${app.output.slice(-100).join('\n')}\n---\n`);
}

/** Run the proof. */
async function main(): Promise<void> {
  if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.platform !== 'win32') {
    throw new Error('This proof replaces the installed DorkOS. It runs on a CI Windows PC only.');
  }
  const { APPDATA, LOCALAPPDATA } = process.env;
  if (!APPDATA || !LOCALAPPDATA) throw new Error('Windows names no app data folders.');
  const places: Places = {
    home: os.homedir(),
    appData: path.join(APPDATA, '@dorkos', 'desktop'),
    installed: path.join(LOCALAPPDATA, 'Programs', 'DorkOS'),
  };
  const { home, installed } = places;
  const { version: newVersion } = JSON.parse(
    readFileSync(path.join(DESKTOP_PKG, 'package.json'), 'utf-8')
  ) as { version: string };
  const newInstaller = `DorkOS-${newVersion}-x64.exe`;
  for (const name of [newInstaller, 'latest.yml']) {
    if (!existsSync(path.join(RELEASE_DIR, name))) throw new Error(`No ${name} was packaged.`);
  }

  const scratch = mkdtempSync(path.join(os.tmpdir(), 'dorkos-update-proof-'));
  const old = fetchOlderRelease(newVersion, '-x64.exe', scratch);
  // Only the download needs it; the apps launched below must not get it.
  delete process.env.GH_TOKEN;

  if (!(await isThisBuild(installed))) {
    throw new Error(`${installed} is not this build. The installer check must run first.`);
  }
  turnTelemetryOff(home);
  allowUpdateChecks(false);
  const first = await startApp(places, newVersion);
  try {
    await quitPolitely(first);
  } catch (err) {
    printApp(home, first);
    first.terminate('SIGKILL');
    throw err;
  }
  await waitFor('the first run let go of its data folder', QUIT_BUDGET_MS, () => {
    try {
      rmSync(places.appData, { recursive: true, force: true });
      renameSync(path.join(home, '.dork'), path.join(scratch, 'first-run-data'));
      return true;
    } catch {
      return null;
    }
  });
  console.log(`[1/5] ${newVersion} started with no earlier data and quit.`);

  execFileSync(old.file, ['/S'], { timeout: INSTALL_BUDGET_MS });
  const { server, url } = await serveFeed(RELEASE_DIR);
  pointAtFeed(path.join(installed, 'resources'), url);
  turnTelemetryOff(home);
  let app = await startApp(places, old.version);
  try {
    await quitPolitely(app);
    const before = plantData(home);
    console.log(`[2/5] ${old.version} installed, started and quit; made-up data added.`);

    allowUpdateChecks(true);
    app = await startApp(places, old.version);
    await waitUntilStaged(home, `Downloaded ${newVersion}; it installs`, app);
    console.log(`[3/5] ${old.version} downloaded ${newVersion}.`);

    await quitPolitely(app);
    await waitFor(`${newVersion} was installed`, INSTALL_BUDGET_MS, async () =>
      !isRunning(newInstaller) && (await isThisBuild(installed)) ? true : null
    );
    console.log('[4/5] Quitting installed it: the installed app is this build, byte for byte.');

    allowUpdateChecks(false);
    app = await startApp(places, newVersion);
    await quitPolitely(app);
    console.log(`[5/5] ${newVersion} started and quit. ${assertDataKept(home, before)}`);
    console.log('Windows update proof PASSED.');
  } catch (err) {
    printApp(home, app);
    app.terminate('SIGKILL');
    throw err;
  } finally {
    server.close();
  }
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err: unknown) => {
    console.error('\n[update-proof/windows] FAILED:\n');
    console.error(err instanceof Error ? (err.stack ?? err.message) : err);
    process.exit(1);
  });
}
