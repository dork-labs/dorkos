/**
 * The individual checks behind `dorkos doctor`.
 *
 * Each check returns a {@link CheckResult} — a plain, renderable verdict — and
 * never prints or exits. `doctor.ts` reads config, runs these, and formats the
 * checklist. Keeping the checks free of I/O formatting makes them testable and
 * keeps this file focused on "what is true about this machine?".
 *
 * @module commands/doctor-checks
 */
import { childEnvironment } from '@dorkos/shared/child-environment';
import { execFileSync } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { gitProtectionCheck } from '@dorkos/shared/git-hardening';
import type { CheckResult } from '@dorkos/shared/health-schemas';
import {
  DEV_LINKS_FILE,
  isActiveDevLink,
  judgeDevLinks,
  parseDevLinksFile,
  type DevLinkRecord,
  type DevLinkState,
} from '@dorkos/shared/marketplace-schemas';
import { checkNodeVersion } from '../startup-diagnostics.js';
import { checkCoreExtensions } from '../check-core-extensions.js';
import { checkExtensionCompilation } from '../check-extension-compilation.js';
import { claudeCliLaunches } from '../check-claude.js';

// `CheckResult` and `CheckStatus` live in `@dorkos/shared` so `dorkos doctor`
// and `GET /api/health/deep` render and return one type rather than two that
// drift. Re-exported here because this module is where callers already look.
export type { CheckResult, CheckStatus } from '@dorkos/shared/health-schemas';

/** How long to wait for a port probe before treating the port as free. */
const PORT_PROBE_TIMEOUT_MS = 500;

/**
 * The smallest open-file limit DorkOS runs comfortably under.
 *
 * The file watchers alone (workspaces, agent manifests, task files, adapter
 * config) hold hundreds of descriptors on a busy machine; below this the server
 * starts failing with `EMFILE` in places that look nothing like "too many open
 * files". macOS still ships a default of 256 in some shells.
 */
const FILE_DESCRIPTOR_FLOOR = 1024;

/** Node.js version meets the minimum DorkOS requires. */
export function checkNode(): CheckResult {
  const issue = checkNodeVersion();
  if (issue) {
    return { label: issue.headline, status: 'fail', detail: issue.detail, fix: issue.fix };
  }
  return { label: `Node.js ${process.versions.node}`, status: 'pass' };
}

/**
 * The data directory exists and DorkOS can write to it.
 *
 * The only check that writes anything. Asking the filesystem for permissions
 * and reasoning about them answers a different question than "will a write
 * succeed" — ownership, ACLs, read-only mounts, and full disks all disagree
 * with the permission bits — so this actually writes a probe file and removes
 * it. It is the one place where the honest answer costs a write.
 *
 * @param dorkHome - The resolved DorkOS data directory.
 * @returns A `pass` when the probe round-trips, otherwise a `fail`.
 */
export function checkDorkHomeWritable(dorkHome: string): CheckResult {
  const probe = path.join(dorkHome, `.doctor-write-${process.pid}`);
  try {
    fs.mkdirSync(dorkHome, { recursive: true });
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
    return { label: `Data directory is writable`, status: 'pass', detail: dorkHome };
  } catch (err) {
    return {
      label: 'Data directory is not writable',
      status: 'fail',
      detail: `${dorkHome}: ${(err as Error).message}`,
      fix: `Fix ownership of the DorkOS data directory:\n  sudo chown -R $(whoami) ${dorkHome}`,
    };
  }
}

/**
 * The configured port is free.
 *
 * A busy port is reported as `info`, not a failure — it usually means DorkOS is
 * already running there, which is fine.
 */
export async function checkPortFree(port: number): Promise<CheckResult> {
  const inUse = await isPortInUse(port);
  if (!inUse) {
    return { label: `Port ${port} is free`, status: 'pass' };
  }
  return {
    label: `Port ${port} is in use`,
    status: 'info',
    detail: 'DorkOS may already be running here. Start it on another port with --port if not.',
  };
}

/** A Claude Code binary is present and launches. */
export function checkClaudeCli(): CheckResult {
  if (claudeCliLaunches()) {
    return { label: 'Claude Code CLI found', status: 'pass' };
  }
  const installCmd =
    process.platform === 'win32'
      ? 'irm https://claude.ai/install.ps1 | iex'
      : 'curl -fsSL https://claude.ai/install.sh | bash';
  return {
    label: 'Claude Code CLI not found',
    status: 'warn',
    detail: 'Agent chats need the Claude Code CLI. DorkOS still opens without it.',
    fix: `Install it, then sign in:\n  ${installCmd}`,
  };
}

/**
 * Whether the installed git protects agents' git (DOR-2326): git 2.38 or later
 * refuses a folder set up to look like a git repository, and git 2.31 or later
 * reads the settings DorkOS gives every agent session. Older git gets a `warn`
 * naming the version to update to; no git at all is `info`.
 *
 * @param readVersion - Prints `git --version`; throws when git cannot run.
 */
