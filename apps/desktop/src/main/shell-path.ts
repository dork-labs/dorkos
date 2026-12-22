import { app } from 'electron';
import { spawnSync } from 'node:child_process';
import log from 'electron-log';
import { TELEMETRY_DISABLE_ENV_VARS } from '@dorkos/shared/telemetry-consent';
import { readDesktopEnv } from '../env';
import { LOGIN_SHELL_PATH_MARKER, LOGIN_SHELL_PROBE_SCRIPT } from '../shared/login-shell-path';

/**
 * Giving the server child the PATH the user actually has.
 *
 * An app started from Finder, the Dock or Spotlight is started by launchd, not
 * by a shell — so it inherits launchd's `PATH=/usr/bin:/bin:/usr/sbin:/sbin`
 * and nothing else. None of the places developer tools actually live are on it:
 * not `~/.local/bin`, not `/opt/homebrew/bin`, not any `~/.nvm/versions/...`.
 * The server checks for `claude`, `codex` and `opencode` by looking them up on
 * PATH, so in a packaged app every one of those checks failed for anyone whose
 * tools were not bundled — while the same DorkOS started from a terminal found
 * them all (DOR-1335). Nothing about the tools was different; only the PATH was.
 *
 * The fix is the one every GUI developer tool on macOS ends up with: ask the
 * user's own login shell what environment it exports, and put its PATH in front
 * of the one launchd handed down. Interactively (`-i`), because plenty of
 * people export PATH from `~/.zshrc`, which a non-interactive shell never
 * reads. Verified by hand against zsh and bash on macOS; tcsh and csh reject
 * the flags and take the fallback path below.
 *
 * Three properties make that safe to do on the start-up path:
 *
 * - **Once per process.** The server child is re-spawned on every crash
 *   recovery, and a shell start-up per restart would be seconds of delay for an
 *   answer that cannot have changed.
 * - **Bounded, and killed if it hangs.** An rc file that waits for input would
 *   otherwise stop the app from ever starting.
 * - **Never fatal.** Every failure path falls back to the inherited PATH and
 *   says why in the log. A worse PATH is a degraded app; no app is not.
 *
 * The same answer carries `DO_NOT_TRACK` and `DORKOS_TELEMETRY_DISABLED` when
 * the shell exports them (DOR-4990), so a person who set one in `~/.zshrc`
 * gets the same "send nothing" from the app as from a terminal. See
 * {@link resolveChildTelemetryEnv}, and {@link readLoginShellEnv} for the
 * updater's own switch (DOR-5052).
 *
 * Skipped entirely in dev (the terminal's PATH is already inherited, and asking
 * a shell would only add start-up latency to every `pnpm dev:desktop`) and on
 * Windows, which has no login-shell equivalent to read.
 *
 * @module main/shell-path
 */

/**
 * The one command run in the user's shell: the whole exported environment,
 * between two markers. `shared/login-shell-path.ts` says why it asks for `env`
 * rather than `$PATH`, and why each variable ends in a NUL.
 */
const PROBE_SCRIPT = LOGIN_SHELL_PROBE_SCRIPT;

/**
 * How long the shell gets to answer.
 *
 * Generous against a cold, plugin-heavy `~/.zshrc` (oh-my-zsh with a dozen
 * plugins is a few hundred milliseconds; a first run after an update can be
 * more), and short enough that a shell which will never answer costs one
 * bounded pause rather than an app that never opens.
 */
const PROBE_TIMEOUT_MS = 5_000;

/** How many resolved entries to name in the log line, so it stays one line. */
const LOGGED_ENTRIES = 3;

/**
 * The login shell's PATH, or `null` if it could not be had. `undefined` means
 * nobody has asked yet — see the "once per process" note in the module doc.
 */
let cachedShellPath: string | null | undefined;

/**
 * The login shell's exported variables, from the same probe, or `null` when
 * the shell printed none. Read only after {@link probeShellOnce}.
 */
let cachedShellEnv: ReadonlyMap<string, string> | null = null;

