import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { checkClaude } from './check-claude.js';
import { checkCoreExtensions } from './check-core-extensions.js';
import { checkExtensionCompilation } from './check-extension-compilation.js';
import { checkForUpdate } from './update-check.js';
import { maybeShowNewsletterTip } from './newsletter-tip.js';
import { DEFAULT_PORT } from '@dorkos/shared/constants';
import { LOG_LEVEL_MAP } from '@dorkos/shared/config-schema';
import { attachTunnelPrintout } from './tunnel-printout.js';
import { env } from './env.js';
import { checkNodeVersion, diagnoseStartupError, formatDiagnostic } from './startup-diagnostics.js';
import { classifyBoundary, startupBoundary, startupCwdFits } from './boundary-warning.js';
import {
  initCliErrorReporting,
  installCliErrorHandlers,
  flushCliError,
} from './lib/error-reporter.js';
import { defaultDorkHome } from './lib/dork-home.js';
import { stampCliLaunch } from './lib/distribution.js';
import { loadProjectEnv } from './lib/project-env.js';
import { openInBrowser } from './lib/open-browser.js';
import { installDataUpdateProgress } from './lib/data-update-progress.js';
import { loadServerWatched } from './lib/startup-watchdog.js';
import { printStartupBanner } from './lib/startup-banner.js';
import { parseCliArgs } from './parse-cli-args.js';
import { recordInstallRef } from '@dorkos/shared/install-ref';

// Early Node.js version guard — before any imports that could fail on older runtimes
const nodeVersionIssue = checkNodeVersion();
if (nodeVersionIssue) {
  console.error(formatDiagnostic(nodeVersionIssue));
  process.exit(1);
}

// Injected at build time by esbuild define
declare const __CLI_VERSION__: string;
declare const __COMMUNITY_MIGRATION_COMPATIBILITY_ID__: string;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Refuse unknown commands before any home/configuration/server initialization.
// Older installations treated these as startup, potentially opening newer data.
const knownCommands = new Set([
  'package',
  'harness',
  'cache',
  'browser',
  'install',
  'uninstall',
  'update',
  'marketplace',
  'shape',
  'doctor',
  'feedback',
  'auth',
  'cloud',
  'telemetry',
  'agent',
  'task',
  'room',
  'page',
  'activity',
  'program',
  'ask',
  'run',
  'permissions',
  'connections',
  'capabilities',
  'call',
  'debug',
  'version',
  'cleanup',
  'community',
  'config',
  'init',
]);
const firstArgument = process.argv[2];
if (firstArgument && !firstArgument.startsWith('-') && !knownCommands.has(firstArgument)) {
  console.error(`Unknown command: ${firstArgument}`);
  process.exit(1);
}