export function checkGitProtection(readVersion: () => string = readGitVersion): CheckResult {
  let output: string | undefined;
  try {
    output = readVersion();
  } catch (err) {
    output = (err as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : '';
  }
  return gitProtectionCheck(output);
}

/** `git --version`, as printed. */
function readGitVersion(): string {
  return execFileSync('git', ['--version'], {
    encoding: 'utf-8',
    stdio: 'pipe',
    timeout: 10_000,
    env: childEnvironment('git-local'),
  });
}

/**
 * Whether the machine looks signed in to Claude.
 *
 * This is best-effort and informational: it only checks that Claude has left a
 * config directory behind (`~/.claude`). It never fails — real sign-in state can
 * live in the OS keychain, which we do not probe.
 */
export function checkClaudeAuth(homeDir: string): CheckResult {
  const claudeDir = path.join(homeDir, '.claude');
  if (fs.existsSync(claudeDir)) {
    return { label: 'Claude looks configured', status: 'info', detail: claudeDir };
  }
  return {
    label: 'Claude sign-in not detected',
    status: 'info',
    detail: 'Run `claude` once and sign in before starting agent chats.',
  };
}

/** Config for the optional Codex and OpenCode runtimes (informational only). */
export interface RuntimeAuthContext {
  codexEnabled: boolean;
  codexCredentialRef: string | null;
  opencodeEnabled: boolean;
  opencodeProvider: string | null;
}

/** Report Codex/OpenCode credential presence. Always informational — both are optional. */
export function checkRuntimeAuth(ctx: RuntimeAuthContext): CheckResult[] {
  const results: CheckResult[] = [];

  results.push(
    ctx.codexEnabled && ctx.codexCredentialRef
      ? { label: 'Codex credentials configured', status: 'info' }
      : {
          label: 'Codex not configured',
          status: 'info',
          detail: 'Optional. Add a Codex runtime in Settings to use it.',
        }
  );

  results.push(
    ctx.opencodeEnabled && ctx.opencodeProvider
      ? { label: `OpenCode provider set (${ctx.opencodeProvider})`, status: 'info' }
      : {
          label: 'OpenCode not configured',
          status: 'info',
          detail: 'Optional. Pick a provider in Settings to use it.',
        }
  );

  return results;
}

/** Bundled extensions ship and actually compile at runtime. */
export async function checkExtensions(): Promise<CheckResult> {
  if (!checkCoreExtensions()) {
    return {
      label: 'Bundled extensions are missing',
      status: 'fail',
      detail: 'This install is incomplete — the core-extensions directory did not ship.',
      fix: 'Reinstall DorkOS:\n  npm install -g dorkos@latest',
    };
  }
  if (!(await checkExtensionCompilation())) {
    return {
      label: 'Extensions cannot compile',
      status: 'fail',
      detail: 'esbuild could not run, so server-capable extensions would fail to load.',
      fix: 'Reinstall DorkOS:\n  npm install -g dorkos@latest',
    };
  }
  return { label: 'Extensions compile', status: 'pass' };
}

/** Login config sanity: a required signing secret is present when login is on. */
export interface AuthConfigContext {
  authEnabled: boolean;
  secretFileExists: boolean;
  secretEnvSet: boolean;
}

/** Warn when login is enabled but no signing secret exists (first sign-in would 500). */
export function checkAuthConfig(ctx: AuthConfigContext): CheckResult {
  if (!ctx.authEnabled) {
    return { label: 'This computer asks for no password', status: 'pass' };
  }
  if (ctx.secretFileExists || ctx.secretEnvSet) {
    return { label: 'This computer asks for a password and has a signing secret', status: 'pass' };
  }
  return {
    label: 'This computer asks for a password but no signing secret was found',
    status: 'warn',
    detail: 'The first sign-in would fail without a secret to keep people signed in.',
    fix: 'Set the computer password (writes the secret):\n  dorkos computer password set',
  };
}

/** Tunnel config sanity: a token is present when the tunnel is enabled. */
export interface TunnelConfigContext {
  tunnelEnabled: boolean;
  tokenConfigured: boolean;
}

/** Warn when the tunnel is enabled but has no ngrok token to start with. */
export function checkTunnelConfig(ctx: TunnelConfigContext): CheckResult {
  if (!ctx.tunnelEnabled) {
    return { label: 'This computer’s web address is off', status: 'pass' };
  }
  if (ctx.tokenConfigured) {
    return { label: 'This computer’s web address is on and has an ngrok token', status: 'pass' };
  }
  return {
    label: 'This computer’s web address is on but has no ngrok token',
    status: 'warn',
    detail: 'ngrok cannot start without an auth token.',
    fix: 'Set a token:\n  dorkos config set tunnel.authtoken <token>\n  (or the NGROK_AUTHTOKEN env var)',
  };
}

/**
 * How many files this machine lets DorkOS keep open at once.
 *
 * A low limit does not announce itself: the server starts fine and then, once
 * enough watchers are running, fails with errors that never mention files. Node
 * reports the soft limit through `process.report`, which is absent on Windows —
 * there is no equivalent limit there, so the check simply says nothing.
 *
 * @param softLimit - The soft `nofile` limit, or `null` when the platform has none.
 * @returns A `pass` above the floor, a `warn` below it, and `info` when unknown.
 */
export function checkFileDescriptors(softLimit: number | null): CheckResult {
  if (softLimit === null) {
    return { label: 'Open-file limit does not apply on this system', status: 'info' };
  }
  if (softLimit >= FILE_DESCRIPTOR_FLOOR) {
    return { label: `Open-file limit is ${softLimit}`, status: 'pass' };
  }
  return {
    label: `Open-file limit is only ${softLimit}`,
    status: 'warn',
    detail:
      'DorkOS watches a lot of files. Below about ' +
      `${FILE_DESCRIPTOR_FLOOR} it starts failing in ways that never mention files.`,
    fix: `Raise it for this shell, then start DorkOS again:\n  ulimit -n ${FILE_DESCRIPTOR_FLOOR}`,
  };
}

/**
 * The packages that run straight from a folder on this computer (DOR-2696),
 * read from the dev-link registry directly, so it answers with DorkOS stopped.
 *
 * A `pass` with none, or when every one is in use (each named with its
 * folder); a `warn` naming each one that is not, with the unlink command that
 * switches it back; a `warn` when the registry cannot be read, since then no
 * package runs from a folder at all. The verdict itself is `judgeDevLinks`,
 * which `GET /api/health/deep` returns too, without the paths.
 *
 * @param dorkHome - The resolved DorkOS data directory.
 */
export function checkDevLinks(dorkHome: string): CheckResult {
  const file = path.join(dorkHome, DEV_LINKS_FILE);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return judgeDevLinks({ entries: [] }, { paths: true });
    }
    return judgeDevLinks({ unreadable: true, file }, { paths: true });
  }
  const parsed = parseDevLinksFile(text);
  if (parsed === 'unreadable') return judgeDevLinks({ unreadable: true, file }, { paths: true });
  return judgeDevLinks(
    {
      entries: parsed.links.map((record) => ({
        name: record.name,
        scope: record.scope,
        ...(record.projectPath !== undefined && { projectPath: record.projectPath }),
        target: record.target,
        state: devLinkStateSync(record),
      })),
    },
    { paths: true }
  );
}

