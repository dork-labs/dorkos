/**
 * Top-level dispatcher for the `dorkos cloud <subcommand>` namespace
 * (accounts-and-auth P2, task 2.4).
 *
 * Lives in its own module so `cli.ts` stays focused on global flag parsing and
 * server bootstrap. Invoked from the top-of-file interception block in `cli.ts`
 * (before the strict top-level `parseArgs`). This is the only file in the CLI
 * package that reaches into `apps/server` (the pure device-flow client + the
 * config manager); the command LOGIC lives in the server-free `cloud-commands.ts`
 * so it stays unit-testable. Runs the device flow DIRECTLY against the cloud — no
 * running DorkOS server required, so it works headless.
 *
 * Like every other command handler here, the dispatcher returns the intended
 * exit code rather than calling `process.exit` — `cli.ts` owns termination.
 *
 * @module commands/cloud-dispatcher
 */
import { childEnvironment } from '@dorkos/shared/child-environment';
import {
  resolveAccountLinkConsent,
  type ChannelDefault,
  type TelemetryEnv,
  type Tier1ConsentConfig,
} from '@dorkos/shared/telemetry-consent';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { ConfigStore } from '../config-commands.js';
import { cliDistribution } from '../lib/distribution.js';
import {
  runCloudLogin,
  runCloudLogout,
  runCloudStatus,
  type CloudFlowClient,
  type CommandIO,
} from './cloud-commands.js';
import {
  buildInstanceDescriptor,
  buildInstanceReport,
  linkProofForKey,
  pollForToken,
  requestDeviceCode,
  resolveCloudBaseUrl,
  revokeInstanceKey,
  sendHeartbeat,
} from '../../server/services/core/auth/cloud-link-client.js';
import {
  completeAccountLink,
  resolveLinkTelemetryInstanceId,
} from '../../server/services/core/auth/link-telemetry.js';

/** Help text rendered for `dorkos cloud` with no subcommand or `--help`. */
export const HELP_TEXT = `
Usage: dorkos cloud <subcommand>

Link this instance to a DorkOS account. Runs the device flow directly against
the cloud, so it works headless (no running DorkOS server required).

Subcommands:
  login     Link this instance (prints a code to approve in your browser)
  logout    Unlink this instance and clear the saved cloud token
  status    Show the linked account and instance name, or 'not linked'

Options for login:
  --name <name>   What your account calls this computer (default: e.g. "Mac 4F2")

Examples:
  dorkos cloud login
  dorkos cloud login --name "Studio Mac"
  dorkos cloud status
  dorkos cloud logout
`;

/** Command output routed to the console. */
const consoleIo: CommandIO = {
  log: (message) => console.log(message),
  error: (message) => console.error(message),
};

/** The real device-flow client (server primitives), adapted to {@link CloudFlowClient}. */
const client: CloudFlowClient = {
  resolveCloudBaseUrl,
  buildInstanceDescriptor,
  buildInstanceReport,
  linkProofForKey,
  requestDeviceCode,
  pollForToken,
  sendHeartbeat,
  revokeInstanceKey,
};

/**
 * Open a URL in the user's default browser, best-effort. Guards the scheme to
 * http(s) and uses `execFile` with an argument array (never a shell string) so a
 * crafted URL cannot inject shell commands.
 */
function defaultOpenUrl(url: string): void {
  if (!/^https?:\/\//i.test(url)) return;
  try {
    if (process.platform === 'darwin')
      execFile('open', [url], { env: childEnvironment('os-helper') }, () => {});
    else if (process.platform === 'win32')
      execFile('cmd', ['/c', 'start', '', url], { env: childEnvironment('os-helper') }, () => {});
    else execFile('xdg-open', [url], { env: childEnvironment('os-helper') }, () => {});
  } catch {
    // Best-effort — the URL is always printed, so a failed open is harmless.
  }
}

/**
 * The telemetry id `dorkos cloud login` puts in the link descriptor, decided by
 * the same account-link rule the server's link uses (`resolveAccountLinkConsent`,
 * ADR 261122-133041): a stored yes or no wins; with nothing stored, it follows
 * this build's default. `undefined` means the descriptor carries no id.
 *
 * @param args.telemetry - The stored `telemetry` config block.
 * @param args.channelDefault - This build's per-build telemetry default.
 * @param args.dorkHome - Where the per-install id lives.
 * @param args.env - The env kill switches.
 * @internal Exported for testing.
 */
export function resolveCliLinkTelemetryInstanceId(args: {
  telemetry: Tier1ConsentConfig | undefined;
  channelDefault: ChannelDefault;
  dorkHome: string;
  env: TelemetryEnv;
}): Promise<string | undefined> {
  return resolveLinkTelemetryInstanceId({
    linkAnalyticsToAccount: resolveAccountLinkConsent(
      args.telemetry,
      args.env,
      args.channelDefault
    ),
    dorkHome: args.dorkHome,
    env: args.env,
  });
}

/**
 * Dispatch a `dorkos cloud <subcommand>` invocation.
 *
 * @param dorkHome - The resolved `~/.dork` data directory (set by `cli.ts`).
 * @param subcommand - `login`, `logout`, `status`; `undefined`/`--help`/`-h` prints help.
 * @param subArgs - The argv slice following the subcommand.
 * @returns The intended process exit code.
 */
export async function runCloudDispatcher(
  dorkHome: string,
  subcommand: string | undefined,
  subArgs: string[]
): Promise<number> {
  if (subcommand === undefined || subcommand === '--help' || subcommand === '-h') {
    console.log(HELP_TEXT);
    return 0;
  }
  if (subArgs[0] === '--help' || subArgs[0] === '-h') {
    console.log(HELP_TEXT);
    return 0;
  }

  try {
    // eslint-disable-next-line no-restricted-syntax -- writes DORKOS_DISTRIBUTION for the server modules loaded below, which read process.env
    const env = process.env;
    // Which kind of DorkOS this is, as `dorkos start` would stamp it, set before
    // the server modules read their env, so the per-build default is this build's.
    env.DORKOS_DISTRIBUTION = cliDistribution(
      fileURLToPath(import.meta.url),
      env.DORKOS_DISTRIBUTION
    );
    const { initConfigManager } = await import('../../server/services/core/config-manager.js');
    const { channelDefaultHere } = await import('../../server/lib/distribution/channel-default.js');
    const configStore = initConfigManager(dorkHome) as unknown as ConfigStore;
    const deps = {
      client,
      configStore,
      io: consoleIo,
      openUrl: defaultOpenUrl,
      isTty: Boolean(process.stdin.isTTY),
      // Read at link time, by the same rule as the server's link.
      resolveTelemetryInstanceId: () =>
        resolveCliLinkTelemetryInstanceId({
          telemetry: configStore.getDot('telemetry') as Tier1ConsentConfig | undefined,
          channelDefault: channelDefaultHere(),
          dorkHome,
          env,
        }),
      onLinked: (telemetryInstanceId: string | undefined) =>
        completeAccountLink(dorkHome, telemetryInstanceId),
    };

    if (subcommand === 'login') {
      const { values } = parseArgs({ args: subArgs, options: { name: { type: 'string' } } });
      return await runCloudLogin({ ...deps, deviceName: values.name });
    }
    if (subcommand === 'logout') return await runCloudLogout(deps);
    if (subcommand === 'status') return runCloudStatus(deps);

    console.error(`Unknown cloud subcommand: ${subcommand}`);
    console.error('Usage: dorkos cloud <login|logout|status>');
    return 1;
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}
