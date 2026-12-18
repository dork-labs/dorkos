import { z } from 'zod';

/**
 * Every environment variable the desktop app reads (DOR-5716).
 *
 * Two processes read them. The main process reads its own launch environment
 * through {@link readDesktopEnv}. The server child (`server-entry.ts`, and the
 * `orphan-watchdog.ts` and `extra-ca-certs.ts` it runs) reads `process.env`
 * directly, because there the variables are how the main process talks to it;
 * their names are declared here all the same, so this list is complete.
 *
 * There is no parsed snapshot taken at import. The main process writes to its
 * own environment while it runs, and tests stub variables per case, so every
 * read parses the live environment instead. Every field is a plain optional
 * string with no default: each caller keeps its own fallback.
 *
 * What each variable is for lives in `env-docs.ts`.
 *
 * @module env
 */

/**
 * The variables the desktop app reads, each an optional string.
 *
 * @internal Exported for testing: the env docs test checks its docs map against it.
 */
export const desktopEnvSchema = z.object({
  ELECTRON_RENDERER_URL: z.string().optional(),
  PATH: z.string().optional(),
  SHELL: z.string().optional(),
  DORK_HOME: z.string().optional(),
  DORKOS_PORT: z.string().optional(),
  DORKOS_DEFAULT_CWD: z.string().optional(),
  DORKOS_BOUNDARY: z.string().optional(),
  DORKOS_UPDATE_CHECK_DISABLED: z.string().optional(),
  DO_NOT_TRACK: z.string().optional(),
  DORKOS_TELEMETRY_DISABLED: z.string().optional(),
  DORKOS_TELEMETRY_SINK: z.string().optional(),
  DORKOS_TELEMETRY_DEBUG: z.string().optional(),
  DORKOS_DESKTOP_SUPPRESS_HEARTBEAT: z.string().optional(),
  DORKOS_DESKTOP_SUPPRESS_INSTALL_PROMPT: z.string().optional(),
  // Read only in the server child, straight from `process.env` (see the module doc).
  NODE_EXTRA_CA_CERTS: z.string().optional(),
  DORKOS_PARENT_PID: z.string().optional(),
  DORKOS_PARENT_STARTED_AT: z.string().optional(),
});

/** The desktop app's environment, as {@link desktopEnvSchema} parses it. */
export type DesktopEnv = z.infer<typeof desktopEnvSchema>;

/**
 * The main process's environment as it is now. An unset variable is absent from
 * the result, not present as `undefined`, so spreading it adds no empty keys.
 */
export function readDesktopEnv(): DesktopEnv {
  // eslint-disable-next-line no-restricted-syntax -- this module is the one place the main process reads its environment
  return desktopEnvSchema.parse(process.env);
}
