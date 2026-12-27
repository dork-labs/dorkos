import { spawn } from 'node:child_process';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { LOGIN_SHELL_PATH_MARKER, LOGIN_SHELL_PROBE_SCRIPT } from '../../shared/login-shell-path';

/**
 * One question to the person's login shell: what environment does it export?
 *
 * Asynchronous, so a shell that is slow to start never holds up the main
 * process. Whether and when to ask again is `main/shell-path.ts`'s business.
 *
 * @module main/login-shell/probe
 */

/** More output than any login shell prints; past it, the answer is not coming. */
const MAX_OUTPUT_CHARS = 4 * 1024 * 1024;

/** What one question to the shell ended with. */
export type ProbeResult =
  { ok: true; vars: ReadonlyMap<string, string>; path: string } | { ok: false; reason: string };

/**
 * Split a PATH into its entries, dropping the empty ones a stray `:` leaves.
 *
 * @param value - The PATH.
 */
export function splitPath(value: string): string[] {
  return value.split(':').filter((entry) => entry !== '');
}

/**
 * Split an `env` dump into its variables.
 *
 * Read from `env -0`, each variable ends in a NUL, which no value can hold, so
 * a value with line breaks in it stays one value: an exported
 * `NOTE=$'hi\nDO_NOT_TRACK=1'` is `NOTE`, never a second variable (DOR-5052).
 * Only an `env` without `-0` gives a dump with no NUL in it; that one is read
 * a line at a time, and a multi-line value can still split there. The first of
 * two same-named entries wins, as a child process would see it.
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
 * Pull the marked `env` dump out of everything the shell printed so far.
 *
 * The markers isolate the dump from whatever the person's rc files printed
 * around it. `null` until both are there: a shell that rejected the flags, or
 * died in an rc file, never prints them.
 */
function extractEnvDump(stdout: string): string | null {
  const start = stdout.indexOf(LOGIN_SHELL_PATH_MARKER);
  if (start === -1) return null;
  const dumpStart = start + LOGIN_SHELL_PATH_MARKER.length;
  const end = stdout.indexOf(LOGIN_SHELL_PATH_MARKER, dumpStart);
  if (end === -1) return null;
  return stdout.slice(dumpStart, end);
}

/** Judge a complete dump. The bar for a PATH is one absolute entry. */
function readDump(dump: string): ProbeResult {
  const vars = parseEnvDump(dump);
  const shellPath = vars.get('PATH');
  if (shellPath === undefined) return { ok: false, reason: 'it printed no PATH' };
  if (!splitPath(shellPath).some((entry) => entry.startsWith('/'))) {
    return { ok: false, reason: 'what it printed does not look like a PATH' };
  }
  return { ok: true, vars, path: shellPath };
}

/**
 * How to start `shell` as an interactive login shell that runs one command.
 *
 * `-i` because plenty of people export PATH from `~/.zshrc`, which a
 * non-interactive shell never reads. csh and tcsh refuse `-l` beside any other
 * flag; a name that starts with a dash makes them a login shell instead.
 */
function loginShellCall(shell: string): { args: string[]; argv0?: string } {
  const name = path.basename(shell);
  if (name === 'csh' || name === 'tcsh') {
    return { args: ['-ic', LOGIN_SHELL_PROBE_SCRIPT], argv0: `-${name}` };
  }
  return { args: ['-ilc', LOGIN_SHELL_PROBE_SCRIPT] };
}

/**
 * Ask the login shell once.
 *
 * The answer is taken as soon as the second marker arrives, not when the shell
 * exits: an rc file that leaves something running can hold the shell's output
 * open long after the answer is in. `stderr` is dropped, because rc files write
 * to it routinely and none of it says whether the answer is good.
 *
 * @param shell - The person's `$SHELL`.
 * @param timeoutMs - How long it may take before it is killed, along with
 *   whatever it started (it runs in a process group of its own).
 * @returns The answer, or why there is none. Never rejects.
 */
export async function askLoginShell(shell: string, timeoutMs: number): Promise<ProbeResult> {
  try {
    return await runProbe(shell, timeoutMs);
  } catch (err) {
    // Node reports only some failures to start as an event, and throws the rest.
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** {@link askLoginShell}, except that a shell that cannot be started may throw. */
function runProbe(shell: string, timeoutMs: number): Promise<ProbeResult> {
  return new Promise((resolve) => {
    // stdin closed: an rc file that reads from a terminal gets an end of file
    // instead of waiting.
    const { args, argv0 } = loginShellCall(shell);
    const child = spawn(shell, args, {
      argv0,
      stdio: ['ignore', 'pipe', 'ignore'],
      detached: true,
    });
    // Missing when the app has no file handles left; `error` then follows.
    const output = child.stdout as Readable | null;
    let stdout = '';
    let settled = false;

    const finish = (result: ProbeResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.off('exit', killGroup);
      output?.destroy();
      child.unref();
      resolve(result);
    };
    const killGroup = (): void => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    };
    const giveUp = (reason: string): void => {
      if (settled) return;
      killGroup();
      finish({ ok: false, reason });
    };
    // A shell that hangs must not outlive an app that quits meanwhile.
    process.once('exit', killGroup);
    const timer = setTimeout(() => giveUp(`it did not answer within ${timeoutMs}ms`), timeoutMs);

    output?.setEncoding('utf8');
    output?.on('data', (chunk: string) => {
      stdout += chunk;
      const dump = extractEnvDump(stdout);
      if (dump !== null) finish(readDump(dump));
      else if (stdout.length > MAX_OUTPUT_CHARS) giveUp('it printed too much');
    });
    child.on('error', (err) => finish({ ok: false, reason: err.message }));
    child.on('close', (code) =>
      finish({
        ok: false,
        reason: code === 0 ? 'it printed no PATH' : `it exited with code ${String(code)}`,
      })
    );
  });
}