/** Split a PATH into its entries, dropping the empty ones a stray `:` leaves. */
function splitPath(value: string): string[] {
  return value.split(':').filter((entry) => entry !== '');
}

/**
 * Whether a string is plausibly a PATH.
 *
 * The bar is one absolute entry. A shell that answered with nothing, or with
 * only relative entries, has produced something that would make the app worse
 * than launchd's four system directories — so it is treated as a failure rather
 * than used.
 *
 * @param value - The candidate PATH.
 */
function looksLikeAPath(value: string): boolean {
  return splitPath(value).some((entry) => entry.startsWith('/'));
}

/**
 * Split an `env` dump into its variables.
 *
 * Read from `env -0`, each variable ends in a NUL, which no value can hold, so
 * a value with line breaks in it stays one value: an exported
 * `NOTE=$'hi\nDO_NOT_TRACK=1'` is `NOTE`, never a second variable (DOR-5052).
 * Only an `env` without `-0` gives a dump with no NUL in it; that one is read
 * a line at a time, as before, and a multi-line value can still split there.
 * The first of two same-named entries wins, as a child process would see it.
 *
 * @param dump - The text between the markers.
 * @returns Each variable's name and value.
 */
function parseEnvDump(dump: string): ReadonlyMap<string, string> {
  const records = dump.includes('\0') ? dump.split('\0') : dump.split('\n');
  const vars = new Map<string, string>();
  for (const record of records) {
    const equals = record.indexOf('=');
    if (equals <= 0) continue;
    const name = record.slice(0, equals);
    if (!vars.has(name)) vars.set(name, record.slice(equals + 1));
  }
  return vars;
}

/**
 * Pull the marked `env` dump out of everything the shell printed.
 *
 * The markers isolate the dump from whatever the user's rc files printed
 * around it; `PATH` is then read from inside that. A shell that never got
 * as far as printing the dump — one that rejected the flags, or died in an rc
 * file — has no opening marker and lands on `null` here rather than on a
 * half-parsed answer.
 *
 * @param stdout - The shell's complete stdout.
 * @returns The dump between the markers, or `null` when it is not there.
 */
function extractEnvDump(stdout: string): string | null {
  const start = stdout.indexOf(LOGIN_SHELL_PATH_MARKER);
  if (start === -1) return null;
  const dumpStart = start + LOGIN_SHELL_PATH_MARKER.length;
  const end = stdout.indexOf(LOGIN_SHELL_PATH_MARKER, dumpStart);
  if (end === -1) return null;
  return stdout.slice(dumpStart, end);
}

/**
 * Ask the user's login shell for its PATH.
 *
 * `stderr` is captured but never read as a failure: rc files write to it
 * routinely (a missing iTerm integration file, a deprecation notice), and none
 * of it says anything about whether the answer is good. The exit status and the
 * marked value do.
 *
 * @returns The shell's PATH, or `null` with a logged reason.
 */
