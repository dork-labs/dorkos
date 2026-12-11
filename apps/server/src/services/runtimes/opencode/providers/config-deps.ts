/**
 * Installs OpenCode's plugin package into the config folders the sidecar reads
 * before the sidecar boots, so its first session does not stall on that install.
 *
 * On every instance bootstrap OpenCode (1.19.3) runs an npm install of
 * `@opencode-ai/plugin` in each config folder whose `package-lock.json` does not
 * name it, and because DorkOS always configures a plugin
 * (`session-environment.ts`), bootstrap waits for it. In a fresh folder that is
 * a full network install, measured at 70–320 s, and it happened inside the first
 * turn with nothing shown. DorkOS runs the same install first, so OpenCode finds
 * the folder ready.
 *
 * It is the same install OpenCode would run, with the same result in the
 * person's folder: a real package, never a link into DorkOS's own data. Only
 * DorkOS's provisioned OpenCode is prepared; a person's own install keeps its
 * own behaviour. A failed install deletes nothing and is not retried in this
 * process; OpenCode then installs it itself, as before.
 *
 * The person's home comes from the sidecar's own environment, the value
 * OpenCode itself resolves from, never `os.homedir()` (Hard Rule 3).
 *
 * @module services/runtimes/opencode/providers/config-deps
 */
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { logger } from '../../../../lib/logger.js';
import { resolveNpmCommand } from '../../shared/program/provision-npm.js';
import { childEnvironment } from '../../shared/runtime-environment-config.js';
import { OPENCODE_PACKAGE_VERSION, resolveOpenCodeProvisionDir } from './provision.js';

/** The package OpenCode installs into every config folder before it loads a plugin. */
export const OPENCODE_PLUGIN_PACKAGE = '@opencode-ai/plugin';

/** How long one folder's install may take; a cold network install measured up to 320 s. */
export const CONFIG_DEPS_INSTALL_TIMEOUT_MS = 10 * 60_000;

/** The environment a sidecar is spawned with; only its home and config names are read. */
type SidecarEnv = Readonly<Record<string, string | undefined>>;

/** One config folder OpenCode reads, and whether OpenCode would create it. */
interface ConfigDir {
  dir: string;
  /** OpenCode creates its global config folder at startup; the others must already exist. */
  create: boolean;
}

/** Folders whose install failed in this process, so a boot loop does not retry the network. */
const failed = new Set<string>();

/** Treats an empty variable as unset, as OpenCode's `||` resolution does. */
function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value;
}

/**
 * The config folders an OpenCode sidecar spawned with `env` reads, resolved the
 * way OpenCode resolves them: `$XDG_CONFIG_HOME/opencode` (else
 * `<home>/.config/opencode`), `<home>/.opencode`, and `$OPENCODE_CONFIG_DIR`.
 * Project `.opencode` folders are left out because DorkOS sets
 * `OPENCODE_DISABLE_PROJECT_CONFIG`.
 *
 * @param env - The environment the sidecar is spawned with.
 * @param platform - The host platform; Windows reads the home from `USERPROFILE`.
 * @returns Each folder once, in OpenCode's order. Home-derived folders are left
 *   out when the environment names no home.
 */
export function resolveOpenCodeConfigDirs(
  env: SidecarEnv,
  platform: NodeJS.Platform = process.platform
): ConfigDir[] {
  const home = nonEmpty(platform === 'win32' ? env.USERPROFILE : env.HOME);
  const xdgConfig = nonEmpty(env.XDG_CONFIG_HOME) ?? (home && path.join(home, '.config'));
  const dirs: ConfigDir[] = [];
  if (xdgConfig) dirs.push({ dir: path.join(xdgConfig, 'opencode'), create: true });
  if (home) dirs.push({ dir: path.join(home, '.opencode'), create: false });
  const custom = nonEmpty(env.OPENCODE_CONFIG_DIR);
  if (custom) dirs.push({ dir: path.resolve(custom), create: false });
  return dirs.filter((entry, i) => dirs.findIndex((d) => d.dir === entry.dir) === i);
}

/** Whether `child` is `parent` or sits beneath it, by path alone. */
function isInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** Whether `binary` is DorkOS's provisioned OpenCode, compared by real path. */
async function isProvisionedBinary(binary: string): Promise<boolean> {
  try {
    return isInside(await realpath(binary), await realpath(resolveOpenCodeProvisionDir()));
  } catch {
    return false;
  }
}

