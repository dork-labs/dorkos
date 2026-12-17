/**
 * What each variable the DorkOS server reads is for (DOR-5718). Typed against
 * {@link serverEnvSchema}, so a new variable without a line here fails the typecheck.
 * The server image's `env-names.json` is built from this map.
 *
 * A few names are read straight from `process.env` on purpose, by modules the CLI
 * bundles too, or late, after boot. {@link serverRawEnvShape} declares them, so the
 * image's list is complete; `__tests__/env-names.test.ts` fails on a raw read of a
 * name declared nowhere.
 *
 * @module env-docs
 */
import { z } from 'zod';
import type { EnvDocs, EnvNamePrefix, EnvVarDoc } from '@dorkos/shared/env-declaration';
import type { serverEnvSchema } from './env.js';
import {
  BASELINE_ENV_NAMES,
  CUSTOM_CLAUDE_MODES,
  RUNTIME_ENV_PROFILES,
} from './services/runtimes/shared/runtime-environment-catalog.js';

/** One line per server env variable: what it changes, and whether its value is a secret. */
export const serverEnvDocs = {
  HOME: {
    description: "The user's home folder, used to find the files other programs keep there.",
    secret: false,
  },
  GITHUB_TOKEN: {
    description: 'GitHub token used to download agent templates from GitHub.',
    secret: true,
  },
  NODE_ENV: {
    description: 'Whether the server runs in development, production or test mode.',
    secret: false,
  },
  DORKOS_PORT: { description: 'Port the server listens on.', secret: false },
  DORKOS_HOST: {
    description:
      'Network address the server listens on. When set, the network access switch in Settings stands down.',
    secret: false,
  },
  DORKOS_DEFAULT_CWD: {
    description: 'Folder that agents start in when nothing else names one.',
    secret: false,
  },
  DORKOS_BOUNDARY: {
    description: 'Folder that limits which files DorkOS and its agents may reach.',
    secret: false,
  },
  DORKOS_LOG_LEVEL: {
    description: 'How much the server logs, as a number from 0 (least) to 5 (most).',
    secret: false,
  },
  DORKOS_PREVIEW_PORT_RANGE: {
    description:
      'Range of ports, written from-to, that dev-server previews may use, so they can be forwarded from Docker or SSH.',
    secret: false,
  },
  DORK_HOME: { description: 'Folder where DorkOS keeps its data.', secret: false },
  DORKOS_VERSION_OVERRIDE: {
    description: 'Makes the server report this version instead of its own.',
    secret: false,
  },
  CLIENT_DIST_PATH: {
    description: 'Folder holding the built web app the server hands to browsers.',
    secret: false,
  },
  MCP_API_KEY: {
    description: "Key that outside tools must present to use DorkOS's MCP server.",
    secret: true,
  },
  DO_NOT_TRACK: {
    description: 'The common do-not-track switch. When on, DorkOS sends no telemetry at all.',
    secret: false,
  },
  DORKOS_TELEMETRY_DISABLED: {
    description: 'Turns off every kind of telemetry, whatever the settings say.',
    secret: false,
  },
  LC_ALL: {
    description: "The system's locale, one hint at which region this server is in.",
    secret: false,
  },
  LC_MESSAGES: {
    description: "The system's message language, one hint at which region this server is in.",
    secret: false,
  },
  LANG: {
    description: "The system's language, one hint at which region this server is in.",
    secret: false,
  },
  DORKOS_SYSTEM_LOCALE: {
    description:
      "The computer's locale, passed in by the desktop app, read after the usual locale variables.",
    secret: false,
  },
  DORKOS_UPDATE_CHECK_DISABLED: {
    description: 'Stops the server from checking for a newer version of DorkOS.',
    secret: false,
  },
  DORKOS_TELEMETRY_DEBUG: {
    description: 'Prints each telemetry report to the log instead of sending it.',
    secret: false,
  },
  DORKOS_TELEMETRY_SINK: {
    description: 'Where telemetry goes: to DorkOS, to your own PostHog, or nowhere.',
    secret: false,
  },
  DORKOS_POSTHOG_HOST: {
    description: 'Address of your own PostHog, when telemetry is sent there.',
    secret: false,
  },
  DORKOS_POSTHOG_KEY: {
    description: 'Project key for your own PostHog, when telemetry is sent there.',
    secret: true,
  },
  DORKOS_TELEMETRY_DEFAULT: {
    description:
      "Set to off so telemetry waits for a person's own yes, instead of this build's usual choice.",
    secret: false,
  },
  DORKOS_APPROVAL_TTL_MS: {
    description:
      'How long a request for approval stays open, in ms. It can only shorten the usual time, never lengthen it.',
    secret: false,
  },
  DORKOS_A2A_ENABLED: {
    description: 'Turns on the A2A gateway, so agents on other systems can reach your agents.',
    secret: false,
  },
  DORKOS_MARK_STRANGER_TURNS: {
    description:
      'Marks turns started by someone other than the owner, so risky actions need a yes. Set to false to stop.',
    secret: false,
  },
  DORKOS_YOUR_BROWSER_ENABLED: {
    description: 'Turns on finding and using your own browser.',
    secret: false,
  },
  DORKOS_AGENT_BROWSER_STREAM: {
    description: "Lets the owner watch an agent's browser page live on this computer.",
    secret: false,
  },
  DORKOS_AGENT_BROWSER_INPUT: {
    description: "Lets the owner click and type in an agent's browser page while watching it.",
    secret: false,
  },
  DORKOS_OFFICIAL_SPACE_URL: {
    description:
      'Link to the official DorkOS space, overruling the setting. Empty turns the official space off.',
    secret: false,
  },
  DORKOS_PUBLIC_URL: {
    description:
      'Public address of this server shown on agent cards, for when it sits behind a proxy or tunnel.',
    secret: false,
  },
  DORKOS_A2A_RPC_RATE_LIMIT: {
    description: 'Most A2A requests one address may make per minute.',
    secret: false,
  },
  DORKOS_A2A_CARD_RATE_LIMIT: {
    description: 'Most agent card lookups one address may make per minute.',
    secret: false,
  },
  DORKOS_AUTH_SIGNIN_RATE_LIMIT: {
    description: 'Most sign-in and sign-up tries one address may make in each time window.',
    secret: false,
  },
  DORKOS_TASKS_ENABLED: { description: 'Turns on the Tasks feature.', secret: false },
  DORKOS_RELAY_ENABLED: {
    description: 'Turns Relay on or off, overruling the setting. Unset lets the setting decide.',
    secret: false,
  },
  DORKOS_OTEL_DEBUG: {
    description:
      'Records debug traces to a local file in the data folder. Nothing is sent anywhere.',
    secret: false,
  },
  OTEL_EXPORTER_OTLP_ENDPOINT: {
    description:
      'Address of your own tracing service. When set, the server sends its traces there.',
    // A plain URL, so it can carry a user name and password.
    secret: true,
  },
  OTEL_SERVICE_NAME: {
    description: 'Name the server uses for itself in traces.',
    secret: false,
  },
  OTEL_SDK_DISABLED: {
    description: 'Turns off all tracing, overruling every other tracing setting.',
    secret: false,
  },
  DORKOS_CLASSIFIER_CONTEXT: {
    description:
      "Set to off to stop telling Claude Code's safety check which DorkOS checks a tool call already passed.",
    secret: false,
  },
  DORKOS_ALLOW_INSECURE_BIND: {
    description:
      'Lets the server listen on a network address without a login. Only for containers that guard their own network.',
    secret: false,
  },
  DORKOS_SERVER_ROLE: {
    description:
      "What this server is: a person's own computer, a DorkOS in the cloud, or an agent computer.",
    secret: false,
  },
  DORKOS_HUB_INSTANCE_KEY: {
    description:
      'Key a DorkOS in the cloud uses to fetch who it belongs to. Required for that role, and removed once read.',
    secret: true,
  },
  DORKOS_TRUSTED_HOSTS: {
    description:
      'Extra host names, comma-separated, that the server accepts when login is off, for use behind a proxy.',
    secret: false,
  },
  DORKOS_TRUST_PROXY: {
    description:
      'Trusts the forwarded-for header to tell callers apart for rate limits. Only behind a proxy you control.',
    secret: false,
  },
  DORKOS_TLS_PORT: {
    description:
      "Port for DorkOS's own https listener, which starts only when the port, certificate and key are all set.",
    secret: false,
  },
  DORKOS_TLS_CERT: {
    description: "Path to the certificate file for DorkOS's own https listener.",
    secret: false,
  },
  DORKOS_TLS_KEY: {
    description: "Path to the private key file for DorkOS's own https listener.",
    secret: false,
  },
  DORKOS_TLS_HOST: {
    description: "Network address DorkOS's own https listener listens on.",
    secret: false,
  },
  DORKOS_OLLAMA_URL: {
    description: "Address of this computer's Ollama. It must point at this computer.",
    secret: false,
  },
  DORKOS_MANAGED_BY: {
    description:
      'Names the program that runs this server, so restart and reset refuse when only it can bring the server back.',
    secret: false,
  },
  DORKOS_DISTRIBUTION: {
    description:
      'Which kind of DorkOS this is, such as the desktop app, npm, Homebrew, Docker or a repo checkout.',
    secret: false,
  },
  DORKOS_DESKTOP_VERSION: {
    description: "The desktop app's version, so a server that drifted from its app can say so.",
    secret: false,
  },
  DORKOS_SKIP_INSTANCE_LOCK: {
    description:
      'Lets a second server use the same data folder by skipping the lock that stops it.',
    secret: false,
  },
  DORKOS_SEARCH_NO_EXTERNAL_HISTORY: {
    description:
      "Makes message search cover only this server's data folder, not other programs' chat history.",
    secret: false,
  },
  DORKOS_NO_ROOM_INTRODUCTIONS: {
    description: 'Stops agents from introducing themselves when they join a room.',
    secret: false,
  },
  DORKOS_ACTIVITY_RETENTION_DAYS: {
    description: 'How many days the activity feed keeps entries, overruling the setting.',
    secret: false,
  },
  DORKOS_TEST_RUNTIME: {
    description: 'Test mode: uses a fake agent runtime instead of Claude Code.',
    secret: false,
  },
  DORKOS_TEST_MIGRATION_STOP_AFTER_STEP: {
    description:
      'Test mode only: stops the whole process during this step of the data update, to prove nothing is lost.',
    secret: false,
  },
  DORKOS_REPLAY_RECORDING: {
    description: 'Test mode only: recorded demo file to play back, relative to the data folder.',
    secret: false,
  },
  DORKOS_TEST_RUNTIME_SECONDARY: {
    description:
      'Test mode only: adds a second fake runtime, to test screens that show more than one.',
    secret: false,
  },
  DORKOS_TEST_RUNTIME_CLAUDE_ALIAS: {
    description: 'Test mode only: adds a fake runtime that stands in for Claude Code.',
    secret: false,
  },
  DORKOS_TEST_RUNTIME_DOE: {
    description: 'Test mode only: also adds the DorkOS runtime, run against a fake DorkOS Cloud.',
    secret: false,
  },
  DORKOS_TEST_CLOUD_AUTO_APPROVE: {
    description: 'Test mode only: the fake DorkOS Cloud approves a sign-in code by itself.',
    secret: false,
  },
  DORKOS_Q3_DURATION_MS: {
    description: 'Load test only: how long each test turn streams, in ms.',
    secret: false,
  },
  DORKOS_Q3_TICK_MS: {
    description: 'Load test only: the gap between streamed pieces of a test turn, in ms.',
    secret: false,
  },
  DORKOS_Q3_CANARY_MAP: {
    description: 'Load test only: JSON naming the shared files that test turns read and write.',
    secret: false,
  },
  TUNNEL_ENABLED: {
    description:
      'Turns your ngrok tunnel on or off at start, overruling the saved choice. Unset lets the saved choice decide.',
    secret: false,
  },
  TUNNEL_PORT: { description: 'Local port your ngrok tunnel forwards to.', secret: false },
  TUNNEL_AUTH: {
    description: 'User name and password that visitors must give to use your ngrok tunnel.',
    secret: true,
  },
  TUNNEL_DOMAIN: {
    description: 'Your own domain name for the ngrok tunnel.',
    secret: false,
  },
  DORKOS_MANAGED_REMOTE: {
    description: "Turns on DorkOS's managed remote access. Your own ngrok tunnel is not affected.",
    secret: false,
  },
  NGROK_AUTHTOKEN: {
    description: 'Your ngrok token, used to open the tunnel.',
    secret: true,
  },
  DORKOS_CLOUD_URL: {
    description: 'Address of DorkOS Cloud, used to link this computer to an account.',
    secret: false,
  },
  DORKOS_CLOUD_API_URL: {
    description: "Address of DorkOS Cloud's service for credits, balance, usage and plans.",
    secret: false,
  },
  DORKOS_PUBLISH_URL: {
    description:
      'Address of DorkOS Publish, where published pages are kept. Unset, this install cannot publish.',
    secret: false,
  },
  DORKOS_CLOUD_CREDITS: {
    description:
      'Set to off to stop every turn that would run on DorkOS credits. It can never turn credits on.',
    secret: false,
  },
  DORKOS_DOCS_BASE_URL: {
    description: 'Address of the DorkOS docs that agents are told to read.',
    secret: false,
  },
  NANGO_BASE_URL: {
    description: 'Address of your self-hosted Nango, which turns on the Nango connection.',
    // A plain URL, so it can carry a user name and password.
    secret: true,
  },
  NANGO_ENCRYPTION_KEY: {
    description:
      'The key your self-hosted Nango uses to encrypt saved logins. Nango is used only when this is set.',
    secret: true,
  },
} as const satisfies EnvDocs<typeof serverEnvSchema.shape>;

