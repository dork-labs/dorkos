/**
 * The `pr-watch` command: watch one pull request and report each change on
 * stdout, to a program you name, or to a web address. It needs nothing from
 * DorkOS; it reads GitHub with your own token or `gh` sign-in.
 *
 * @module run
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createRestReader } from './rest-reader.ts';
import {
  formatPrRef,
  parseEvents,
  parsePrRef,
  pollWatch,
  prLabel,
  readTimes,
  startWatch,
  type GitHubReader,
  type PrRef,
  type WatchFire,
  type WatchState,
} from './watch-core.ts';

/** The usage text `--help` prints. */
const USAGE = `Usage: pr-watch <owner/repo#123 | pull request URL> [options]

Watches one pull request and reports each change once.

Options:
  --events <list>    Any of merged,closed,checks_failed,checks_passed,review,comment
                     (default: merged,closed,checks_failed,review)
  --hours <n>        How long to watch, 1 to 720 (default 168)
  --json             Print one JSON object per change instead of a sentence
  --exec <program>   Also run <program> for each change, with the change as JSON on stdin
  --webhook <url>    Also POST each change as JSON to <url>
  --state <file>     Keep the watch's state in <file>, so a restart reports nothing twice
  --once             Poll once and exit (with --state, for a scheduled job)
  --api-url <url>    GitHub API address (default https://api.github.com)

Reads GitHub with GH_TOKEN or GITHUB_TOKEN, else your gh sign-in.
The --exec program runs with your environment, GH_TOKEN included.
Exits 0 when the pull request is merged or closed, or the time runs out.`;

/** One change, as `--json`, `--exec` and `--webhook` send it. */
interface ChangeMessage {
  pr: string;
  eventId: string;
  text: string;
  final: boolean;
}

/** What the command touches outside itself, so a test can stand in for each. */
export interface RunDeps {
  env: Record<string, string | undefined>;
  fetch: typeof globalThis.fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Run a program with `input` on stdin; resolves to its exit code. */
  exec: (program: string, input: string) => Promise<number>;
  /** The token of the local `gh` sign-in, or null. */
  ghToken: () => string | null;
}

/** The real outside world. */
export function defaultDeps(): RunDeps {
  return {
    // eslint-disable-next-line no-restricted-syntax -- a standalone command: there is no app env.ts, only the shell's environment.
    env: process.env,
    fetch: globalThis.fetch,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
    exec: (program, input) =>
      new Promise((resolve) => {
        const child = spawn(program, [], { stdio: ['pipe', 'inherit', 'inherit'] });
        child.on('error', () => resolve(127));
        child.on('close', (code) => resolve(code ?? 1));
        child.stdin.end(input);
      }),
    ghToken: () => {
      const res = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8', timeout: 10_000 });
      const token = res.status === 0 ? res.stdout.trim() : '';
      return token || null;
    },
  };
}

interface Options {
  ref: PrRef;
  events: string[] | undefined;
  hours: number;
  json: boolean;
  exec: string | undefined;
  webhook: string | undefined;
  state: string | undefined;
  once: boolean;
  apiUrl: string | undefined;
}

/** Read the arguments, or return the words that say what is wrong. */
function parseOptions(argv: string[]): Options | { help: true } | { error: string } {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        events: { type: 'string' },
        hours: { type: 'string' },
        json: { type: 'boolean', default: false },
        exec: { type: 'string' },
        webhook: { type: 'string' },
        state: { type: 'string' },
        once: { type: 'boolean', default: false },
        'api-url': { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (err) {
    return { error: (err as Error).message };
  }
  const { values, positionals } = parsed;
  if (values.help) return { help: true };
  if (positionals.length !== 1) return { error: 'Name one pull request.' };
  const ref = parsePrRef(positionals[0]);
  if (!ref)
    return { error: `Not a pull request: ${positionals[0]}. Use owner/repo#123 or its URL.` };
  const hours = values.hours === undefined ? 168 : Number(values.hours);
  if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
    return { error: '--hours must be a whole number from 1 to 720.' };
  }
  if (values.webhook !== undefined && !/^https?:\/\//.test(values.webhook)) {
    return { error: '--webhook must be an http or https address.' };
  }
  const apiUrl = values['api-url'];
  // The token goes to this address, so it must be encrypted unless it stays on this computer.
  if (
    apiUrl !== undefined &&
    !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$))/.test(apiUrl)
  ) {
    return { error: '--api-url must be an https address (or http on localhost).' };
  }
  return {
    ref,
    events: values.events
      ?.split(',')
      .map((e) => e.trim())
      .filter(Boolean),
    hours,
    json: values.json,
    exec: values.exec,
    webhook: values.webhook,
    state: values.state,
    once: values.once,
    apiUrl,
  };
}

