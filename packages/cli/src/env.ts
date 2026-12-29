import { z } from 'zod';

// Every name the CLI reads, each described in env-docs.ts. A name the CLI only
// writes, to hand a setting to the server it starts (TUNNEL_ENABLED,
// DORKOS_TASKS_ENABLED and the like), is not declared here: those writes stay
// in cli.ts with a reasoned ESLint disable each. A read that must see the live
// process.env (a value the CLI set itself earlier, or one a test sets after
// import) stays raw the same way.
/**
 * Every variable the CLI itself reads; the project `.env` census walks it (`lib/project-env.ts`).
 *
 * @internal Exported for testing.
 */
export const cliEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DORK_HOME: z.string().optional(),
  LOG_LEVEL: z.string().optional(),
  // Where `dorkos browser` looks for Chrome: PATH on Linux, the three install
  // roots on Windows (lib/agent-browser/chrome-locator.ts).
  PATH: z.string().optional(),
  HOME: z.string().optional(),
  USERPROFILE: z.string().optional(),
  APPDATA: z.string().optional(),
  XDG_CONFIG_HOME: z.string().optional(),
  FLY_CONFIG_DIR: z.string().optional(),
  GH_CONFIG_DIR: z.string().optional(),
  LOCALAPPDATA: z.string().optional(),
  PROGRAMFILES: z.string().optional(),
  'PROGRAMFILES(X86)': z.string().optional(),
  // The Cloud address the server is pointed at, so `dorkos browser` keeps the
  // same Cloud origin out of saved sign-ins (lib/agent-browser/storage-state.ts).
  DORKOS_CLOUD_URL: z.string().optional(),
  DORKOS_CLOUD_API_URL: z.string().optional(),
  // Start-up settings `dorkos` weighs against its flags and config.json before
  // it hands the result to the server (cli.ts).
  DORKOS_PORT: z.string().optional(),
  DORKOS_OPEN: z.string().optional(),
  DORKOS_DEFAULT_CWD: z.string().optional(),
  DORKOS_BOUNDARY: z.string().optional(),
  DORKOS_LOG_LEVEL: z.string().optional(),
  DORKOS_DISTRIBUTION: z.string().optional(),
  DORKOS_STARTUP_RETRY_OF: z.string().optional(),
  NGROK_AUTHTOKEN: z.string().optional(),
  TUNNEL_AUTH: z.string().optional(),
  TUNNEL_DOMAIN: z.string().optional(),
  BETTER_AUTH_SECRET: z.string().optional(),
  // How the CLI reaches a running server (lib/api-client.ts).
  DORKOS_API_URL: z.string().optional(),
  DORKOS_API_KEY: z.string().optional(),
  DORKOS_AGENT_TOKEN: z.string().optional(),
  DORKOS_SESSION_ID: z.string().optional(),
  // Switches for what the CLI sends or prints.
  DO_NOT_TRACK: z.string().optional(),
  DORKOS_TELEMETRY_DISABLED: z.string().optional(),
  DORKOS_TELEMETRY_DEBUG: z.string().optional(),
  DORKOS_TELEMETRY_SINK: z.string().optional(),
  DORKOS_UPDATE_CHECK_DISABLED: z.string().optional(),
  DORKOS_NO_NEWSLETTER_TIP: z.string().optional(),
  // The person's terminal and editor.
  EDITOR: z.string().optional(),
  NO_COLOR: z.string().optional(),
  TERM: z.string().optional(),
  // How a computer that is too old tells a systemd service from a terminal (startup-diagnostics.ts).
  INVOCATION_ID: z.string().optional(),
});

export const env = cliEnvSchema.parse(process.env);
export type CliEnv = typeof env;
