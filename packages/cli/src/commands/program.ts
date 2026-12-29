/**
 * CLI handler for `dorkos program list` (spec `send-to-an-agent` §8.3,
 * DOR-5313): the owner's programs, from `GET /api/programs`.
 *
 * The one program verb: making, changing and revoking a program never happen
 * here. The list is the person's own, so it works only where the server
 * counts the caller as the person. A call that carries a key (the saved
 * `<dork home>/api-key` or `DORKOS_API_KEY`) is that program, and one from an
 * agent's shell carries its agent token; neither is the person, so both are
 * told where programs are managed: the app, in Settings. No answer carries a key, and this prints none.
 *
 * @module commands/program
 */
import { parseArgs } from 'node:util';
import {
  fullIncludesFiles,
  programLevelName,
  type ProgramListPage,
  type ProgramView,
} from '@dorkos/shared/program-schemas';
import { ApiError, apiCall } from '../lib/api-client.js';
import { printError, printJson, renderTable } from '../lib/operator-output.js';
import { rethrowUnknownOption } from '../lib/parse-args-error.js';

/** Help text for `dorkos program`. */
export const PROGRAM_HELP = `Usage: dorkos program list [options]

List your programs: your API keys, and what each may do.
Make, change or revoke a program in the app, in Settings.

Options:
      --limit <n>        How many to show, 1 to 200 (default: 50)
      --cursor <c>       The next page's cursor, from --json's nextCursor
      --json             Print raw JSON instead of a table

Examples:
  dorkos program list
  dorkos program list --json`;

/** What a key or an agent is told when the server says only a person may list programs. */
export const PROGRAMS_PERSON_ONLY = 'Programs are managed in the app, in Settings.';

/** Parsed arguments for `dorkos program list`. */
export interface ProgramListArgs {
  limit?: number;
  cursor?: string;
  json: boolean;
}

/**
 * Parse the argv slice after `dorkos program list`.
 *
 * @param rawArgs - Argv after `list`.
 */
export function parseProgramListArgs(rawArgs: string[]): ProgramListArgs {
  const usage = 'Usage: dorkos program list [--limit <n>] [--cursor <c>] [--json]';
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: rawArgs,
      options: {
        limit: { type: 'string' },
        cursor: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch (err) {
    rethrowUnknownOption(err, 'program list', usage);
  }
  const { values } = parsed;
  let limit: number | undefined;
  if (typeof values.limit === 'string') {
    const n = Number(values.limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) {
      throw new Error(`Invalid value for --limit: '${values.limit}' (1 to 200).\n${usage}`);
    }
    limit = n;
  }
  return {
    limit,
    cursor: typeof values.cursor === 'string' ? values.cursor : undefined,
    json: Boolean(values.json),
  };
}

/** A program's level, by the name an agent's Files & commands picker gives it. */
function levelText(program: ProgramView): string {
  return programLevelName(program.savedKey ? null : program.level);
}

/** What a program may read. */
function reachText(program: ProgramView): string {
  if (program.reach === 'own') return 'own chats';
  return program.carriedOver ? 'all chats (carried over)' : 'all chats';
}

/** Whether a program has files: its own switch, or Full autonomy with all chats. */
function filesText(program: ProgramView): string {
  const level = program.savedKey ? null : program.level;
  return program.files === true || fullIncludesFiles({ level, reach: program.reach })
    ? 'yes'
    : 'no';
}

/**
 * Implements `dorkos program list`.
 *
 * @param args - Parsed arguments.
 * @returns The intended process exit code.
 */
export async function runProgramList(args: ProgramListArgs): Promise<number> {
  try {
    const params = new URLSearchParams();
    if (args.limit !== undefined) params.set('limit', String(args.limit));
    if (args.cursor !== undefined) params.set('cursor', args.cursor);
    const qs = params.toString();
    const page = await apiCall<ProgramListPage>('GET', `/api/programs${qs ? `?${qs}` : ''}`);
    if (args.json) {
      printJson(page);
      return 0;
    }
    if (page.programs.length === 0) {
      console.log('No programs.');
      return 0;
    }
    const rows = page.programs.map((program) => [
      program.name + (program.savedKey ? ' (this command line)' : ''),
      levelText(program),
      program.wordsTrusted ? 'yes' : 'no',
      reachText(program),
      filesText(program),
      program.createdAt,
    ]);
    console.log(renderTable(['NAME', 'LEVEL', 'TRUSTED', 'READS', 'FILES', 'MADE'], rows));
    if (page.nextCursor) console.log(`More: --cursor ${page.nextCursor}`);
    return 0;
  } catch (err) {
    if (err instanceof ApiError && err.status === 403 && err.code === 'person_only') {
      console.error(PROGRAMS_PERSON_ONLY);
      return 1;
    }
    printError(err);
    return 1;
  }
}

/**
 * Route `dorkos program <subcommand>`.
 *
 * @param subArgs - Argv after `program`.
 * @returns The intended process exit code.
 */
export async function runProgramDispatcher(subArgs: string[]): Promise<number> {
  const [sub, ...rest] = subArgs;
  if (sub === undefined || sub === '--help' || sub === '-h' || sub === 'help') {
    console.log(PROGRAM_HELP);
    return sub === undefined ? 1 : 0;
  }
  if (sub !== 'list') {
    console.error(`Unknown program command: ${sub}\n\n${PROGRAM_HELP}`);
    return 1;
  }
  try {
    return await runProgramList(parseProgramListArgs(rest));
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}