// `package` subcommand has its own flag namespace (`--type`, `--parent-dir`, etc.).
// Intercept before the top-level parseArgs call so those flags aren't rejected as
// unknown options by the strict top-level parser. Package commands don't need the
// ~/.dork directory or the server runtime, so they exit before any further setup.
if (process.argv[2] === 'package') {
  const packageSubcommand = process.argv[3];
  const subArgs = process.argv.slice(4);

  // Surface package-level help when invoked without a subcommand or with --help/-h.
  if (
    packageSubcommand === undefined ||
    packageSubcommand === '--help' ||
    packageSubcommand === '-h'
  ) {
    console.log(`
Usage: dorkos package <subcommand> [options]

Scaffold and validate individual marketplace packages. To validate an
entire marketplace registry (marketplace.json + optional dorkos.json
sidecar), use \`dorkos marketplace validate\` instead.

Subcommands:
  init <name>       Scaffold a new marketplace package
  validate [path]   Validate a marketplace package on disk

Examples:
  dorkos package init my-plugin --type plugin
  dorkos package init my-bot --type adapter --adapter-type slack
  dorkos package init my-tool --categories dev-tools,productivity
  dorkos package validate ./my-plugin
`);
    process.exit(0);
  }

  // Wrap dispatch in try/catch so any error (overwrite collision, missing arg,
  // schema violation, etc.) surfaces as a clean one-line message instead of a
  // raw Node.js stack trace. The dispatcher is the single source of truth for
  // exit-code policy — handlers throw or return codes; only the dispatcher
  // calls `process.exit`.
  try {
    if (packageSubcommand === 'init') {
      const { runPackageInit, parsePackageInitArgs } = await import('./package-init-command.js');
      await runPackageInit(parsePackageInitArgs(subArgs));
      process.exit(0);
    }
    if (packageSubcommand === 'validate') {
      const { runPackageValidate } = await import('./package-validate-command.js');
      const packagePath = subArgs[0];
      const exitCode = await runPackageValidate({ packagePath });
      process.exit(exitCode);
    }
    // Hidden back-compat aliases. These two forms are deprecated in favor of
    // `dorkos marketplace validate <path-or-url>`, which auto-detects the
    // input shape. They still work for one release but emit a stderr notice
    // pointing at the new canonical form. See ADR notes in contributing/
    // marketplace-registry.md#validation for the rationale.
    if (packageSubcommand === 'validate-marketplace') {
      process.stderr.write(
        '⚠  `dorkos package validate-marketplace` is deprecated. ' +
          'Use `dorkos marketplace validate <path>` instead.\n'
      );
      const { runValidateMarketplace, parseValidateMarketplaceArgs } =
        await import('./commands/package-validate-marketplace.js');
      const exitCode = await runValidateMarketplace(parseValidateMarketplaceArgs(subArgs));
      process.exit(exitCode);
    }
    if (packageSubcommand === 'validate-remote') {
      process.stderr.write(
        '⚠  `dorkos package validate-remote` is deprecated. ' +
          'Use `dorkos marketplace validate <url>` instead.\n'
      );
      const { runValidateRemote, parseValidateRemoteArgs } =
        await import('./commands/package-validate-remote.js');
      const exitCode = await runValidateRemote(parseValidateRemoteArgs(subArgs));
      process.exit(exitCode);
    }
    console.error(`Unknown package subcommand: ${packageSubcommand}`);
    console.error('Usage: dorkos package <init|validate> [args]');
    console.error(
      'To validate an entire marketplace registry, use: dorkos marketplace validate <path-or-url>'
    );
    process.exit(1);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

// `harness` subcommand has its own flag namespace (`--check`, `--fix`,
// `--harness`). Intercept before the top-level parseArgs call so those flags
// aren't rejected as unknown options. Drives the `@dorkos/harness` projection
// engine entirely offline — no ~/.dork directory and no server runtime.
// Dispatch + help text live in commands/harness-dispatcher.ts so this file
// stays focused on global flag parsing and server bootstrap.
if (process.argv[2] === 'harness') {
  const { runHarnessDispatcher } = await import('./commands/harness-dispatcher.js');
  process.exit(await runHarnessDispatcher(process.argv[3], process.argv.slice(4)));
}

// `cache` subcommand has its own subcommand namespace
// (`list`/`prune`/`clear`). Intercept before the top-level parseArgs call
// so its sub-flags (`--yes`) aren't rejected as unknown
// options. Talks to a running DorkOS server via the marketplace HTTP API;
// does not boot the server itself. Dispatch + help text live in
// commands/cache-dispatcher.ts so this file stays focused on global flag
// parsing and server bootstrap.
if (process.argv[2] === 'cache') {
  const { runCacheDispatcher } = await import('./commands/cache-dispatcher.js');
  const exitCode = await runCacheDispatcher(process.argv[3], process.argv.slice(4));
  process.exit(exitCode);
}

// `browser` subcommand (`login`/`status`/`forget`): the agent browser the
// operator signs in with, whose saved session agents' browsers start from. It
// needs neither the server nor config, so it is intercepted here like `cache`,
// before the top-level parseArgs would reject its flags (`--plain`, `--all`).
// Dispatch + help text live in commands/browser-dispatcher.ts.
if (process.argv[2] === 'browser') {
  const { runBrowserDispatcher } = await import('./commands/browser-dispatcher.js');
  process.exit(await runBrowserDispatcher(process.argv[3], process.argv.slice(4)));
}

// `install`, `update` and `uninstall` are shorthand for `dorkos marketplace
// <verb>`, the one home for package management. They are handed straight to
// the marketplace dispatcher, so both spellings run the same handler and print
// the same help; see commands/marketplace-dispatcher.ts for why the namespaced
// form is the canonical one. Intercepted before the top-level parseArgs call so
// their flags aren't rejected as unknown options.
if (
  process.argv[2] === 'install' ||
  process.argv[2] === 'update' ||
  process.argv[2] === 'uninstall'
) {
  const { runMarketplaceDispatcher } = await import('./commands/marketplace-dispatcher.js');
  process.exit(await runMarketplaceDispatcher(process.argv[2], process.argv.slice(3)));
}

// `marketplace` subcommand has its own subcommand namespace: packages
// (`install`/`update`/`uninstall`/`installed`/`outdated`) and sources
// (`add`/`remove`/`list`/`refresh`/`validate`). Intercept before the top-level
// parseArgs call so its sub-flags (`--name`) aren't rejected as unknown
// options. Talks to a running DorkOS server via the marketplace HTTP API;
// does not boot the server itself. Dispatch + help text live in
// commands/marketplace-dispatcher.ts so this file stays focused on
// global flag parsing and server bootstrap.
if (process.argv[2] === 'marketplace') {
  const { runMarketplaceDispatcher } = await import('./commands/marketplace-dispatcher.js');
  const exitCode = await runMarketplaceDispatcher(process.argv[3], process.argv.slice(4));
  process.exit(exitCode);
}

// `shape` subcommand has its own subcommand namespace (`fork`). Intercept before
// the top-level parseArgs call so its sub-flags (`--as`, `--capture-current`)
// aren't rejected as unknown options. Talks to a running DorkOS server via the
// Shape HTTP API; does not boot the server itself.
if (process.argv[2] === 'shape') {
  const { runShapeDispatcher } = await import('./commands/shape.js');
  const exitCode = await runShapeDispatcher(process.argv.slice(3));
  process.exit(exitCode);
}

// Resolve the data directory once (explicit env var > ~/.dork; the CLI always
// runs in production mode). Shared by the early `auth` interception here and the
// main command flow below.
const DORK_HOME = env.DORK_HOME || defaultDorkHome();

// Community deployment has its own provider-command namespace and deliberately
// starts neither the local server nor DorkOS Cloud.
if (process.argv[2] === 'community') {
  try {
    const [dispatcher, releaseContract, credentialEnv] = await Promise.all([
      import('./commands/community-deploy/community-dispatcher.js'),
      import('@dorkos/shared/community-release-manifest'),
      import('./commands/community-deploy/runtime/credential-env.js'),
    ]);
    // Child processes need this narrow set of platform variables exactly as the
    // launching shell supplied them. The parsed CLI env intentionally omits
    // variables the CLI itself does not consume. Non-empty Fly and Neon
    // credential variables ride along so a scoped token a person exported is
    // the one `fly` and `neonctl` sign in with, not their saved sign-in
    // (DOR-2602); the dispatcher hands them to those two tools only.
    // eslint-disable-next-line no-restricted-syntax -- passed on to child tools as the shell set it, including names env.ts leaves out
    const rawProcessEnv = process.env;
    const childEnv = Object.fromEntries(
      [
        'PATH',
        'HOME',
        'USERPROFILE',
        'SystemRoot',
        'WINDIR',
        'APPDATA',
        'XDG_CONFIG_HOME',
        'XDG_RUNTIME_DIR',
        'WAYLAND_DISPLAY',
        'FLY_CONFIG_DIR',
        'GH_CONFIG_DIR',
      ].flatMap((name) => {
        const value = rawProcessEnv[name];
        return typeof value === 'string' ? [[name, value]] : [];
      })
    );
    Object.assign(childEnv, credentialEnv.pickCommunityCredentialEnv(rawProcessEnv));
    const exitCode = await dispatcher.runCommunityDispatcher(process.argv.slice(3), {
      cliVersion: __CLI_VERSION__,
      dorkHome: DORK_HOME,
      processEnv: childEnv,
      parseRelease: (bytes) =>
        releaseContract.parseCompatibleCommunityReleaseManifest(
          JSON.parse(Buffer.from(bytes).toString('utf8')),
          {
            platform: { os: 'linux', architecture: 'amd64' },
            configSchemaVersion: releaseContract.COMMUNITY_CONFIG_SCHEMA_VERSION,
            migrationCompatibilityId: __COMMUNITY_MIGRATION_COMPATIBILITY_ID__,
          }
        ),
    });
    process.exit(exitCode);
  } catch (error) {
    console.error(`Space setup failed: ${error instanceof Error ? error.message : 'unknown'}`);
    process.exit(1);
  }
}

// Opt-in error reporting (DOR-293, consolidated in DOR-318). Install early so
// standalone CLI commands (doctor, feedback, package, harness, …) are covered —
// but ONLY when reporting is on (a non-null reporter). Installing handlers
// unconditionally would disable Node's default crash-on-unhandled-rejection for
// every user. No-op unless `telemetry.errorReporting` is true in config AND no
// env kill switch is set; crash reports POST to the owned ingest, no SENTRY_DSN.
// The handlers are uninstalled just before the in-process server boots, so the
// server's own reporter owns the cockpit path (no double report).
const cliErrorReporter = initCliErrorReporting({ dorkHome: DORK_HOME, version: __CLI_VERSION__ });
const uninstallCliErrorHandlers = cliErrorReporter
  ? installCliErrorHandlers(cliErrorReporter)
  : undefined;

// `doctor` runs a read-only setup checklist. Intercept before the top-level
// parseArgs so it isn't treated as an unknown command, and place it after
// DORK_HOME is resolved (it reads config) but before any server boot — doctor
// changes nothing and needs no running server. Dispatch + help live in
// commands/doctor.ts.
if (process.argv[2] === 'doctor') {
  // eslint-disable-next-line no-restricted-syntax -- hands the data folder to the modules this command loads, which read process.env
  process.env.DORK_HOME = DORK_HOME;
  const { runDoctor } = await import('./commands/doctor.js');
  process.exit(await runDoctor(DORK_HOME, process.argv.slice(3)));
}

// `feedback` opens a prefilled GitHub issue with the local setup details.
// Intercept before the top-level parseArgs so its flags (`--bug`/`--feature`/
// `--runtime`/`--print`) aren't rejected as unknown options. Reads config only,
// boots no server, and sends nothing. Dispatch + help live in
// commands/feedback.ts.
if (process.argv[2] === 'feedback') {
  // eslint-disable-next-line no-restricted-syntax -- hands the data folder to the modules this command loads, which read process.env
  process.env.DORK_HOME = DORK_HOME;
  const { runFeedback } = await import('./commands/feedback.js');
  process.exit(await runFeedback(DORK_HOME, __CLI_VERSION__, process.argv.slice(3)));
}

// `auth` subcommand has its own flag namespace (`--email`, `--password`).
// Intercept before the top-level parseArgs call so those flags aren't rejected
// as unknown options. Operates directly on the local SQLite database and
// ~/.dork/config.json — no running server and no SMTP required (no-SMTP owner
// setup + password recovery). The data directory is created by buildAuthRuntime.
// Dispatch + help text live in commands/auth-dispatcher.ts.
if (process.argv[2] === 'auth') {
  // eslint-disable-next-line no-restricted-syntax -- hands the data folder to the modules this command loads, which read process.env
  process.env.DORK_HOME = DORK_HOME;
  const { runAuthDispatcher } = await import('./commands/auth-dispatcher.js');
  process.exit(await runAuthDispatcher(DORK_HOME, process.argv[3], process.argv.slice(4)));
}

// `cloud` subcommand has its own subcommand namespace (`login`/`logout`/
// `status`). Intercept before the top-level parseArgs call so its args aren't
// rejected as unknown options. Runs the device-link flow DIRECTLY against the
// cloud (no running server, works headless) and persists the instance token via
// the config layer. Dispatch + help text live in commands/cloud-dispatcher.ts.
if (process.argv[2] === 'cloud') {
  // eslint-disable-next-line no-restricted-syntax -- hands the data folder to the modules this command loads, which read process.env
  process.env.DORK_HOME = DORK_HOME;
  fs.mkdirSync(DORK_HOME, { recursive: true });
  const { runCloudDispatcher } = await import('./commands/cloud-dispatcher.js');
  process.exit(await runCloudDispatcher(DORK_HOME, process.argv[3], process.argv.slice(4)));
}

// `telemetry` subcommand has its own subcommand namespace (`status`/`enable`/
// `disable`) and flag (`--channel`). Intercept before the top-level parseArgs
// call so its args aren't rejected as unknown options. Reads and writes
// ~/.dork/config.json directly — no running server. Dispatch + help text live in
// commands/telemetry/telemetry.ts (DOR-312).
if (process.argv[2] === 'telemetry') {
  // eslint-disable-next-line no-restricted-syntax -- hands the data folder to the modules this command loads, which read process.env
  process.env.DORK_HOME = DORK_HOME;
  fs.mkdirSync(DORK_HOME, { recursive: true });
  const { runTelemetryDispatcher } = await import('./commands/telemetry/telemetry.js');
  process.exit(await runTelemetryDispatcher(DORK_HOME, process.argv[3], process.argv.slice(4)));
}

// Operator verbs (`agent`, `task`, `page`, `activity`, `program`, `ask`, `run`, `connections`, `version`). Each has its own flag
// namespace (`--json` plus per-verb fields), so intercept before the top-level
// parseArgs call. They call the running server's HTTP API via the shared
// api-client (server-discovery + local port resolution) — the CLI is the only
// actuation surface reachable from every runtime, so Codex/OpenCode agents drive
// DorkOS through these. `version --check` degrades to the local update-check
// cache when no server is running. Setting DORK_HOME lets the api-client resolve
// the configured port and the version cache read the right data directory.
const operatorVerbs = new Set(
  'agent task room page activity program ask run permissions connections capabilities call debug version'.split(
    ' '
  )
);
if (operatorVerbs.has(process.argv[2] ?? '')) {
  // eslint-disable-next-line no-restricted-syntax -- hands the data folder to the modules this command loads, which read process.env
  process.env.DORK_HOME = DORK_HOME;
  const subArgs = process.argv.slice(3);
  // The verbs whose module routes its own subcommands, help and errors: one call each.
  const verbDispatchers: Record<string, () => Promise<(args: string[]) => Promise<number>>> = {
    program: async () => (await import('./commands/program.js')).runProgramDispatcher,
    ask: async () => (await import('./commands/ask/ask.js')).runAskCommand,
    run: async () => (await import('./commands/ask/run-commands.js')).runRunDispatcher,
    agent: async () => (await import('./commands/agent.js')).runAgentDispatcher,
    task: async () => (await import('./commands/task.js')).runTaskDispatcher,
    room: async () => (await import('./commands/room.js')).runRoomDispatcher,
    page: async () => (await import('./commands/page.js')).runPageDispatcher,
    permissions: async () => (await import('./commands/permissions.js')).runPermissionsDispatcher,
    connections: async () => (await import('./commands/connections.js')).runConnectionsDispatcher,
  };
  const dispatch = verbDispatchers[process.argv[2] ?? ''];
  if (dispatch) process.exit(await (await dispatch())(subArgs));
  if (process.argv[2] === 'activity') {
    if (subArgs[0] === '--help' || subArgs[0] === '-h') {
      const { ACTIVITY_HELP } = await import('./commands/activity.js');
      console.log(ACTIVITY_HELP);
      process.exit(0);
    }
    const { runActivity, parseActivityArgs } = await import('./commands/activity.js');
    try {
      process.exit(await runActivity(parseActivityArgs(subArgs)));
    } catch (err) {
      console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  }
  if (process.argv[2] === 'capabilities') {
    if (subArgs[0] === '--help' || subArgs[0] === '-h') {
      const { CAPABILITIES_HELP } = await import('./commands/capabilities.js');
      console.log(CAPABILITIES_HELP);
      process.exit(0);
    }
    const { runCapabilities, parseCapabilitiesArgs } = await import('./commands/capabilities.js');
    try {
      process.exit(await runCapabilities(parseCapabilitiesArgs(subArgs)));
    } catch (err) {
      console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  }
  if (process.argv[2] === 'debug') {
    if (subArgs[0] === undefined || subArgs[0] === '--help' || subArgs[0] === '-h') {
      const { DEBUG_HELP } = await import('./commands/debug.js');
      console.log(DEBUG_HELP);
      process.exit(subArgs[0] === undefined ? 1 : 0);
    }
    const { runDebug, parseDebugArgs } = await import('./commands/debug.js');
    try {
      process.exit(await runDebug(parseDebugArgs(subArgs)));
    } catch (err) {
      console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  }
  if (process.argv[2] === 'call') {
    if (subArgs[0] === undefined || subArgs[0] === '--help' || subArgs[0] === '-h') {
      const { CALL_HELP } = await import('./commands/call.js');
      console.log(CALL_HELP);
      process.exit(subArgs[0] === undefined ? 1 : 0);
    }
    const { runCall, parseCallArgs } = await import('./commands/call.js');
    try {
      process.exit(await runCall(parseCallArgs(subArgs)));
    } catch (err) {
      console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  }
  // version
  const { runVersionDispatcher } = await import('./commands/version.js');
  process.exit(await runVersionDispatcher(__CLI_VERSION__, DORK_HOME, subArgs));
}

const { values, positionals } = parseCliArgs();
if (positionals[0] && !knownCommands.has(positionals[0])) {
  console.error(`Unknown command: ${positionals[0]}`);
  process.exit(1);
}
if (positionals[0] && !['cleanup', 'config', 'init'].includes(positionals[0])) {
  console.error(`Place the command before global options: ${positionals[0]}`);
  process.exit(1);
}

// A dorkos.ai install command can carry an anonymous install ref (DOR-2862).
// Record it once, locally, before any early exit so `install.sh` can hand it
// over with `--version`. Recording sends nothing: only the usage channel, once
// a person has turned it on, ever reads it back (`services/core/install-funnel`).
if (values.ref) recordInstallRef(DORK_HOME, values.ref);

if (values.help) {
  console.log(`
Usage: dorkos [command] [options]

Build and run your business with an agent team.

Commands:
  config               Show all effective settings
  config get <key>     Get a single config value
  config set <key> <v> Set a single config value
  config list          Full JSON output
  config reset [key]   Reset to defaults
  config edit          Open in $EDITOR
  config path          Print config file location
  config validate      Check config validity
  init                 Interactive setup wizard
  init --yes           Accept all defaults
  package init <name>  Scaffold a new marketplace package
  package validate [p] Validate a marketplace package
  marketplace <sub>    Install, update and remove packages, and manage their sources
                       (install|update|uninstall|installed|outdated|add|remove|list|refresh|validate)
  install <name>       Shorthand for marketplace install (requires running server)
  uninstall <name>     Shorthand for marketplace uninstall
  update [<name>]      Shorthand for marketplace update (check; --apply to install)
  cache <sub>          Inspect the marketplace cache (list|prune|clear)
  browser <sub>        Inspect older saved sign-ins (status|forget)
  agent <sub>          Manage agents (list|show|create|update|permissions) — add --json for machine output
  permissions <sub>    See and change what agents may do (list|set|reset|history)
  program list         List your programs: your API keys and what each may do
  ask <agent> [words]  Send to an agent and print its reply (--key keeps a conversation)
  ask --attach <run>   Follow a run you started
  run <show|stop> <r>  Read or stop a run that ask started
  task <sub>           Manage scheduled tasks (list|create|trigger|runs)
  room export <room>   Save a channel or DM's history as a file (--out|--force)
  page <sub>           Publish and manage pages (preview|publish|update|list|show|take-down)
  activity             Show the activity feed (--actor|--category|--type|--limit)
  connections <sub>    Use scoped connector access (list|schema|call|usage|request|status)
  capabilities         List capabilities you can invoke by id (--json for raw catalog)
  call <capability-id> Invoke any capability by id (--input <json>; prints JSON)
  debug <subject>      Read live state: dispatches|refusals|projectors|session|room|trace
  version --check      Show server + latest version (falls back to local cache)
  harness sync         Project agent files across harnesses (--check|--fix)
  auth enable          Create the owner account and require login
  auth reset-password  Reset the owner account's password
  cloud login          Link this instance to a DorkOS account
  cloud logout         Unlink this instance from its DorkOS account
  cloud status         Show the linked account, or 'not linked'
  telemetry status     Show what anonymous data DorkOS sends, and env overrides
  telemetry enable     Turn on telemetry channels (all, or --channel <c>)
  telemetry disable    Turn off telemetry channels (all, or --channel <c>)
  doctor               Check your setup and report problems in plain words
                       (--deep also checks a running DorkOS; --json for raw output)
  feedback             Report a bug or request a feature on GitHub
  cleanup              Remove DorkOS data (asks before each step)

Options:
  -p, --port <port>      Port to listen on (default: ${DEFAULT_PORT})
  -t, --tunnel           Enable ngrok tunnel
  -d, --dir <path>       Working directory (default: current directory)
  -b, --boundary <path>  Directory boundary (default: home directory)
      --tasks              Turn scheduled tasks on
      --no-tasks           Turn scheduled tasks off
      --no-open            Don't open browser on startup
      --debug-trace        Write a local trace file for bug reports (never sent anywhere)
  -l, --log-level <level>  Log level (fatal|error|warn|info|debug|trace)
      --post-install-check  Verify installation and exit
      --ref <ref>          Install tag from dorkos.ai; kept on this computer (see dorkos.ai/telemetry)
  -h, --help             Show this help message
  -v, --version          Show version number

Environment:
  NGROK_AUTHTOKEN    ngrok auth token (required for --tunnel)
  TUNNEL_AUTH        HTTP basic auth for tunnel (user:pass)
  TUNNEL_DOMAIN      Custom ngrok domain

Config file: ~/.dork/config.json

Examples:
  dorkos
  dorkos --tunnel
  dorkos --port 8080 --dir ~/projects/myapp
  dorkos config set server.port 8080
  dorkos init
`);
  process.exit(0);
}

if (values.version) {
  console.log(__CLI_VERSION__);
  process.exit(0);
}

if (values['post-install-check']) {
  const claudeFound = await checkClaude();
  // A missing core-extensions/ dir means the package itself was built or
  // packed incorrectly (DOR-245) — unlike a missing Claude Code CLI, this
  // is never something the user can fix, so it always fails the check.
  const coreExtensionsFound = checkCoreExtensions();
  // Files existing is necessary but not sufficient: server-capable extensions
  // (marketplace is defaultEnabled) must actually COMPILE via the esbuild JS
  // API at runtime. DOR-256 shipped a bundle where esbuild was inlined and
  // could not spawn its native binary, so every such extension silently failed
  // to compile. Prove compilation works, not just that the source is present.
  const extensionsCompile = await checkExtensionCompilation();
  console.log(`dorkos ${__CLI_VERSION__}`);
  if (!coreExtensionsFound) {
    console.log('Installation incomplete — bundled core extensions are missing.');
  }
  if (coreExtensionsFound && !extensionsCompile) {
    console.log('Installation incomplete — extensions cannot be compiled (esbuild unavailable).');
  }
  if (!claudeFound) {
    console.log('Installation incomplete — Claude Code CLI is missing.');
  }
  if (!coreExtensionsFound || !extensionsCompile || !claudeFound) {
    process.exit(1);
  }
  console.log('Installation verified.');
  process.exit(0);
}

// DORK_HOME is resolved once above, before the `auth` interception.

// Handle cleanup before creating directories — cleanup should see existing state, not dirs we just created
const subcommand = positionals[0];

if (subcommand === 'cleanup') {
  const { runCleanup } = await import('./cleanup-command.js');
  await runCleanup({ dorkHome: DORK_HOME });
  process.exit(process.exitCode ?? 0);
}

// Ensure the data directory exists for all other commands.
//
// Best-effort, because this runs before the command is even chosen and NOT every
// command needs to write. A data directory DorkOS cannot write to — a root-owned
// `~/.dork` volume is the ordinary shape of it in the Docker deployment — used to
// end `dorkos config get` in a raw `EACCES` stack out of `node:fs`, which is
// precisely the command somebody runs BECAUSE their install is broken. Reads only
// need the file to be readable, so they carry on; a command that genuinely needs
// to write fails on its own, after this line has said what the operating system
// refused. (Introduced 2026-07-29 in #606, found by the DOR-1247 review.)
//
// `logs/` is deliberately NOT created here any more. `initLogger` creates it, and
// only the two callers that are about to write a line reach that: the server at
// boot, and `dorkos config set` through `openAuditLog`. Creating it eagerly meant
// `dorkos config path` left a directory behind on a machine that had never run
// DorkOS.
try {
  fs.mkdirSync(DORK_HOME, { recursive: true });
} catch (err) {
  const reason = err instanceof Error ? err.message : String(err);
  console.error(`⚠  DorkOS could not set up ${DORK_HOME}: ${reason}`);
  console.error(
    '   Commands that only read, like `dorkos config get`, still work. Anything that saves will not.'
  );
}
// eslint-disable-next-line no-restricted-syntax -- hands the data folder to the modules this command loads, which read process.env
process.env.DORK_HOME = DORK_HOME;

/**
 * Open the config store, or stop with a message a person can act on.
 *
 * When DorkOS will not use the config file — the operating system refused to
 * read it, or one of DorkOS's own migrations failed — the manager raises a
 * `ConfigBootError` rather than replacing it, and that error's message is
 * written for exactly this moment. Printing it on its own beats letting it
 * escape as an uncaught exception, where the same text arrives wrapped in a
 * stack trace.
 *
 * @returns The initialized config manager.
 */
async function openConfigStore() {
  const { initConfigManager, ConfigBootError } =
    await import('../server/services/core/config-manager.js');
  try {
    return initConfigManager(DORK_HOME);
  } catch (err) {
    if (!(err instanceof ConfigBootError)) throw err;
    // The server is bundled in at build time, so its module has no types here
    // and `instanceof` against it narrows nothing. The check above is still the
    // real one; this cast only tells the compiler what it proved.
    console.error(`\n${(err as Error).message}\n`);
    process.exit(1);
  }
}

/** The writer the settings commands change the config and leave their records through. */
async function configWriterFor(store: Awaited<ReturnType<typeof openConfigStore>>) {
  const { createServerConfigWriter } = await import('./config-write.js');
  const level = (store.getDot('logging.level') as string | null) ?? 'info';
  return createServerConfigWriter(DORK_HOME, LOG_LEVEL_MAP[level] ?? 3);
}

if (subcommand === 'config') {
  const cfgMgr = await openConfigStore();
  const { handleConfigCommand } = await import('./config-commands.js');
  // The writer carries the data directory and the log level, so a WRITE can open
  // the audit log and a read never touches it (DOR-1247: opening it for every
  // subcommand made `dorkos config get` die on a data directory it could not
  // write to — the command a person runs when their install is already broken).
  await handleConfigCommand(cfgMgr, positionals.slice(1), await configWriterFor(cfgMgr));
  process.exit(0);
}

if (subcommand === 'init') {
  const cfgMgr = await openConfigStore();
  const { runInitWizard } = await import('./init-wizard.js');
  // No `!` needed: `yes` declares `default: false`, so it is always a boolean.
  const writer = await configWriterFor(cfgMgr);
  await runInitWizard({ yes: values.yes, dorkHome: DORK_HOME, store: cfgMgr, writer });
  process.exit(0);
}

// Initialize config manager for precedence merge
const cfgMgr = await openConfigStore();

if (cfgMgr.isFirstRun) {
  console.log(`Created config at ${cfgMgr.path}`);
}

// Precedence: CLI flags > env vars > config.json > defaults
const cliPort = values.port;
// Every `process.env` write below hands a setting to the server this process
// imports, which reads process.env; a raw read after a write sees the CLI's value.
if (cliPort) {
  // eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
  process.env.DORKOS_PORT = cliPort;
} else if (!env.DORKOS_PORT) {
  const configPort = cfgMgr.getDot('server.port');
  // eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
  process.env.DORKOS_PORT = configPort ? String(configPort) : String(DEFAULT_PORT);
}

// eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
process.env.NODE_ENV = 'production';
// eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
process.env.CLIENT_DIST_PATH = path.join(__dirname, '../client');

// Tunnel: CLI flag > env var > config. The saved `tunnel.enabled` is NOT copied
// into the environment: the server reads it itself, below a saved DorkOS remote
// access choice, and an env var would wrongly outrank that (DOR-2086).
// eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
if (values.tunnel) process.env.TUNNEL_ENABLED = 'true';

// Tunnel config values as fallback (config < env)
const tunnelAuthtoken = cfgMgr.getDot('tunnel.authtoken') as string | null;
if (tunnelAuthtoken && !env.NGROK_AUTHTOKEN) {
  // eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
  process.env.NGROK_AUTHTOKEN = tunnelAuthtoken;
}
const tunnelAuth = cfgMgr.getDot('tunnel.auth') as string | null;
// eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
if (tunnelAuth && !env.TUNNEL_AUTH) process.env.TUNNEL_AUTH = tunnelAuth;
const tunnelDomain = cfgMgr.getDot('tunnel.domain') as string | null;
if (tunnelDomain && !env.TUNNEL_DOMAIN) {
  // eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
  process.env.TUNNEL_DOMAIN = tunnelDomain;
}

// Tasks scheduler: only an explicit `--tasks` / `--no-tasks` sets the variable.
// The server reads `scheduler.enabled` itself and lets DORKOS_TASKS_ENABLED
// overrule it only when the variable is present. Copying the setting into it
// made every CLI install look env-locked, so the Scheduled runs switch in
// Settings could never act (DOR-2516, the same bug DOR-2507 fixed for relay).
if (values.tasks !== undefined) {
  // eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
  process.env.DORKOS_TASKS_ENABLED = values.tasks ? 'true' : 'false';
}

// Debug tracing: CLI flag > env var (no config key — a purely local, explicit
// opt-in per invocation; it writes a local trace file and never phones home, so
// it is disjoint from the anonymous-telemetry consent). `--debug-trace` sets the
// server env flag; DORKOS_OTEL_DEBUG passed in the environment also works.
if (values['debug-trace']) {
  // eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
  process.env.DORKOS_OTEL_DEBUG = 'true';
}

// Browser open: CLI flag > env var > config > default (true)
// node:util parseArgs treats --no-open as open=false, --open as open=true
let shouldOpenBrowser = true;
if (values.open !== undefined) {
  shouldOpenBrowser = Boolean(values.open);
} else if (env.DORKOS_OPEN !== undefined) {
  shouldOpenBrowser = env.DORKOS_OPEN !== 'false' && env.DORKOS_OPEN !== '0';
} else {
  const configOpen = cfgMgr.getDot('server.open');
  if (configOpen !== undefined && configOpen !== null) {
    shouldOpenBrowser = Boolean(configOpen);
  }
}

// Relay: nothing to do here. The server reads `relay.enabled` itself and lets
// DORKOS_RELAY_ENABLED overrule it only when the person set that variable.
// Copying the setting into the variable made every CLI install look
// env-locked, so the Settings switch and "Turn on chat apps" could never act.

// Working directory: CLI flag > env var > config > cwd
const cliDir = values.dir;
if (cliDir) {
  // eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
  process.env.DORKOS_DEFAULT_CWD = path.resolve(cliDir);
} else if (!env.DORKOS_DEFAULT_CWD) {
  const configCwd = cfgMgr.getDot('server.cwd') as string | null;
  // eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
  process.env.DORKOS_DEFAULT_CWD = configCwd ? path.resolve(configCwd) : process.cwd();
}

// Boundary: CLI flag > env var > config > os.homedir()
const cliBoundary = values.boundary;
if (cliBoundary) {
  // eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
  process.env.DORKOS_BOUNDARY = path.resolve(cliBoundary);
} else if (!env.DORKOS_BOUNDARY) {
  const configBoundary = cfgMgr.getDot('server.boundary') as string | null;
  if (configBoundary) {
    // eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
    process.env.DORKOS_BOUNDARY = path.resolve(configBoundary);
  }
  // If still not set, server will default to os.homedir() in initBoundary()
}

// Notice when the boundary is not simply home-or-below. `classifyBoundary`
// distinguishes a boundary that sits *above* home (grants system dirs — a real
// warning) from one that is merely outside home, like the documented
// `/workspace` Docker mount (scoped access — informational, not alarming).
// eslint-disable-next-line no-restricted-syntax -- the value the CLI just settled above, not the shell's
const boundaryVal = startupBoundary(process.env.DORKOS_BOUNDARY);
const home = os.homedir();
if (boundaryVal) {
  const notice = classifyBoundary(boundaryVal, home);
  if (notice?.level === 'warn') console.warn(notice.message);
  else if (notice?.level === 'info') console.info(notice.message);
}

// Validate default CWD is within boundary
const effectiveBoundary = boundaryVal || home;
// eslint-disable-next-line no-restricted-syntax -- the value the CLI just settled above, not the shell's
const resolvedDir = process.env.DORKOS_DEFAULT_CWD!;
if (!startupCwdFits(resolvedDir, home, boundaryVal)) {
  console.warn(
    `[Warning] Default CWD "${resolvedDir}" is outside boundary "${effectiveBoundary}". ` +
      `Falling back to boundary root.`
  );
  // eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
  process.env.DORKOS_DEFAULT_CWD = effectiveBoundary;
}

// The project .env (lib/project-env.ts): only its allowed settings, held in memory
// and handed to the server; no project value enters process.env.
// eslint-disable-next-line no-restricted-syntax -- the value the CLI just settled above, not the shell's
const projectSettings = loadProjectEnv(process.env.DORKOS_DEFAULT_CWD!, console.warn);

// Log level: CLI flag > env var > project .env > config > default
const logLevelName =
  values['log-level'] ||
  env.LOG_LEVEL ||
  projectSettings.LOG_LEVEL ||
  (cfgMgr.getDot('logging.level') as string | null) ||
  (env.NODE_ENV === 'production' ? 'info' : 'debug');
// eslint-disable-next-line no-restricted-syntax -- hands the setting to the in-process server
process.env.DORKOS_LOG_LEVEL = String(LOG_LEVEL_MAP[logLevelName] ?? 3);

// Hand off error handling to the server, which installs its own reporter and
// process handlers once imported — avoids double-reporting on the cockpit path.
uninstallCliErrorHandlers?.();

// Start the server — wrap import to catch dependency and startup errors.
// The module itself is the handle on the running server: `../server/index.js`
// is the one specifier the CLI bundle leaves external, so what it exports is
// live state from the process the server is running in (see below).
// Only this bootstrap establishes the current distribution for agent CLI fallback.
// It also says which kind of DorkOS this is, so agents' update steps fit it.
// eslint-disable-next-line no-restricted-syntax -- writes the launch details the in-process server reads
stampCliLaunch(process.env, fileURLToPath(import.meta.url), __CLI_VERSION__);
// Prints the data update the first start after an upgrade runs, if there is one.
installDataUpdateProgress();
let server: typeof import('../server/index.js');
try {
  // A watchdog thread retries a load that hangs (startup freeze, item 66).
  server = await loadServerWatched(() => import('../server/index.js'), { dorkHome: DORK_HOME });
} catch (err) {
  // The server never finished importing, so its reporter never initialized —
  // report the startup failure from the CLI side (no-op unless opted in). This
  // is a fatal path, so bounded-await the send before exiting.
  await flushCliError(cliErrorReporter, err);
  const diag = diagnoseStartupError(err);
  console.error(formatDiagnostic(diag));
  process.exit(1);
}

// Everything below waits for the server to listen, so a data update's progress
// lines come first and the banner never claims a failed start is up. A failed
// start never gets past this: the server prints why and exits (`serverListening`).
const listening = server.serverListening;
await new Promise<void>((resolve) => void listening.then(resolve, () => {}));
// eslint-disable-next-line no-restricted-syntax -- the port the CLI settled above, not the shell's
const port = process.env.DORKOS_PORT || String(DEFAULT_PORT);
const localUrl = `http://localhost:${port}`;
printStartupBanner(__CLI_VERSION__, localUrl, port);

// Warn about a missing Claude Code without waiting: a cold `--version` held the port ~8 s.
void checkClaude();

// Report the tunnel address, now and whenever it changes.
//
// The manager comes off the server module rather than being imported from
// `../server/services/core/tunnel-manager.js`, and that is the whole of the
// DOR-1745 fix: only `../server/index.js` survives bundling as a real import of
// the running server, so the direct specifier gave the CLI a private,
// never-started second `TunnelManager` and the address never printed.
attachTunnelPrintout(server.tunnelManager);

// Say which globally installed packages are held back from every session
// because nobody approved them as they are (DOR-2306). A headless server has
// no browser to show the approval card in, so the terminal says it and names
// the command that decides it.
void import('./commands/marketplace-held-back.js').then(({ printHeldBackNotice }) =>
  printHeldBackNotice()
);

// Open browser automatically (skipped in non-TTY or when --no-open)
if (shouldOpenBrowser && process.stdin.isTTY) {
  openInBrowser(localUrl);
}

// Non-blocking update check (fire-and-forget)
checkForUpdate(__CLI_VERSION__, projectSettings)
  .then((latestVersion) => {
    if (latestVersion) {
      const msg = `Update available: ${__CLI_VERSION__} → ${latestVersion}`;
      const cmd = 'Run npm install -g dorkos@latest to update';
      const width = Math.max(msg.length, cmd.length) + 6;
      const pad = (s: string) => `│   ${s}${' '.repeat(width - s.length - 6)}   │`;
      console.log('');
      console.log(`┌${'─'.repeat(width - 2)}┐`);
      console.log(pad(msg));
      console.log(pad(cmd));
      console.log(`└${'─'.repeat(width - 2)}┘`);
      console.log('');
    }
  })
  .catch(() => {
    // Silently ignore — never interrupt server
  })
  // Once-only newsletter tip, after the update box so output never interleaves.
  .finally(() => {
    void maybeShowNewsletterTip();
  });