function readLoginShellPath(): string | null {
  const shell = readDesktopEnv().SHELL;
  if (!shell) {
    log.warn(
      '[server] SHELL is not set, so DorkOS cannot read your login PATH. Tools installed ' +
        'outside /usr/bin may not be found.'
    );
    return null;
  }

  const result = spawnSync(shell, ['-ilc', PROBE_SCRIPT], {
    encoding: 'utf8',
    timeout: PROBE_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    // stdin closed, not inherited: an rc file that reads from a terminal would
    // otherwise sit there until the timeout kills it.
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const complain = (reason: string): null => {
    log.warn(
      `[server] Could not read the PATH from ${shell} (${reason}), so DorkOS is using the ` +
        'PATH it was started with. Tools installed outside /usr/bin may not be found.'
    );
    return null;
  };

  if (result.error) {
    return complain(
      result.signal ? `it did not answer within ${PROBE_TIMEOUT_MS}ms` : result.error.message
    );
  }
  if (result.status !== 0) return complain(`it exited with code ${String(result.status)}`);

  const dump = extractEnvDump(result.stdout ?? '');
  cachedShellEnv = dump === null ? null : parseEnvDump(dump);
  const extracted = cachedShellEnv?.get('PATH') ?? null;
  if (extracted === null) return complain('it printed no PATH');
  if (!looksLikeAPath(extracted)) return complain('what it printed does not look like a PATH');
  return extracted;
}

/**
 * Compose the PATH the server child should run with.
 *
 * Resolved entries first, then any inherited entry the shell did not mention.
 * Order matters and this order is the deliberate one: the shell's PATH is the
 * user's own preference list, including which `node` or `claude` wins when
 * several are installed, so it has to be able to shadow the system copies.
 * Nothing inherited is dropped, because launchd's entries are where the system
 * tools are and the shell's answer is additive, not a replacement.
 *
 * @param resolved - The login shell's PATH.
 * @param inherited - The PATH this process was started with.
 */
function mergePaths(resolved: string, inherited: string | undefined): string {
  const entries: string[] = [];
  for (const entry of [...splitPath(resolved), ...splitPath(inherited ?? '')]) {
    if (!entries.includes(entry)) entries.push(entry);
  }
  return entries.join(':');
}

/**
 * The PATH to hand the server child.
 *
 * @param inheritedPath - This process's own `PATH`, as launched.
 * @returns The merged PATH, or `inheritedPath` unchanged whenever the probe is
 *   skipped (dev, Windows) or could not produce a usable answer.
 */
export function resolveChildPath(inheritedPath: string | undefined): string | undefined {
  if (!app.isPackaged || process.platform === 'win32') return inheritedPath;

  const shellPath = probeShellOnce();
  if (shellPath === null) return inheritedPath;
  return mergePaths(shellPath, inheritedPath);
}

/**
 * Ask the login shell once per process, and log what it said about PATH.
 *
 * @returns The login shell's PATH, or `null` if it could not be had.
 */
function probeShellOnce(): string | null {
  if (cachedShellPath !== undefined) return cachedShellPath;
  cachedShellPath = readLoginShellPath();
  if (cachedShellPath !== null) {
    const entries = splitPath(cachedShellPath);
    log.info(
      `[server] Read ${entries.length} PATH entries from ${readDesktopEnv().SHELL}, starting ` +
        `${entries.slice(0, LOGGED_ENTRIES).join(', ')}`
    );
  }
  return cachedShellPath;
}

/**
 * The variables in `names` that the login shell exports and this process was
 * not started with.
 *
 * A Finder launch never sees a variable set in `~/.zshrc`, so without this a
 * person who set `DO_NOT_TRACK=1` there got it from a terminal DorkOS and not
 * from the app. A name already in this process's environment is left to it;
 * only names the shell sets, and this process does not, are returned. Uses the
 * same single probe as {@link resolveChildPath} and, like it, is never fatal:
 * no answer means an empty result.
 *
 * @param names - The variables to look for.
 * @param inherited - This process's own environment, as launched.
 * @returns The ones found; empty in dev, on Windows, or when the shell gave no
 *   answer.
 */
export function readLoginShellEnv(
  names: readonly string[],
  inherited: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  if (!app.isPackaged || process.platform === 'win32') return {};
  probeShellOnce();
  const found: Record<string, string> = {};
  if (cachedShellEnv === null) return found;
  for (const name of names) {
    if (inherited[name] !== undefined) continue;
    const value = cachedShellEnv.get(name);
    if (value) found[name] = value;
  }
  return found;
}

/**
 * The telemetry switches (`DO_NOT_TRACK`, `DORKOS_TELEMETRY_DISABLED`) the
 * login shell exports, for the server child (DOR-4990). See
 * {@link readLoginShellEnv}.
 *
 * @param inherited - This process's own environment, as launched.
 * @returns The switches to add to the child's environment.
 */
export function resolveChildTelemetryEnv(
  inherited: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  return readLoginShellEnv(TELEMETRY_DISABLE_ENV_VARS, inherited);
}