/**
 * The cheap first gate, by path alone and with no file access, so a boot of any
 * other OpenCode is not held up at all. {@link isProvisionedBinary} then checks
 * the real paths, so a link out of the provision folder does not count.
 */
function namesProvisionedBinary(binary: string): boolean {
  return isInside(path.resolve(binary), resolveOpenCodeProvisionDir());
}

/**
 * Whether the folder's lock already names the plugin at its root, the check
 * OpenCode makes (names only, no versions). A missing or unreadable lock does not.
 */
async function lockNamesPlugin(dir: string): Promise<boolean> {
  try {
    const lock: unknown = JSON.parse(await readFile(path.join(dir, 'package-lock.json'), 'utf-8'));
    const root = (lock as { packages?: Record<string, { dependencies?: object }> })?.packages?.[''];
    const deps = root?.dependencies;
    return typeof deps === 'object' && deps !== null && OPENCODE_PLUGIN_PACKAGE in deps;
  } catch {
    return false;
  }
}

/** Whether `dir` is a folder this process may write, the test OpenCode's own install applies. */
async function writable({ dir, create }: ConfigDir): Promise<boolean> {
  try {
    if (create) await mkdir(dir, { recursive: true });
    if (!(await stat(dir)).isDirectory()) return false;
    await access(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Run one `npm install` of the plugin in `dir`. Resolves to the exit code, or rejects. */
async function installPlugin(dir: string): Promise<number | null> {
  const npm = await resolveNpmCommand('opencode');
  if (!npm) throw Object.assign(new Error('npm not found'), { code: 'ENOENT' });
  // `--prefix` pins the install to this folder: without it npm would install
  // into the nearest folder above that has a package.json.
  const args = [
    ...npm.leadingArgs,
    'install',
    '--prefix',
    dir,
    '--no-audit',
    '--no-fund',
    '--loglevel=error',
    // Offline, npm's default retries add about a minute before OpenCode's own
    // install retries again. Fail at once: OpenCode's install is the fallback.
    '--fetch-retries=0',
    `${OPENCODE_PLUGIN_PACKAGE}@${OPENCODE_PACKAGE_VERSION}`,
  ];
  const child = spawn(npm.command, args, {
    cwd: dir,
    env: childEnvironment('opencode', 'provision'),
    stdio: 'ignore',
  });
  return new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(Object.assign(new Error('npm install timed out'), { code: 'ETIMEDOUT' }));
    }, CONFIG_DEPS_INSTALL_TIMEOUT_MS);
    timer.unref?.();
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

/**
 * Before a sidecar boot, install the plugin package into every writable config
 * folder OpenCode will read whose lock does not yet name it — the install
 * OpenCode would otherwise run inside the first turn. A no-op for a sidecar that
 * is not DorkOS's provisioned OpenCode, and for folders already set up. Never
 * throws and never deletes anything.
 *
 * @param env - The environment the sidecar is about to be spawned with.
 * @param binaryPath - The `opencode` executable about to be spawned.
 */
export async function prepareOpenCodeConfigDeps(
  env: SidecarEnv,
  binaryPath: string
): Promise<void> {
  if (!namesProvisionedBinary(binaryPath)) return;
  const pending: ConfigDir[] = [];
  for (const config of resolveOpenCodeConfigDirs(env)) {
    if (!failed.has(config.dir) && !(await lockNamesPlugin(config.dir))) pending.push(config);
  }
  if (pending.length === 0 || !(await isProvisionedBinary(binaryPath))) return;
  for (const config of pending) {
    try {
      if (!(await writable(config))) continue;
      const code = await installPlugin(config.dir);
      if (code !== 0) throw Object.assign(new Error('npm failed'), { code: `exit ${code}` });
      logger.info('[OpenCode] installed the plugin package into a config folder');
    } catch (err) {
      failed.add(config.dir);
      // The code only: a message would carry a path inside the person's home.
      const code = (err as NodeJS.ErrnoException).code ?? 'unknown';
      logger.warn(`[OpenCode] could not install the plugin package into a config folder (${code})`);
    }
  }
}
