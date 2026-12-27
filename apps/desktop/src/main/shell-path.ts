import { app } from 'electron';
import log from 'electron-log';
import { TELEMETRY_DISABLE_ENV_VARS } from '@dorkos/shared/telemetry-consent';
import { readDesktopEnv } from '../env';
import type { LoginShellEnvMessage } from '../shared/login-shell-env';
import { askLoginShell, splitPath, type ProbeResult } from './login-shell/probe';
import { forgetShellWasSilent, tellShellIsSilent } from './login-shell/notice';
import { readSavedPath, savePath } from './login-shell/saved-path';

/**
 * Giving the server child the PATH the user actually has.
 *
 * An app started from Finder, the Dock or Spotlight is started by launchd, not
 * by a shell — so it inherits launchd's `PATH=/usr/bin:/bin:/usr/sbin:/sbin`
 * and nothing else. None of the places developer tools actually live are on it:
 * not `~/.local/bin`, not `/opt/homebrew/bin`, not any `~/.nvm/versions/...`.
 * So every lookup of `claude`, `gh` or `npx` failed in the packaged app while
 * the same DorkOS started from a terminal found them all (DOR-1335).
 *
 * The fix is the one every GUI developer tool on macOS ends up with: ask the
 * user's own login shell what environment it exports (`login-shell/probe.ts`),
 * and put its PATH in front of the one launchd handed down. Verified
 * against zsh, bash and tcsh on macOS.
 *
 * What makes that safe at launch:
 *
 * - **Only an answer is final.** A Mac that has just restarted can be too busy
 *   for the shell to answer in time. A failure is never kept: the app asks
 *   again, for as long as it runs, and never again once it has an answer.
 * - **The start waits a little, not for everything.** {@link waitForLoginShell}
 *   holds the server back for at most {@link FIRST_WAIT_MS}. After that it
 *   starts with the last PATH the shell gave (`login-shell/saved-path.ts`), or
 *   the inherited one, and a late answer is sent to the running server
 *   ({@link loginShellMessage}), whose next chat then has it.
 * - **Never fatal.** A worse PATH is a degraded app; no app is not. A shell
 *   that stays silent is said out loud (`login-shell/notice.ts`).
 *
 * The same answer carries the {@link OFF_SWITCHES} the shell exports
 * (DOR-4990). Until it is in, nobody knows whether the person set one, so
 * DorkOS acts as if they had set them all, and sends nothing.
 *
 * Skipped entirely in dev (the terminal's PATH is already inherited) and on
 * Windows, which has no login-shell equivalent to read.
 *
 * @module main/shell-path
 */

/**
 * The variables a person sets to stop DorkOS sending things on its own: the
 * telemetry switches, and the one for update checks alone, which the server
 * and the `dorkos` command honour too.
 */
export const OFF_SWITCHES = [
  'DORKOS_UPDATE_CHECK_DISABLED',
  ...TELEMETRY_DISABLE_ENV_VARS,
] as const;

/** How long the server's start waits for the shell, counted from the first question. */
const FIRST_WAIT_MS = 5_000;

/** How long one question may take. A busy Mac needs far longer than the start waits. */
const ASK_TIMEOUT_MS = 60_000;

/** The waits between questions; the last one repeats. */
const RETRY_DELAYS_MS = [15_000, 30_000, 60_000, 10 * 60_000] as const;

/** How many questions in a row go unanswered before the person is told. */
const FAILURES_BEFORE_NOTICE = 3;

/** How many resolved entries to name in the log line, so it stays one line. */
const LOGGED_ENTRIES = 3;

type Answer = Extract<ProbeResult, { ok: true }>;

/** What the shell said, once it has said it. */
let answer: Answer | null = null;

/** The question being asked right now, if any; resolves to whether it was answered. */
let asking: Promise<boolean> | null = null;

/** When the first question was asked. */
let firstAskedAt: number | null = null;

let retryTimer: NodeJS.Timeout | null = null;
let failures = 0;

/** Whether a server was started with the saved PATH, for the log. */
let usedSavedPath = false;

const onAnswer: Array<() => void> = [];

/** Whether this app reads the login shell at all. */
function readsLoginShell(): boolean {
  return app.isPackaged && process.platform !== 'win32';
}

/** Whether the shell should answer and has not yet. */
function isUnanswered(): boolean {
  return readsLoginShell() && answer === null;
}

/**
 * Ask the shell now, unless it is being asked already, and arrange the next
 * question if this one goes unanswered.
 *
 * @returns Whether the shell has answered.
 */
function ask(): Promise<boolean> {
  if (answer) return Promise.resolve(true);
  if (asking) return asking;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  firstAskedAt ??= Date.now();
  const { SHELL: shell } = readDesktopEnv();
  const question: Promise<ProbeResult> = shell
    ? askLoginShell(shell, ASK_TIMEOUT_MS)
    : Promise.resolve({ ok: false, reason: 'SHELL is not set' });
  asking = question.then((result) => {
    asking = null;
    if (result.ok) heard(shell ?? '', result);
    else unheard(shell, result.reason);
    return result.ok;
  });
  return asking;
}

