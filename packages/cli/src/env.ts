import { z } from 'zod';

// Only vars the CLI itself reads (e.g., to display the current DORK_HOME).
// The CLI imperatively sets DORKOS_PORT, TUNNEL_*, DORKOS_*_ENABLED, etc.
// via process.env assignments in cli.ts to configure the server subprocess.
// Those assignments remain in cli.ts with ESLint inline disables.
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
});

export const env = cliEnvSchema.parse(process.env);
export type CliEnv = typeof env;
