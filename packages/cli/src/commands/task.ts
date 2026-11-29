/**
 * CLI handlers for `dorkos task list|create|trigger|runs`.
 *
 * Thin HTTP wrappers over the running server's Tasks scheduler API:
 *
 * - `task list`            → `GET /api/tasks`
 * - `task create`          → `POST /api/tasks`
 * - `task trigger <id>`    → `POST /api/tasks/:id/trigger`
 * - `task runs`            → `GET /api/tasks/runs`
 *
 * Every verb accepts `--json` for raw machine output. Handlers return an exit
 * code rather than calling `process.exit` so `cli.ts` stays the single source of
 * truth for termination.
 *
 * @module commands/task
 */
import { parseArgs } from 'node:util';
import { apiCall } from '../lib/api-client.js';
import { readAllRows } from '../lib/read-all-pages.js';
import { printError, printJson, renderTable } from '../lib/operator-output.js';
import { rethrowUnknownOption } from '../lib/parse-args-error.js';

/** The most runs one page holds. */
const RUN_PAGE_MAX = 200;

/** Help text for `dorkos task` (no subcommand or `--help`). */
const TASK_USAGE = `Usage: dorkos task <subcommand> [options]

Manage scheduled tasks on the running DorkOS server.

Subcommands:
  list                       List every scheduled task
  create [options]           Create a scheduled task
  trigger <id>               Run a scheduled task now
  runs [options]             List recent runs

Options (all subcommands):
      --json   Print raw JSON instead of a table

create options:
      --name <name>          Scheduled task name (required)
      --description <text>   What the scheduled task does (required)
      --prompt <text>        The instruction the agent runs (required)
      --target <ref>         Agent id, or 'global' (required)
      --cron <expr>          Cron schedule (omit for a run-on-request task)
      --timezone <tz>        IANA timezone for the schedule
      --display-name <name>  Human-friendly name

runs options:
      --schedule <id>        Only runs for this scheduled task
      --status <status>      Filter by run status
      --limit <n>            Maximum runs to return

Examples:
  dorkos task list
  dorkos task create --name nightly --description "Nightly sweep" \\
    --prompt "Review open PRs" --target global --cron "0 2 * * *"
  dorkos task trigger 01J...
  dorkos task runs --limit 10 --json`;

/** A scheduled task as returned by `GET /api/tasks`. */
interface TaskSchedule {
  id: string;
  name: string;
  displayName?: string | null;
  cron?: string | null;
  enabled: boolean;
  status?: string;
  nextRun?: string | null;
}

/** Parsed arguments for `task create`. */
export interface TaskCreateArgs {
  name: string;
  description: string;
  prompt: string;
  target: string;
  cron?: string;
  timezone?: string;
  displayName?: string;
  /**
   * Which agent runtime the task's runs execute on (DOR-1615). Absent means
   * "whatever the task's agent runs on", which is the answer every scheduled
   * task gave before the flag existed.
   */
  runtime?: string;
  /** Which model its runs execute on, written the way the runtime names it. */
  model?: string;
  /** How hard the model thinks during a run. */
  effort?: string;
  json: boolean;
}

/** Parsed arguments for `task runs`. */
export interface TaskRunsArgs {
  scheduleId?: string;
  status?: string;
  limit?: number;
  json: boolean;
}

/** Read the `--json` flag off a parsed values object. */
function jsonOf(values: Record<string, unknown>): boolean {
  return Boolean(values.json);
}

/**
 * Parse the argv slice after `dorkos task create`.
 *
 * @param rawArgs - Argv after `create`.
 * @returns Typed {@link TaskCreateArgs}.
 */