/**
 * Names the server reads straight from `process.env`, outside {@link serverEnvSchema}.
 * A declaration only: nothing parses with it, so how each is read stays as it was.
 */
export const serverRawEnvShape = {
  BETTER_AUTH_SECRET: z.string().optional(),
  DORKOS_CORS_ORIGIN: z.string().optional(),
  DORKOS_CLAUDE_CLI_PATH: z.string().optional(),
  DORKOS_CLI_ENTRYPOINT: z.string().optional(),
  DORKOS_CLI_VERSION: z.string().optional(),
  DORKOS_LOCAL_BROWSER_BRIDGE: z.string().optional(),
  DORKOS_LOCAL_BROWSER_BRIDGE_TOKEN: z.string().optional(),
  VITE_PORT: z.string().optional(),
};

/** One line per name in {@link serverRawEnvShape}. */
export const serverRawEnvDocs = {
  BETTER_AUTH_SECRET: {
    description:
      'Secret that signs login sessions. Unset, DorkOS makes one and keeps it in its data folder.',
    secret: true,
  },
  DORKOS_CORS_ORIGIN: {
    description: 'Extra browser origins, comma-separated, allowed to call the server.',
    secret: false,
  },
  DORKOS_CLAUDE_CLI_PATH: {
    description:
      'Path to the Claude Code program to run, set by the desktop app for the copy it ships.',
    secret: false,
  },
  DORKOS_CLI_ENTRYPOINT: {
    description:
      'Set by the dorkos command for the server it starts, so agents can run that same command.',
    secret: false,
  },
  DORKOS_CLI_VERSION: {
    description:
      'Set by the dorkos command for the server it starts: its own version, checked against the server.',
    secret: false,
  },
  DORKOS_LOCAL_BROWSER_BRIDGE: {
    description:
      "Set by the desktop app: where the server reaches the app's browser bridge. Removed once read.",
    secret: false,
  },
  DORKOS_LOCAL_BROWSER_BRIDGE_TOKEN: {
    description: "Set by the desktop app: the key for the app's browser bridge. Removed once read.",
    secret: true,
  },
  VITE_PORT: {
    description: 'Development only: port of the web dev server, trusted as a browser origin.',
    secret: false,
  },
} as const satisfies EnvDocs<typeof serverRawEnvShape>;

