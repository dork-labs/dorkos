/**
 * CLI handlers for `dorkos run show` (`runs.get`, `GET /api/runs/{runId}`) and
 * `dorkos run stop` (`runs.halt`, `POST /api/runs/{runId}/halt`), spec
 * `send-to-an-agent` §9.1, §9.3, §9.6: read a run `dorkos ask` started, or stop it.
 *
 * @module commands/ask/run-commands
 */
import { parseArgs } from 'node:util';
import type { RunHaltAnswer, RunRead } from '@dorkos/shared/agent-send-schemas';
import { apiCall } from '../../lib/api-client.js';
import { printJson } from '../../lib/operator-output.js';
import { rethrowUnknownOption } from '../../lib/parse-args-error.js';
import { plainFor } from './plain-text.js';
import { runIdOf } from './run-follow.js';
import { printSendError, refuseWithheldToken } from './send-error.js';

/** Help text for `dorkos run`. */
export const RUN_HELP = `Usage: dorkos run <show|stop> <run> [options]

Read or stop a run that dorkos ask started.

Commands:
  show <run>             Its status, how it ended, and its reply
  stop <run>             Stop it, whether it waits or runs

Options:
      --json             Print raw JSON

Examples:
  dorkos run show dork:turn:<id>
  dorkos run stop dork:turn:<id>`;

/** Parsed arguments for `dorkos run show` and `dorkos run stop`. */
interface RunArgs {
  runId: string;
  json: boolean;
}

/** Parse the argv slice after `dorkos run <show|stop>`. */
function parseRunArgs(sub: 'show' | 'stop', rawArgs: string[]): RunArgs {
  const usage = `Usage: dorkos run ${sub} <run> [--json]`;
  let parsed;
  try {
    parsed = parseArgs({
      args: rawArgs,
      options: { json: { type: 'boolean', default: false } },
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    rethrowUnknownOption(err, `run ${sub}`, usage);
  }
  const [run, ...extra] = parsed.positionals;
  if (run === undefined || extra.length > 0) throw new Error(`Name one run.\n${usage}`);
  const runId = runIdOf(run);
  if (runId === null) throw new Error(`'${run}' is not a run. Use its dork:turn: reference.`);
  return { runId, json: Boolean(parsed.values.json) };
}

/** Print a run as a person reads it: its facts, then its reply. */
function printRun(read: RunRead): void {
  const waiting = read.waiting ? ` (waiting: ${read.waiting.replaceAll('_', ' ')})` : '';
  console.log(`Run:     ${read.run}`);
  if (read.agent) console.log(`Agent:   ${read.agent}`);
  console.log(`Chat:    ${read.chat}`);
  console.log(`Status:  ${read.status}${waiting}`);
  if (read.ending) console.log(`Ended:   ${read.ending}`);
  if (!read.reply) return;
  console.log('');
  console.log(plainFor(read.reply.text ?? '(The agent wrote no reply.)', process.stdout));
  if (read.reply.truncated) console.log('(The reply was cut short. The chat has all of it.)');
  if (read.reply.moreInChat)
    console.log('(The agent wrote more in this run. The chat has the rest.)');
}

/** Implements `dorkos run show`. */
async function runShow(args: RunArgs): Promise<number> {
  const read = await apiCall<RunRead>('GET', `/api/runs/${args.runId}`);
  if (args.json) printJson(read);
  else printRun(read);
  return 0;
}

/**
 * Implements `dorkos run stop`: 0 when this call stopped it, or when the run is
 * still starting and its stop is saved for then; else 1 with why.
 */
async function runStop(args: RunArgs): Promise<number> {
  const answer = await apiCall<RunHaltAnswer>('POST', `/api/runs/${args.runId}/halt`, {});
  if (args.json) printJson(answer);
  else if (answer.stopped) console.log(`Stopped ${answer.run}.`);
  else if (answer.note) console.log(answer.note);
  else if (answer.status === 'settled') console.log('Not stopped: the run had already ended.');
  else console.log(`Not stopped: it is ${answer.status}.`);
  return answer.stopped || answer.status === 'starting' ? 0 : 1;
}

/**
 * Route `dorkos run <subcommand>`.
 *
 * @param subArgs - Argv after `run`.
 * @returns The intended process exit code.
 */
export async function runRunDispatcher(subArgs: string[]): Promise<number> {
  const [sub, ...rest] = subArgs;
  if (sub === undefined || sub === '--help' || sub === '-h' || sub === 'help') {
    console.log(RUN_HELP);
    return sub === undefined ? 1 : 0;
  }
  if (sub !== 'show' && sub !== 'stop') {
    console.error(`Unknown run command: ${sub}\n\n${RUN_HELP}`);
    return 1;
  }
  let args: RunArgs;
  try {
    args = parseRunArgs(sub, rest);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  if (refuseWithheldToken()) return 1;
  try {
    return sub === 'show' ? await runShow(args) : await runStop(args);
  } catch (err) {
    printSendError(err);
    return 1;
  }
}