/**
 * The state of one recorded dev link on disk now: the synchronous twin of the
 * server's `devLinkStateOf` (`services/marketplace/dev-links/registry.ts`),
 * which the CLI cannot import. Reads only; never repairs.
 */
function devLinkStateSync(
  record: Pick<DevLinkRecord, 'slot' | 'target'>
): DevLinkState | 'slot-unreadable' {
  let lstatIsLink = false;
  let present = false;
  try {
    lstatIsLink = fs.lstatSync(record.slot).isSymbolicLink();
    present = true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // Only "not there" means not there. A permission error says nothing about
    // whether the link exists, so it is not reported as removed.
    if (code !== 'ENOENT' && code !== 'ENOTDIR') return 'slot-unreadable';
  }
  let realpathOfSlot: string | null = null;
  try {
    realpathOfSlot = fs.realpathSync(record.slot);
  } catch {
    // Missing or dangling.
  }
  if (isActiveDevLink(record, { lstatIsLink, realpathOfSlot })) return 'active';
  if (!present) return 'link-missing';
  if (lstatIsLink && realpathOfSlot === null) {
    try {
      const text = fs.readlinkSync(record.slot);
      if (path.resolve(path.dirname(record.slot), text) === record.target) return 'folder-missing';
    } catch {
      // Unreadable link text: counted as replaced below.
    }
  }
  return 'link-replaced';
}

/**
 * Read the soft open-file limit from Node's diagnostic report.
 *
 * @returns The soft limit, or `null` when the platform does not report one.
 */
export function readFileDescriptorLimit(): number | null {
  try {
    const report = process.report?.getReport() as
      { userLimits?: { open_files?: { soft?: unknown } } } | undefined;
    const soft = report?.userLimits?.open_files?.soft;
    return typeof soft === 'number' && Number.isFinite(soft) ? soft : null;
  } catch {
    return null;
  }
}

/** Probe whether something is already listening on `port` at localhost. */
function isPortInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const done = (inUse: boolean) => {
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(PORT_PROBE_TIMEOUT_MS);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, '127.0.0.1');
  });
}