export function parseTaskCreateArgs(rawArgs: string[]): TaskCreateArgs {
  const usage =
    'Usage: dorkos task create --name <name> --description <text> --prompt <text> --target <ref> ' +
    '[--cron <expr>] [--runtime <claude-code|codex|opencode>] [--model <id>] [--effort <level>]';
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: rawArgs,
      options: {
        name: { type: 'string' },
        description: { type: 'string' },
        prompt: { type: 'string' },
        target: { type: 'string' },
        cron: { type: 'string' },
        timezone: { type: 'string' },
        'display-name': { type: 'string' },
        runtime: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch (err) {
    rethrowUnknownOption(err, 'task create', usage);
  }
  const { values } = parsed;
  const name = typeof values.name === 'string' ? values.name : undefined;
  const description = typeof values.description === 'string' ? values.description : undefined;
  const prompt = typeof values.prompt === 'string' ? values.prompt : undefined;
  const target = typeof values.target === 'string' ? values.target : undefined;
  if (!name) throw new Error(`Missing required --name.\n${usage}`);
  if (!description) throw new Error(`Missing required --description.\n${usage}`);
  if (!prompt) throw new Error(`Missing required --prompt.\n${usage}`);
  if (!target) throw new Error(`Missing required --target.\n${usage}`);
  return {
    name,
    description,
    prompt,
    target,
    cron: typeof values.cron === 'string' ? values.cron : undefined,
    timezone: typeof values.timezone === 'string' ? values.timezone : undefined,
    displayName: typeof values['display-name'] === 'string' ? values['display-name'] : undefined,
    // Passed through unvalidated, deliberately. Which runtimes are registered
    // and which model ids they offer are the SERVER's questions — it holds the
    // registry and the catalogs, and it answers a bad value with a message
    // naming it. A second opinion here would go stale the day a runtime ships.
    runtime: typeof values.runtime === 'string' ? values.runtime : undefined,
    model: typeof values.model === 'string' ? values.model : undefined,
    effort: typeof values.effort === 'string' ? values.effort : undefined,
    json: jsonOf(values),
  };
}

/**
 * Parse the argv slice after `dorkos task runs`.
 *
 * @param rawArgs - Argv after `runs`.
 * @returns Typed {@link TaskRunsArgs}.
 */
export function parseTaskRunsArgs(rawArgs: string[]): TaskRunsArgs {
  const usage = 'Usage: dorkos task runs [--schedule <id>] [--status <status>] [--limit <n>]';
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: rawArgs,
      options: {
        schedule: { type: 'string' },
        status: { type: 'string' },
        limit: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch (err) {
    rethrowUnknownOption(err, 'task runs', usage);
  }
  const { values } = parsed;
  let limit: number | undefined;
  if (typeof values.limit === 'string') {
    const parsedLimit = Number(values.limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
      throw new Error(
        `Invalid value for --limit: '${values.limit}' (expected a positive integer).\n${usage}`
      );
    }
    limit = parsedLimit;
  }
  return {
    scheduleId: typeof values.schedule === 'string' ? values.schedule : undefined,
    status: typeof values.status === 'string' ? values.status : undefined,
    limit,
    json: jsonOf(values),
  };
}

/**
 * Implements `dorkos task list`.
 *
 * @param json - When true, print the raw schedules array as JSON.
 * @returns The intended process exit code.
 */
export async function runTaskList(json: boolean): Promise<number> {
  try {
    // The list comes in pages (DOR-4982); the command shows it whole.
    const schedules = await readAllRows<TaskSchedule>('/api/tasks', 'tasks');
    if (json) {
      printJson(schedules);
      return 0;
    }
    if (schedules.length === 0) {
      console.log('No scheduled tasks.');
      return 0;
    }
    const rows = schedules.map((s) => [
      s.displayName ?? s.name,
      s.id,
      s.cron ?? '(manual)',
      s.enabled ? 'on' : 'off',
      s.nextRun ?? '-',
    ]);
    console.log(renderTable(['NAME', 'ID', 'CRON', 'ENABLED', 'NEXT RUN'], rows));
    return 0;
  } catch (err) {
    printError(err);
    return 1;
  }
}

/**
 * Implements `dorkos task create`.
 *
 * @param args - Parsed create arguments.
 * @returns The intended process exit code.
 */
export async function runTaskCreate(args: TaskCreateArgs): Promise<number> {
  try {
    const body: Record<string, unknown> = {
      name: args.name,
      description: args.description,
      prompt: args.prompt,
      target: args.target,
    };
    if (args.cron) body.cron = args.cron;
    if (args.timezone) body.timezone = args.timezone;
    if (args.displayName) body.displayName = args.displayName;
    if (args.runtime) body.runtime = args.runtime;
    if (args.model) body.model = args.model;
    if (args.effort) body.effort = args.effort;
    const created = await apiCall<TaskSchedule>('POST', '/api/tasks', body);
    if (args.json) {
      printJson(created);
      return 0;
    }
    console.log(`Created scheduled task ${created.displayName ?? created.name} (${created.id})`);
    return 0;
  } catch (err) {
    printError(err);
    return 1;
  }
}

/**
 * Implements `dorkos task trigger <id>`.
 *
 * @param id - The schedule id to run now.
 * @param json - When true, print the raw `{ runId }` response as JSON.
 * @returns The intended process exit code.
 */
export async function runTaskTrigger(id: string, json: boolean): Promise<number> {
  try {
    const result = await apiCall<{ runId: string }>(
      'POST',
      `/api/tasks/${encodeURIComponent(id)}/trigger`
    );
    if (json) {
      printJson(result);
      return 0;
    }
    console.log(`Triggered scheduled task ${id}: run ${result.runId}`);
    return 0;
  } catch (err) {
    printError(err);
    return 1;
  }
}

/**
 * Implements `dorkos task runs`.
 *
 * @param args - Parsed runs arguments.
 * @returns The intended process exit code.
 */
export async function runTaskRuns(args: TaskRunsArgs): Promise<number> {
  try {
    // Runs come a page at a time, newest first (DOR-4982): `--limit` above one
    // page's 200 follows `nextCursor` until it has that many.
    type Run = { id: string; scheduleId: string; status: string; startedAt?: string | null };
    const runs: Run[] = [];
    let cursor: string | null | undefined;
    do {
      const params = new URLSearchParams();
      if (args.scheduleId) params.set('scheduleId', args.scheduleId);
      if (args.status) params.set('status', args.status);
      if (args.limit !== undefined) {
        params.set('limit', String(Math.min(args.limit - runs.length, RUN_PAGE_MAX)));
      }
      if (cursor) params.set('cursor', cursor);
      const qs = params.toString();
      const page = await apiCall<{ runs: Run[]; nextCursor: string | null }>(
        'GET',
        `/api/tasks/runs${qs ? `?${qs}` : ''}`
      );
      runs.push(...page.runs);
      cursor = page.nextCursor;
    } while (cursor && args.limit !== undefined && runs.length < args.limit);
    if (args.json) {
      printJson(runs);
      return 0;
    }
    if (runs.length === 0) {
      console.log('No runs yet.');
      return 0;
    }
    const rows = runs.map((r) => [r.id, r.scheduleId, r.status, r.startedAt ?? '-']);
    console.log(renderTable(['RUN ID', 'SCHEDULE', 'STATUS', 'STARTED'], rows));
    return 0;
  } catch (err) {
    printError(err);
    return 1;
  }
}

/**
 * Dispatch `dorkos task <subcommand>`.
 *
 * @param rawArgs - Argv after `task`.
 * @returns The intended process exit code.
 */
export async function runTaskDispatcher(rawArgs: string[]): Promise<number> {
  const subcommand = rawArgs[0];
  if (subcommand === undefined || subcommand === '--help' || subcommand === '-h') {
    console.log(TASK_USAGE);
    return subcommand === undefined ? 1 : 0;
  }

  try {
    if (subcommand === 'list') {
      const { values } = parseArgs({
        args: rawArgs.slice(1),
        options: { json: { type: 'boolean', default: false } },
        allowPositionals: false,
        strict: true,
      });
      return await runTaskList(jsonOf(values));
    }
    if (subcommand === 'create') {
      return await runTaskCreate(parseTaskCreateArgs(rawArgs.slice(1)));
    }
    if (subcommand === 'trigger') {
      const { values, positionals } = parseArgs({
        args: rawArgs.slice(1),
        options: { json: { type: 'boolean', default: false } },
        allowPositionals: true,
        strict: true,
      });
      const id = positionals[0];
      if (!id) {
        console.error('Error: missing required <id>.\nUsage: dorkos task trigger <id>');
        return 1;
      }
      return await runTaskTrigger(id, jsonOf(values));
    }
    if (subcommand === 'runs') {
      return await runTaskRuns(parseTaskRunsArgs(rawArgs.slice(1)));
    }
  } catch (err) {
    printError(err);
    return 1;
  }

  console.error(`Unknown task subcommand: ${subcommand}\n${TASK_USAGE}`);
  return 1;
}
