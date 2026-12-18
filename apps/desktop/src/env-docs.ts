/**
 * What each variable the desktop app reads is for (DOR-5716). Typed against
 * {@link desktopEnvSchema}, so a new variable without a line here fails the typecheck.
 *
 * @module env-docs
 */
import type { EnvDocs } from '@dorkos/shared/env-declaration';
import type { desktopEnvSchema } from './env';

/** One line per desktop env variable: what it changes, and whether its value is a secret. */
export const desktopEnvDocs = {
  ELECTRON_RENDERER_URL: {
    description:
      'Set by the dev build tool to where the window is served in development. The window loads it and the server is told to accept it.',
    secret: false,
  },
  PATH: {
    description:
      "Folders searched for programs. A packaged Mac app puts the login shell's folders in front before passing it to the server.",
    secret: false,
  },
  SHELL: {
    description:
      "The person's login shell. The Mac app asks it for the PATH and switches a Finder launch misses, and uses it to find the dorkos command.",
    secret: false,
  },
  DORK_HOME: {
    description:
      'Folder where DorkOS keeps its data. Used in development; a packaged app always uses the one in the home folder and sets it for the server.',
    secret: false,
  },
  DORKOS_PORT: {
    description:
      'Port the app would like the server to use, ahead of the one saved in config. The server process reads the port the app chose from it.',
    secret: false,
  },
  DORKOS_DEFAULT_CWD: {
    description:
      'Folder that agents start in, ahead of the one saved in Settings. Read by a packaged app before it starts the server.',
    secret: false,
  },
  DORKOS_BOUNDARY: {
    description:
      'Folder that limits which files DorkOS and its agents may reach, ahead of the one saved in Settings.',
    secret: false,
  },
  DORKOS_UPDATE_CHECK_DISABLED: {
    description:
      'Turns off the update checks the app makes on its own. Check for Updates in the app menu still works.',
    secret: false,
  },
  DO_NOT_TRACK: {
    description:
      "Turns off telemetry and the app's own update checks. On a Mac the app also reads it from the login shell and passes it to the server.",
    secret: false,
  },
  DORKOS_TELEMETRY_DISABLED: {
    description:
      "Turns off telemetry and the app's own update checks. On a Mac the app also reads it from the login shell and passes it to the server.",
    secret: false,
  },
  DORKOS_TELEMETRY_SINK: {
    description:
      "Where telemetry goes. The app's own crash reports are sent only when it names DorkOS or is unset.",
    secret: false,
  },
  DORKOS_TELEMETRY_DEBUG: {
    description: "Prints each of the app's own crash reports instead of sending it.",
    secret: false,
  },
  DORKOS_DESKTOP_SUPPRESS_HEARTBEAT: {
    description:
      'When 1, the app ignores the window saying it is alive, to test what happens when a window stops answering.',
    secret: false,
  },
  DORKOS_DESKTOP_SUPPRESS_INSTALL_PROMPT: {
    description:
      'When 1, the app does not offer to move itself into the Applications folder, for test runs of a build kept elsewhere.',
    secret: false,
  },
  NODE_EXTRA_CA_CERTS: {
    description:
      'A certificate file Node trusts. The packaged app drops an exported one and gives agents the file chosen in Settings instead.',
    secret: false,
  },
  DORKOS_PARENT_PID: {
    description:
      'Set by the app in development: the process the server watches, so the server exits when the app is gone.',
    secret: false,
  },
  DORKOS_PARENT_STARTED_AT: {
    description:
      'Set by the app in development: when the watched process started, so a reused process number is not taken for it.',
    secret: false,
  },
} as const satisfies EnvDocs<typeof desktopEnvSchema.shape>;
