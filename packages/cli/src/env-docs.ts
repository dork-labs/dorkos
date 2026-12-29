/**
 * What each variable the DorkOS CLI reads is for (DOR-5716). Typed against
 * {@link cliEnvSchema}, so a new variable without a line here fails the typecheck.
 *
 * A few names the CLI reads only to pass on to the tools that set up a space,
 * and that no list in `@dorkos/shared/project-environment` places yet,
 * sit apart in {@link cliPassedOnEnvShape}, so the project `.env` census
 * (`lib/__tests__/project-env-census.test.ts`) keeps to the schema.
 *
 * @module env-docs
 */
import { z } from 'zod';
import type { EnvDocs } from '@dorkos/shared/env-declaration';
import type { cliEnvSchema } from './env.js';

/** One line per CLI env variable, in schema order: what it changes, and whether its value is a secret. */
export const cliEnvDocs = {
  NODE_ENV: {
    description: 'Whether the CLI runs in development, production or test mode.',
    secret: false,
  },
  DORK_HOME: { description: 'Folder where DorkOS keeps its data.', secret: false },
  LOG_LEVEL: {
    description: 'How much DorkOS logs, by level name. A command flag wins over it.',
    secret: false,
  },
  PATH: {
    description:
      'Where programs are found, set by the system. Used to find Chrome and the tools that set up a space.',
    secret: false,
  },
  HOME: {
    description: "The user's home folder, passed on to the tools that set up a space.",
    secret: false,
  },
  USERPROFILE: {
    description: "The Windows user's home folder, passed on to the tools that set up a space.",
    secret: false,
  },
  APPDATA: {
    description: 'The Windows app settings folder, passed on to the tools that set up a space.',
    secret: false,
  },
  XDG_CONFIG_HOME: {
    description: 'The Linux settings folder, passed on to the tools that set up a space.',
    secret: false,
  },
  FLY_CONFIG_DIR: {
    description: "Where Fly's command line tool keeps its settings, passed on to it during setup.",
    secret: false,
  },
  GH_CONFIG_DIR: {
    description:
      "Where GitHub's command line tool keeps its settings, passed on to it during setup.",
    secret: false,
  },
  LOCALAPPDATA: {
    description: 'The Windows local app folder, set by the system, where Chrome is looked for.',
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
  DORKOS_CLOUD_URL: {
    description:
      'Address of DorkOS Cloud. The agent browser keeps its sign-ins out of saved logins.',
    secret: false,
  },
  DORKOS_CLOUD_API_URL: {
    description:
      "Address of DorkOS Cloud's service for credits and usage. The agent browser keeps its sign-ins out of saved logins.",
    secret: false,
  },
  DORKOS_PORT: {
    description:
      'Port the server listens on, and the port CLI commands call. A command flag wins over it.',
    secret: false,
  },
  DORKOS_OPEN: {
    description:
      'Set to false or 0 so starting DorkOS does not open a browser. A command flag wins over it.',
    secret: false,
  },
  DORKOS_DEFAULT_CWD: {
    description:
      'Folder that agents start in when nothing else names one. A command flag wins over it.',
    secret: false,
  },
  DORKOS_BOUNDARY: {
    description:
      'Folder that limits which files DorkOS and its agents may reach. A command flag wins over it.',
    secret: false,
  },
  DORKOS_LOG_LEVEL: {
    description: 'How much DorkOS logs, as a number from 0 (least) to 5 (most).',
    secret: false,
  },
  DORKOS_DISTRIBUTION: {
    description:
      'Which kind of DorkOS this is. Only docker is kept; the CLI works out the rest itself.',
    secret: false,
  },
  DORKOS_STARTUP_RETRY_OF: {
    description: 'Set by DorkOS when it restarts a start that hung. Removed once read.',
    secret: false,
  },
  NGROK_AUTHTOKEN: {
    description: 'Your ngrok token, used to open the tunnel. Wins over the saved one.',
    secret: true,
  },
  TUNNEL_AUTH: {
    description: 'User name and password that visitors must give to use your ngrok tunnel.',
    secret: true,
  },
  TUNNEL_DOMAIN: {
    description: 'Your own domain name for the ngrok tunnel. Wins over the saved one.',
    secret: false,
  },
  BETTER_AUTH_SECRET: {
    description: 'Secret that signs logins. The CLI only checks whether it is set.',
    secret: true,
  },
  DORKOS_API_URL: {
    description:
      'Set by DorkOS for an agent: the local server that started its turn, which CLI commands call unless DORKOS_PORT names another.',
    secret: false,
  },
  DORKOS_API_KEY: {
    description:
      "A program's key, sent with each CLI call to the server. Wins over the saved key file.",
    secret: true,
  },
  DORKOS_AGENT_TOKEN: {
    description: 'Set by DorkOS for an agent: says which agent a CLI command comes from.',
    secret: true,
  },
  DORKOS_SESSION_ID: {
    description:
      "Set by DorkOS in an agent's shell: the chat its turn runs in. Settings changes made there are the agent's.",
    secret: false,
  },
  DO_NOT_TRACK: {
    description: 'The common do-not-track switch. When on, DorkOS sends no telemetry at all.',
    secret: false,
  },
  DORKOS_TELEMETRY_DISABLED: {
    description: 'Turns off every kind of telemetry, whatever the settings say.',
    secret: false,
  },
  DORKOS_TELEMETRY_DEBUG: {
    description: 'Prints each telemetry report instead of sending it.',
    secret: false,
  },
  DORKOS_TELEMETRY_SINK: {
    description:
      'Where telemetry goes. Crash reports from the CLI are sent only when it names DorkOS or is unset.',
    secret: false,
  },
  DORKOS_UPDATE_CHECK_DISABLED: {
    description: 'Stops the CLI from checking for a newer version of DorkOS.',
    secret: false,
  },
  DORKOS_NO_NEWSLETTER_TIP: {
    description: 'Hides the one-time newsletter tip printed when DorkOS starts.',
    secret: false,
  },
  EDITOR: {
    description: 'The text editor that opens the config file.',
    secret: false,
  },
  NO_COLOR: {
    description: 'The common no-color switch. When set, links in the terminal print as plain text.',
    secret: false,
  },
  TERM: {
    description: 'The kind of terminal, set by the system. A dumb terminal gets plain-text links.',
    secret: false,
  },
  INVOCATION_ID: {
    description:
      'Set by systemd for each service it starts. On a computer too old for DorkOS, the service then stops once instead of restarting forever.',
    secret: false,
  },
} as const satisfies EnvDocs<typeof cliEnvSchema.shape>;

/**
 * Names the CLI reads from the launching shell only to pass them on to the
 * tools that set up a space (`fly`, `neonctl`, `gh`). Read raw in `cli.ts`;
 * declared here so the CLI's list holds every name it reads.
 */
export const cliPassedOnEnvShape = {
  SystemRoot: z.string().optional(),
  WINDIR: z.string().optional(),
  XDG_RUNTIME_DIR: z.string().optional(),
  WAYLAND_DISPLAY: z.string().optional(),
  FLY_ACCESS_TOKEN: z.string().optional(),
  FLY_API_TOKEN: z.string().optional(),
  NEON_API_KEY: z.string().optional(),
};

/** One line per name in {@link cliPassedOnEnvShape}. */
export const cliPassedOnEnvDocs = {
  SystemRoot: {
    description:
      'The Windows system folder, set by the system, passed on to the tools that set up a space.',
    secret: false,
  },
  WINDIR: {
    description:
      'The Windows folder, set by the system, passed on to the tools that set up a space.',
    secret: false,
  },
  XDG_RUNTIME_DIR: {
    description:
      'The Linux run-time folder, set by the system. Setup checks it to find the Wayland clipboard.',
    secret: false,
  },
  WAYLAND_DISPLAY: {
    description:
      'The Linux Wayland screen, set by the system. Setup checks it to find the Wayland clipboard.',
    secret: false,
  },
  FLY_ACCESS_TOKEN: {
    description:
      'A Fly token. When set, setup signs in to Fly with it instead of your saved Fly sign-in.',
    secret: true,
  },
  FLY_API_TOKEN: {
    description:
      'A Fly token, used when FLY_ACCESS_TOKEN is unset, instead of your saved Fly sign-in.',
    secret: true,
  },
  NEON_API_KEY: {
    description:
      'A Neon key. When set, setup signs in to Neon with it instead of your saved Neon sign-in.',
    secret: true,
  },
} as const satisfies EnvDocs<typeof cliPassedOnEnvShape>;
