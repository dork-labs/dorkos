/**
 * CLI handler for `dorkos ask` (spec `send-to-an-agent` §9.3): send words to an
 * agent with `POST /api/messages` (`agent.send`) and print its reply as it is
 * written, from the run's stream.
 *
 * Every send carries an idempotency key made here, and a send whose connection
 * dropped is tried again with the same key, so a retry answers the run the
 * first attempt made rather than starting a second. A refusal before the run
 * was accepted exits 2; after acceptance the exit is the run's (see
 * `run-follow.ts`). Ctrl-C stops following, never the run.
 *
 * @module commands/ask/ask
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import type { AgentSendAnswer, AgentSendInput } from '@dorkos/shared/agent-send-schemas';
import { apiCall } from '../../lib/api-client.js';
import { rethrowUnknownOption } from '../../lib/parse-args-error.js';
import { jsonText, printLine } from '../../lib/plain-text.js';
import { sayFirstRunLine } from './first-run-line.js';
import { followRun, isRetryable, pause, retryDelayMs } from './run-follow.js';
import { printSendError, refuseWithheldToken } from './send-error.js';

/** Help text for `dorkos ask`. `--key` comes first: without it, every ask opens a new chat. */
export const ASK_HELP = `Usage: dorkos ask <agent> [words] [options]
       dorkos ask --attach <run>

Send words to an agent and print its reply as it is written.
<agent> is its id, as \`dorkos agent list\` shows it, or its dork:agent: reference.
The words come from the argument, else from stdin.

Options:
      --key <key>        Keep a conversation: the same key sends to the same chat.
                         Without it, each ask opens a new chat.
      --detach           Print the run's reference and return at once
      --attach <run>     Follow a run you started, by its reference
      --json             Print each event as one JSON line

Ctrl-C stops following; the run goes on.
Exit codes: 0 a reply, 1 the run ended without one, 2 nothing was sent.

Examples:
  dorkos ask --key standup dork:agent:<id> "What changed today?"
  git diff | dorkos ask --key review dork:agent:<id>
  dorkos run show dork:turn:<id>`;

/** The exit code for a send that was never accepted. */
const NOT_SENT_EXIT = 2;

/** How many times a send is tried before it gives up. */
const SEND_ATTEMPTS = 5;

/** A conversation key: 1 to 128 of `A-Z a-z 0-9 . _ : -`, as `agent.send` takes it. */
const SEND_KEY = /^[A-Za-z0-9._:-]{1,128}$/u;

/** Parsed arguments for `dorkos ask`. */
export type AskArgs =
  | {
      mode: 'send';
      to: string;
      words?: string;
      key?: string;
      detach: boolean;
      json: boolean;
    }
  | { mode: 'attach'; run: string; json: boolean };

/**
 * Parse the argv slice after `dorkos ask`.
 *
 * @param rawArgs - Argv after `ask`.
 */
export function parseAskArgs(rawArgs: string[]): AskArgs {
  const usage = 'Usage: dorkos ask <agent> [words] [--key <key>] [--detach] [--json]';
  let parsed;
  try {
    parsed = parseArgs({
      args: rawArgs,
      options: {
        key: { type: 'string' },
        detach: { type: 'boolean', default: false },
        attach: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    rethrowUnknownOption(err, 'ask', usage);
  }
  const { values, positionals } = parsed;
  const json = Boolean(values.json);
  if (values.attach !== undefined) {
    if (positionals.length > 0 || values.key !== undefined || values.detach) {
      throw new Error(`--attach takes only a run, and --json.\n${usage}`);
    }
    return { mode: 'attach', run: values.attach, json };
  }
  const [to, ...words] = positionals;
  if (to === undefined) throw new Error(`Name an agent.\n${usage}`);
  if (values.key !== undefined && !SEND_KEY.test(values.key)) {
    throw new Error(
      `Invalid value for --key: use 1 to 128 letters, digits, dots, underscores, colons or dashes.\n${usage}`
    );
  }
  return {
    mode: 'send',
    to,
    ...(words.length > 0 ? { words: words.join(' ') } : {}),
    ...(values.key !== undefined ? { key: values.key } : {}),
    detach: Boolean(values.detach),
    json,
  };
}

/** Everything a piped stdin holds; nothing when stdin is a terminal. */
async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString('utf-8');
}

/** How a send is tuned: tests shorten the wait between attempts. */
export interface AskOptions {
  /** How long to wait before attempt `n + 1`. Defaults to `retryDelayMs`. */
  retryDelay?: (attempt: number) => number;
}

/**
 * Send once, trying again with the same idempotency key while the connection
 * drops or the server cannot answer yet.
 */
async function send(input: AgentSendInput, retryDelay: (attempt: number) => number) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await apiCall<AgentSendAnswer>('POST', '/api/messages', input);
    } catch (err) {
      if (!isRetryable(err) || attempt >= SEND_ATTEMPTS) throw err;
      await pause(retryDelay(attempt));
    }
  }
}

/** Run `fn` with Ctrl-C aborting its signal instead of ending the process. */
async function withCtrlC(fn: (signal: AbortSignal) => Promise<number>): Promise<number> {
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  process.on('SIGINT', onSigint);
  try {
    return await fn(controller.signal);
  } finally {
    process.off('SIGINT', onSigint);
  }
}

/**
 * Implements `dorkos ask`.
 *
 * @param args - Parsed arguments.
 * @param options - The wait between attempts.
 * @returns The intended process exit code.
 */
export async function runAsk(args: AskArgs, options: AskOptions = {}): Promise<number> {
  if (refuseWithheldToken()) return NOT_SENT_EXIT;
  const retryDelay = options.retryDelay ?? retryDelayMs;
  if (args.mode === 'attach') {
    return withCtrlC((signal) => followRun(args.run, { json: args.json, signal, retryDelay }));
  }
  const words = args.words ?? (await readStdin());
  if (words.trim() === '') {
    console.error('Error: Say something: give the words as an argument or on stdin.');
    return NOT_SENT_EXIT;
  }
  const input: AgentSendInput = {
    to: args.to,
    words,
    idempotencyKey: `ask:${randomUUID()}`,
    ...(args.key !== undefined ? { conversationKey: args.key } : {}),
  };
  let answer: AgentSendAnswer;
  try {
    answer = await send(input, retryDelay);
  } catch (err) {
    printSendError(err);
    return NOT_SENT_EXIT;
  }
  sayFirstRunLine(answer.caller);
  if (args.detach) {
    if (args.json) process.stdout.write(`${jsonText(answer)}\n`);
    else printLine(answer.run);
    return 0;
  }
  return withCtrlC((signal) => followRun(answer.run, { json: args.json, signal, retryDelay }));
}

/**
 * Route `dorkos ask`: help, else parse and run.
 *
 * @param subArgs - Argv after `ask`.
 * @returns The intended process exit code.
 */
export async function runAskCommand(subArgs: string[]): Promise<number> {
  if (subArgs.length === 0 || subArgs[0] === '--help' || subArgs[0] === '-h') {
    console.log(ASK_HELP);
    return subArgs.length === 0 ? 1 : 0;
  }
  try {
    return await runAsk(parseAskArgs(subArgs));
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return NOT_SENT_EXIT;
  }
}