/** The shell answered: keep it, and tell everyone who was waiting. */
function heard(shell: string, result: Answer): void {
  answer = result;
  failures = 0;
  const entries = splitPath(result.path);
  log.info(
    `[server] Read ${entries.length} PATH entries from ${shell}, starting ` +
      `${entries.slice(0, LOGGED_ENTRIES).join(', ')}` +
      (usedSavedPath ? '. They replace the PATH saved from the last launch.' : '')
  );
  savePath(shell, result.path);
  forgetShellWasSilent();
  for (const callback of onAnswer.splice(0)) {
    try {
      callback();
    } catch (err) {
      // The server's start waits on this answer, so nothing here may fail it.
      log.error('[server] Something waiting for the login shell failed.', err);
    }
  }
}

/** The shell did not answer: say so in the log, and ask again later. */
function unheard(shell: string | undefined, reason: string): void {
  const delay = RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)]!;
  failures += 1;
  log.warn(
    `[server] Could not read the PATH from ${shell ?? 'your login shell'} (${reason}). Tools ` +
      `installed outside /usr/bin may not be found. Asking again in ${delay / 1000}s.`
  );
  retryTimer = setTimeout(() => void ask(), delay);
  retryTimer.unref();
  if (failures === FAILURES_BEFORE_NOTICE) {
    tellShellIsSilent(ask).catch((err: unknown) =>
      log.warn('[server] Could not show that the login shell is not answering.', err)
    );
  }
}

/**
 * Start asking the shell, and give it a moment before the server starts.
 *
 * Resolves as soon as the shell answers or refuses, and after
 * {@link FIRST_WAIT_MS} at the latest. The moment is given once per launch: a
 * server restarted later does not wait again.
 */
export async function waitForLoginShell(): Promise<void> {
  if (!isUnanswered() || failures > 0) return;
  const question = ask();
  const left = (firstAskedAt ?? Date.now()) + FIRST_WAIT_MS - Date.now();
  if (left <= 0) return;
  let timer: NodeJS.Timeout | undefined;
  const moment = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, left);
  });
  await Promise.race([question, moment]);
  clearTimeout(timer);
}

/**
 * Run `callback` once the shell has answered: at once if it has, or if this app
 * does not ask one (dev, Windows).
 *
 * @param callback - What needed the answer.
 */
export function whenLoginShellAnswers(callback: () => void): void {
  if (!isUnanswered()) {
    callback();
    return;
  }
  onAnswer.push(callback);
  if (failures === 0) void ask();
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
 * @returns The shell's PATH, or the one it gave last time while it has not
 *   answered, in front of `inheritedPath`; `inheritedPath` alone when there is
 *   neither (and always in dev and on Windows).
 */
export function resolveChildPath(inheritedPath: string | undefined): string | undefined {
  if (!readsLoginShell()) return inheritedPath;
  const { SHELL: shell } = readDesktopEnv();
  if (answer) return mergePaths(answer.path, inheritedPath);
  const saved = shell ? readSavedPath(shell) : null;
  if (saved === null) return inheritedPath;
  usedSavedPath = true;
  log.info('[server] Using the PATH saved from the last launch until the login shell answers.');
  return mergePaths(saved, inheritedPath);
}

/**
 * The variables in `names` that the login shell exports and this process was
 * not started with.
 *
 * A Finder launch never sees a variable set in `~/.zshrc`. A name already in
 * this process's environment is left to it. Ask only once the shell has
 * answered ({@link whenLoginShellAnswers}); before that, empty means "not known
 * yet", never "not set".
 *
 * @param names - The variables to look for.
 * @param inherited - This process's own environment, as launched.
 * @returns The ones found; empty in dev and on Windows.
 */
export function readLoginShellEnv(
  names: readonly string[],
  inherited: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  const found: Record<string, string> = {};
  for (const name of names) {
    const value = answer?.vars.get(name);
    if (value && inherited[name] === undefined) found[name] = value;
  }
  return found;
}

/**
 * The {@link OFF_SWITCHES} for the server child (DOR-4990): what the login
 * shell exports, or every switch on while it has not answered.
 *
 * @param inherited - This process's own environment, as launched. A name it
 *   carries is left to it.
 * @returns The switches to add to the child's environment.
 */
export function resolveChildSwitches(
  inherited: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  if (!isUnanswered()) return readLoginShellEnv(OFF_SWITCHES, inherited);
  const unknown = OFF_SWITCHES.filter((name) => inherited[name] === undefined);
  return Object.fromEntries(unknown.map((name) => [name, '1']));
}

/**
 * What to tell a server that started before the shell answered: the PATH, and
 * what each off switch turned out to be (`null` for not set).
 *
 * @param inherited - This process's own environment, as launched.
 */
export function loginShellMessage(
  inherited: Readonly<Record<string, string | undefined>>
): LoginShellEnvMessage {
  const switches = resolveChildSwitches(inherited);
  const env: Record<string, string | null> = {};
  for (const name of OFF_SWITCHES) {
    if (inherited[name] === undefined) env[name] = switches[name] ?? null;
  }
  const childPath = resolveChildPath(inherited.PATH);
  if (childPath) env.PATH = childPath;
  return { type: 'login-shell-env', env };
}
