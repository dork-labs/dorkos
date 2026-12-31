/**
 * Dispatcher for `dorkos sign-in` and `dorkos sign-out` (accounts-and-auth P2,
 * task 2.4).
 *
 * `sign-in-routes.ts` decides which first words land here (the names of today
 * and the old `dorkos cloud` ones), so both spellings run the same code. This
 * file wires in `apps/server`'s pure device-flow client and config manager; the
 * command LOGIC lives in the server-free `cloud-commands.ts` so it stays
 * unit-testable. Runs the device flow DIRECTLY against the cloud — no running
 * DorkOS server required, so it works headless.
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
  type CloudCommandDeps,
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

/** Help text for `dorkos sign-in`. */
const SIGN_IN_HELP = `
Usage: dorkos sign-in [--name <name>] [--status]

Sign this computer in to your DorkOS account. Prints an address and a code to
approve in any browser. Works with DorkOS closed. To sign out, use
\`dorkos sign-out\`.

Options:
      --name <name>   What your account calls this computer (default: e.g. "Mac 4F2")
      --status        Show the account and this computer's name, and change nothing
  -h, --help          Show this help message

Examples:
  dorkos sign-in
  dorkos sign-in --name "Studio Mac"
  dorkos sign-in --status
`;

/** Help text for `dorkos sign-out`. */
const SIGN_OUT_HELP = `
Usage: dorkos sign-out

Sign this computer out of your DorkOS account and clear its saved key. Works
with DorkOS closed.

Options:
  -h, --help          Show this help message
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
 * The telemetry id `dorkos sign-in` puts in the link descriptor, decided by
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

/** What a test puts in place of the account service and the browser. */
export interface AccountSeams {
  /** The device-flow client. */
  client?: CloudFlowClient;
  /** Opens an address in the browser. */
  openUrl?: (url: string) => void;
}

/** The real config, network client and browser both commands run on. */
async function buildAccountDeps(dorkHome: string, seams: AccountSeams): Promise<CloudCommandDeps> {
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
  return {
    client: seams.client ?? client,
    configStore,
    io: consoleIo,
    openUrl: seams.openUrl ?? defaultOpenUrl,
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
}

/**
 * Refuse a word or flag the command does not know. The text is fixed: the
 * parser's own message repeats what was typed, and a password can be there.
 */
function refuseUnknownWords(usage: string): number {
  console.error('Unknown word or flag.');
  console.error(usage);
  return 1;
}

/** Print a failure that came from running the command, not from what was typed. */
function printFailure(err: unknown): number {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  return 1;
}

const HELP_FLAG = { type: 'boolean', short: 'h' } as const;

/**
 * Run `dorkos sign-in`. A word or flag it does not know is refused before
 * anything starts, and `--status` only reads saved settings.
 *
 * @param dorkHome - The resolved `~/.dork` data directory (set by `cli.ts`).
 * @param args - The argv slice after `sign-in`.
 * @param seams - Stand-ins for the network and the browser, for tests.
 * @returns The intended process exit code.
 */
export async function runSignIn(
  dorkHome: string,
  args: string[],
  seams: AccountSeams = {}
): Promise<number> {
  let values: { name?: string; status?: boolean; help?: boolean };
  try {
    ({ values } = parseArgs({
      args,
      options: { name: { type: 'string' }, status: { type: 'boolean' }, help: HELP_FLAG },
      allowPositionals: false,
    }));
  } catch {
    return refuseUnknownWords('Usage: dorkos sign-in [--name <name>] [--status]');
  }
  if (values.help) {
    console.log(SIGN_IN_HELP);
    return 0;
  }
  try {
    const deps = await buildAccountDeps(dorkHome, seams);
    if (values.status) return runCloudStatus(deps);
    return await runCloudLogin({ ...deps, deviceName: values.name });
  } catch (err) {
    return printFailure(err);
  }
}

/**
 * Run `dorkos sign-out`. A word or flag it does not know is refused, and the
 * computer stays signed in.
 *
 * @param dorkHome - The resolved `~/.dork` data directory (set by `cli.ts`).
 * @param args - The argv slice after `sign-out`.
 * @param seams - Stand-ins for the network and the browser, for tests.
 * @returns The intended process exit code.
 */
export async function runSignOut(
  dorkHome: string,
  args: string[],
  seams: AccountSeams = {}
): Promise<number> {
  let values: { help?: boolean };
  try {
    ({ values } = parseArgs({ args, options: { help: HELP_FLAG }, allowPositionals: false }));
  } catch {
    return refuseUnknownWords('Usage: dorkos sign-out');
  }
  if (values.help) {
    console.log(SIGN_OUT_HELP);
    return 0;
  }
  try {
    return await runCloudLogout(await buildAccountDeps(dorkHome, seams));
  } catch (err) {
    return printFailure(err);
  }
}