/**
 * Names the operating system or a tool sets, read by the server and in no
 * other list here. Declared so the image's list holds every name it reads.
 */
export const serverPlatformEnvShape = {
  CLAUDE_CODE_SHELL: z.string().optional(),
  CLAUDE_CODE_TMPDIR: z.string().optional(),
  DISPLAY: z.string().optional(),
  PROGRAMFILES: z.string().optional(),
  'PROGRAMFILES(X86)': z.string().optional(),
  RIPGREP_CONFIG_PATH: z.string().optional(),
  WAYLAND_DISPLAY: z.string().optional(),
  XDG_DOWNLOAD_DIR: z.string().optional(),
};

/** One line per name in {@link serverPlatformEnvShape}. */
export const serverPlatformEnvDocs = {
  CLAUDE_CODE_SHELL: { description: 'The shell Claude Code runs commands in.', secret: false },
  CLAUDE_CODE_TMPDIR: { description: "Claude Code's own temp folder.", secret: false },
  DISPLAY: {
    description:
      'The Linux screen, set by the system. Decides whether a visible browser window can open.',
    secret: false,
  },
  PROGRAMFILES: {
    description: 'The Windows programs folder, set by the system, where Chrome is looked for.',
    secret: false,
  },
  'PROGRAMFILES(X86)': {
    description:
      'The Windows 32-bit programs folder, set by the system, where Chrome is looked for.',
    secret: false,
  },
  RIPGREP_CONFIG_PATH: {
    description: "ripgrep's own config file, kept out of file searches so results stay the same.",
    secret: false,
  },
  WAYLAND_DISPLAY: {
    description:
      'The Linux Wayland screen, set by the system. Decides whether a visible browser window can open.',
    secret: false,
  },
  XDG_DOWNLOAD_DIR: { description: 'The downloads folder, set by the system.', secret: false },
} as const satisfies EnvDocs<typeof serverPlatformEnvShape>;

