/**
 * Dispatcher for `dorkos computer password <set|reset>`.
 *
 * `sign-in-routes.ts` decides which first words land here (the names of today
 * and the old `dorkos auth` ones), so both spellings run the same code. This
 * module owns:
 *
 * - Help text for `computer password` itself and each subcommand.
 * - Dispatch into the injectable handlers in `auth-commands.ts`, wiring them to
 *   the real runtime (`auth-runtime.ts`).
 * - Uniform error rendering for parse and runtime failures.
 *
 * Both subcommands operate directly on the local SQLite database and
 * `~/.dork/config.json` — no running server and no SMTP required (machine access
 * equals owner-level trust).
 *
 * Like every other command handler in this package, the dispatcher returns the
 * intended exit code rather than calling `process.exit` directly — `cli.ts`
 * remains the single source of truth for process termination.
 *
 * @module commands/auth-dispatcher
 */
import {
  parseAuthEnableArgs,
  parseAuthResetPasswordArgs,
  runAuthEnable,
  runAuthResetPassword,
  type CredentialPrompt,
} from './auth-commands.js';
import { buildAuthRuntime, consoleIo, resolveCredentialPrompt } from './auth-runtime.js';

/** Help text for `dorkos computer` and `dorkos computer password` with nothing after them or `--help`. */
const HELP_TEXT = `
Usage: dorkos computer password <set|reset> [options]

Set or reset the computer password.
DorkOS’s own password for your computer, not the one that unlocks it.
Both commands work with DorkOS closed, and neither sends an email.

Subcommands:
  set      Choose the computer password, and ask for it on this computer too
  reset    Choose a new computer password, and end every sign-in

Examples:
  dorkos computer password set
  dorkos computer password set --email you@example.com --password '<secret>'
  dorkos computer password reset
`;

/** Help text for `dorkos computer password set`. */
const SET_HELP = `
Usage: dorkos computer password set [options]

Choose the computer password, then ask for it on this computer too. Other
devices always ask for it. You are asked for an email and a password (entered
twice). In a script, use --email and --password, or pipe them on stdin, one per
line.

Refuses if this computer already has an owner. To choose a new password, use
\`dorkos computer password reset\` instead.

Options:
      --email <email>       Your email. You type it on other devices. Nothing is sent now.
      --password <password> The computer password
  -h, --help                Show this help message

Restart a running DorkOS for the change to take effect.
`;

/** Help text for `dorkos computer password reset`. */
const RESET_HELP = `
Usage: dorkos computer password reset [options]

Choose a new computer password, and end every sign-in made with the old one.
Works with DorkOS closed, and sends no email. You are asked for the new password
(entered twice). In a script, use --password or pipe it on stdin.

Options:
      --password <password> The new computer password
  -h, --help                Show this help message
`;

/** The usage line an unknown word gets. */
const USAGE = 'Usage: dorkos computer password <set|reset> [options]';

/**
 * Answer a word this command does not know. It never repeats the word, which
 * could be a password typed where a subcommand goes.
 *
 * @returns The exit code, always `1`.
 */
export function refuseUnknownPasswordCommand(): number {
  console.error('Unknown command.');
  console.error(USAGE);
  return 1;
}

/**
 * Read a subcommand's flags. A word or flag it does not know is refused with
 * fixed text: the parser's own message repeats what was typed, and a password
 * can be on that line.
 *
 * @param parse - Reads the flags, and throws on one it does not know.
 * @param usage - The usage line to print under the refusal.
 * @returns The flags, or `undefined` once the refusal is printed.
 */
function readFlags<T>(parse: () => T, usage: string): T | undefined {
  try {
    return parse();
  } catch {
    console.error('Unknown word or flag.');
    console.error(usage);
    return undefined;
  }
}

/**
 * Run `dorkos computer password <subcommand>`.
 *
 * @param dorkHome - The resolved `~/.dork` data directory (set by `cli.ts`).
 * @param words - What follows `computer password`: `set` or `reset` and its
 *   flags. Nothing, `--help` or `-h` prints help.
 * @param credentials - Where an email or password that no flag gave comes from.
 * @returns The intended process exit code (`0` success, `1` error).
 */
export async function runComputerPassword(
  dorkHome: string,
  words: string[],
  credentials: () => CredentialPrompt = resolveCredentialPrompt
): Promise<number> {
  const [subcommand, ...subArgs] = words;
  if (subcommand === undefined || subcommand === '--help' || subcommand === '-h') {
    console.log(HELP_TEXT);
    return 0;
  }

  try {
    if (subcommand === 'set') {
      const options = readFlags(
        () => parseAuthEnableArgs(subArgs),
        'Usage: dorkos computer password set [options]'
      );
      if (!options) return 1;
      if (options.help) {
        console.log(SET_HELP);
        return 0;
      }
      const { auth, db, configStore } = await buildAuthRuntime(dorkHome);
      return await runAuthEnable({
        options,
        auth,
        db,
        configStore,
        prompt: credentials(),
        io: consoleIo,
      });
    }

    if (subcommand === 'reset') {
      const options = readFlags(
        () => parseAuthResetPasswordArgs(subArgs),
        'Usage: dorkos computer password reset [options]'
      );
      if (!options) return 1;
      if (options.help) {
        console.log(RESET_HELP);
        return 0;
      }
      const { auth, db } = await buildAuthRuntime(dorkHome);
      return await runAuthResetPassword({
        options,
        auth,
        db,
        prompt: credentials(),
        io: consoleIo,
      });
    }

    return refuseUnknownPasswordCommand();
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}