/**
 * Run `pr-watch` with `argv` (the arguments after the program name). Resolves
 * to the exit code.
 *
 * @param argv - The arguments.
 * @param deps - The outside world.
 */
export async function run(argv: string[], deps: RunDeps): Promise<number> {
  const options = parseOptions(argv);
  if ('help' in options) {
    deps.out(USAGE);
    return 0;
  }
  if ('error' in options) {
    deps.err(options.error);
    deps.err('Run pr-watch --help for the options.');
    return 2;
  }
  const events = parseEvents(options.events);
  if (!events) {
    deps.err('--events takes merged, closed, checks_failed, checks_passed, review and comment.');
    return 2;
  }
  if (
    options.webhook?.startsWith('http://') &&
    !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(options.webhook)
  ) {
    deps.err('--webhook is plain http: review and comment text will travel unencrypted.');
  }
  const token = deps.env.GH_TOKEN || deps.env.GITHUB_TOKEN || deps.ghToken();
  if (!token)
    deps.err('No GitHub token found; reading as a guest (public repositories, low limits).');
  const reader = createRestReader({ token, apiUrl: options.apiUrl, fetch: deps.fetch });

  let state = await loadState(options.state, options.ref);
  if (!state) {
    const started = await start(reader, options, events, deps);
    if (typeof started === 'number') return started;
    state = started;
    await saveState(options.state, state);
    if (options.once) return 0;
  }

  for (;;) {
    if (!options.once) {
      const wait = readTimes(state).scheduled - deps.now();
      if (wait > 0) await deps.sleep(wait);
    }
    const result = await pollWatch(reader, state, deps.now(), 'pr-watch');
    if (result.ended === 'deadline') {
      deps.err(`Stopped watching ${prLabel(state.ref)}: its time ran out.`);
      return 0;
    }
    let delivered = true;
    for (const fire of result.fires) {
      if (!(await deliver(fire, state.ref, options, deps))) {
        delivered = false;
        break;
      }
    }
    // Saved only once every change went out: a change that did not is found again next poll.
    if (delivered) {
      state = result.state;
      await saveState(options.state, state);
      if (result.ended) return 0;
    } else {
      state = { ...state, reads: result.state.reads, nextReadAt: result.state.nextReadAt };
    }
    if (options.once) return 0;
  }
}

/** The first read: an error code when there is nothing to watch, else the starting state. */
async function start(
  reader: GitHubReader,
  options: Options,
  events: NonNullable<ReturnType<typeof parseEvents>>,
  deps: RunDeps
): Promise<WatchState | number> {
  const now = deps.now();
  let started;
  try {
    started = await startWatch(reader, options.ref, events, now + options.hours * 3_600_000, now);
  } catch (err) {
    deps.err(`Could not read ${prLabel(options.ref)}: ${(err as Error).message}`);
    return 1;
  }
  if (started.alreadyDone) {
    deps.err(`${prLabel(options.ref)} is already ${started.alreadyDone}.`);
    return 0;
  }
  return started.state as WatchState;
}

/** Report one change everywhere asked. False when a program or address did not take it. */
async function deliver(
  fire: WatchFire,
  ref: PrRef,
  options: Options,
  deps: RunDeps
): Promise<boolean> {
  const message: ChangeMessage = {
    pr: formatPrRef(ref),
    eventId: fire.eventId,
    text: fire.text,
    final: fire.final,
  };
  const body = JSON.stringify(message);
  if (options.exec) {
    const code = await deps.exec(options.exec, body);
    if (code !== 0) {
      deps.err(
        `${options.exec} exited ${code} for ${fire.eventId}; trying again on the next poll.`
      );
      return false;
    }
  }
  if (options.webhook) {
    let ok: boolean;
    try {
      const res = await deps.fetch(options.webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      ok = res.ok;
    } catch {
      ok = false;
    }
    if (!ok) {
      deps.err(`The webhook did not take ${fire.eventId}; trying again on the next poll.`);
      return false;
    }
  }
  deps.out(options.json ? body : `${formatPrRef(ref)}: ${fire.text}`);
  return true;
}

/** The saved state, when `--state` names a file holding this pull request's watch. */
async function loadState(file: string | undefined, ref: PrRef): Promise<WatchState | null> {
  if (!file) return null;
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch {
    return null;
  }
  let state: WatchState;
  try {
    state = JSON.parse(raw) as WatchState;
  } catch {
    // A file that does not read as a watch starts a new one; it is rewritten whole on the next save.
    return null;
  }
  const same =
    typeof state?.ref?.owner === 'string' &&
    Array.isArray(state.fired) &&
    formatPrRef(state.ref) === formatPrRef(ref);
  return same ? state : null;
}

/** Save the state when `--state` names a file. */
async function saveState(file: string | undefined, state: WatchState): Promise<void> {
  if (file) await fs.writeFile(file, `${JSON.stringify(state, null, 2)}\n`);
}