/** A name passed on to a child process whose value is a credential, or can hold one. */
const CREDENTIAL_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSPHRASE|CREDENTIALS|CUSTOM_HEADERS|_PROXY$/i;

/** A declaration for names the server passes on to the runtimes it starts, all with one description. */
function passedOn(names: readonly string[], description: string) {
  const shape: Record<string, z.ZodType> = {};
  const docs: Record<string, EnvVarDoc> = {};
  for (const name of names) {
    shape[name] = z.string().optional();
    docs[name] = { description, secret: CREDENTIAL_NAME.test(name) };
  }
  return { shape, docs };
}

/**
 * Every name the server passes on to the agent runtimes it starts
 * (`runtime-environment-catalog.ts`), one declaration per runtime profile. A name
 * a schema above declares keeps that line; these only fill the gaps.
 */
export const serverPassedOnEnv = [
  passedOn(BASELINE_ENV_NAMES, 'Set by the system. Passed on to the agent runtimes DorkOS starts.'),
  ...Object.entries(RUNTIME_ENV_PROFILES).map(([profile, names]) =>
    passedOn(names, `Passed on to the agent runtime (${profile}) when DorkOS starts it.`)
  ),
  passedOn(CUSTOM_CLAUDE_MODES, 'Picks a custom backend for Claude Code, passed on when allowed.'),
];

/** Name families the server reads by building the name at run time. */
export const serverEnvPrefixes: readonly EnvNamePrefix[] = [
  {
    prefix: 'DORKOS_COMMUNITY_SECRET_',
    secret: true,
    description:
      "Overrides one joined community's saved credential; the rest of the name is the community.",
  },
];
