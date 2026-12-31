/**
 * The app's scheduled-task reads (DOR-4978), as capabilities the mount serves on
 * the paths the app always used (ADR 261123-170830):
 *
 * - `tasks.view_list`: `GET /api/tasks`: every schedule, with its next runs, a
 *   page at a time in the list's own order (DOR-4982).
 * - `tasks.view_runs`: `GET /api/tasks/runs`: runs, newest first, a page at a
 *   time on `[createdAt, id]`, cut in SQL. Rows differ by reader (an agent
 *   reads only its own schedules' runs), so its cursor is sealed to the reader.
 * - `tasks.view_run`: `GET /api/tasks/runs/{id}`: one run.
 * - `tasks.view_connector_reads`: `GET /api/tasks/{id}/connector-reads`: what each read from
 *   a connected app the schedule's file asks for matches for the owner now (DOR-4832). A
 *   person's read only, behind the person bar: it names the owner's accounts.
 *
 * ## Who may read what
 *
 * Anyone in the space, agents included, in the Tasks area like the agents' own
 * `tasks_list` and `tasks_get_run_history`. What each reader gets:
 *
 * - The list gives a pending schedule's folder rules and where its run would
 *   land only to a caller that clears the agent bar (`context.request.clearsAgentBar`),
 *   as the hand route did: agent config reads withhold them too. A call with
 *   no HTTP request never clears it.
 * - Runs, to an agent, are only its own schedules' and global ones', as
 *   `tasks_get_run_history` answers in a chat (DOR-4600): a run's summary is
 *   that run's own words, and its chat is another agent's work. An agent whose
 *   token DorkOS can't resolve reads global schedules' runs only. A run outside
 *   that reach answers as if it were not there. A turn whose reads are narrowed
 *   gets no summaries. Unlike `tasks_get_run_history`, the HTTP read has no
 *   exception for a Full-autonomy turn (`readsOthers`): an HTTP call carries no turn.
 * - The list itself shows an agent every schedule, as the hand route and
 *   `tasks_list` always have.
 *
 * @module services/tasks/view/task-view-capabilities
 */
import { z } from 'zod';
import { PageQuerySchema, nextCursorOutput } from '@dorkos/shared/paging';
import {
  ListTaskRunsQuerySchema,
  TaskRunPageSchema,
  TaskRunSchema,
  TaskSchema,
  TaskTemplateSchema,
  TaskConnectorReadsResponseSchema,
  type Task,
  type TaskConnectorRead,
  type TaskRun,
  type TaskTemplate,
} from '@dorkos/shared/schemas';
import { type CapabilityHandlerContext } from '../../core/capabilities/index.js';
import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { callerReaderKey } from '../../../lib/paging/caller-reader-key.js';
import {
  assertPageCursor,
  encodePageCursor,
  openPageCursor,
  pageInOwnOrder,
} from '../../../lib/paging/keyset-page.js';
import { recordSchedulesRead, withRunReadMark, type RunTimes } from '../history/run-read-marks.js';

/** What the task reads ask, over the running Tasks service (`routes/task-view-reader.ts`). */
export interface TaskViewReader {
  /**
   * Every schedule, presented as the app reads it.
   *
   * @param person - Whether the caller clears the agent bar, which adds each
   *   pending schedule's folder rules and where its run would land.
   */
  listTasks(person: boolean): Promise<Task[]>;
  /** Each schedule's id and the agent it belongs to, or `null` for a global one. */
  scheduleOwners(): ReadonlyMap<string, string | null>;
  /** Runs, newest first. */
  listRuns(filter: {
    taskId?: string;
    taskIds?: readonly string[];
    status?: string;
    limit: number;
    /** Only runs after this one: its `[createdAt, id]`. */
    after?: readonly [createdAt: string, id: string];
  }): TaskRun[];
  /** One run, or `null`. */
  getRun(id: string): TaskRun | null;
  /** The Mesh id of the agent whose home is `agentPath`, or `undefined`. */
  agentIdOfHome(agentPath: string): string | undefined;
  /** The schedule templates in the data directory, for the template gallery. */
  templates(): Promise<TaskTemplate[]>;
  /** What each of a schedule's connector read requests matches now, or `null` for no schedule. */
  connectorReads(taskId: string): Promise<TaskConnectorRead[] | null>;
  /** Whether a run's words may hold outside words, by its own turns; absent, every run read marks. */
  runHoldsOutsideText?(run: RunTimes): boolean;
}

/** Set when Tasks starts; absent, the reads say Tasks is not running. */
let reader: TaskViewReader | undefined;

/**
 * Teach the task reads where to read from.
 *
 * @param next - The reader, or `undefined` when Tasks stops.
 */
export function setTaskViewReader(next: TaskViewReader | undefined): void {
  reader = next;
}

/** The reader, or the refusal a server without Tasks answers. */
function readerOrRefuse(): TaskViewReader {
  if (!reader) {
    throw new CapabilityToolError({
      code: 'TASKS_UNAVAILABLE',
      error: 'Scheduled tasks are not running on this server.',
    });
  }
  return reader;
}

/** What a request naming a schedule that is not there is told. */
const TASK_NOT_FOUND = { code: 'TASK_NOT_FOUND', error: 'No scheduled task has that id.' } as const;

/** What a program key asking for a schedule's connected-app reads is told. */
const READS_PERSON_ONLY = {
  code: 'TASK_CONNECTOR_READS_PERSON_ONLY',
  error: 'Only a person sees a schedule’s connected-app reads.',
} as const;

/** What the person bar says to an agent asking for a schedule's connected-app reads. */
const CONNECTOR_READS_PERSON_COPY = {
  code: 'person_only',
  subject: 'a schedule’s connected-app reads',
  agent: 'Only a person sees and approves a schedule’s connected-app reads, on its card.',
} as const;

/** What a request naming a run that is not there, or not the caller's to read, is told. */
const RUN_NOT_FOUND = { code: 'TASK_RUN_NOT_FOUND', error: 'No run has that id.' } as const;

/**
 * Which schedules' runs the caller may read: every one (`undefined`) for anyone
 * but an agent, else the calling agent's own and the global ones.
 */
function readableSchedules(
  view: TaskViewReader,
  context: CapabilityHandlerContext
): ReadonlySet<string> | undefined {
  if (!context.identity && !context.agentIdentityPresented) return undefined;
  const caller = context.identity ? view.agentIdOfHome(context.identity.agentPath) : undefined;
  // Only schedules that still exist: an agent never reads a deleted schedule's runs, which is
  // stricter than `tasks_get_run_history` (it allows an unknown schedule) on purpose.
  const readable = new Set<string>();
  for (const [id, owner] of view.scheduleOwners()) {
    if (owner === null || (caller !== undefined && owner === caller)) readable.add(id);
  }
  return readable;
}

/** A run as this caller reads it: no summary on a turn whose reads are narrowed. */
function asRead(run: TaskRun, context: CapabilityHandlerContext): TaskRun {
  if (!context.narrowedReads) return run;
  const { outputSummary: _left, ...rest } = run;
  return { ...rest, outputSummary: null };
}

/** The reader's run check, bound to it, or `undefined` when it has none. */
function holdsOf(view: TaskViewReader) {
  return view.runHoldsOutsideText?.bind(view);
}

/** Why these reads sit in the Tasks area. */
const AREA_NOTE = 'reads schedules and runs, as the agents’ own tasks_ tools do';

/** The app's task reads; served whether or not Tasks runs, which they then say. */
export const taskViewDomain: CapabilityDomain = {
  name: 'tasks',
  capabilities: [
    defineCapability({
      id: 'tasks.view_list',
      title: 'Read the Schedules page',
      description:
        'Every scheduled task, with its next run and, while one waits for approval, a preview ' +
        'of the few after it, a page at a time in the list’s own order: pass `nextCursor` back ' +
        'as `cursor` for the next page. A task made or deleted while paging can repeat or be ' +
        'missed. Agents usually use `tasks_list`.',
      tier: 'observe',
      area: 'tasks',
      areaNote: AREA_NOTE,
      input: PageQuerySchema,
      output: z.object({ tasks: z.array(TaskSchema), nextCursor: nextCursorOutput }),
      surfaces: { http: { method: 'get', path: '/api/tasks' } },
      invoke: async (_deps, input, context) => {
        // Every reader sees every schedule; only a person's rows carry more
        // fields, so the list name says which, and the cursor stays plain.
        const person = context.request?.clearsAgentBar === true;
        const list = `tasks:${person ? 'person' : 'agent'}`;
        assertPageCursor(list, input.cursor, invalidCursor);
        const tasks = await readerOrRefuse().listTasks(person);
        const page = pageInOwnOrder(list, tasks, (task) => task.id, input, invalidCursor);
        recordSchedulesRead(context, page.items);
        return { tasks: page.items, nextCursor: page.nextCursor };
      },
    }),
    defineCapability({
      id: 'tasks.view_runs',
      title: 'List scheduled task runs',
      description:
        'Runs of scheduled tasks, newest first, by schedule or status, a page at a time: pass ' +
        '`nextCursor` back as `cursor`, with the same filters, for the next page. An agent ' +
        'reads only its own schedules’ runs and global ones’. Agents usually use ' +
        '`tasks_get_run_history`.',
      tier: 'observe',
      area: 'tasks',
      areaNote: AREA_NOTE,
      input: z.object(ListTaskRunsQuerySchema.shape),
      output: TaskRunPageSchema,
      surfaces: { http: { method: 'get', path: '/api/tasks/runs' } },
      invoke: async (_deps, { scheduleId, status, cursor, limit }, context) => {
        const view = readerOrRefuse();
        // Bound to the filters and sealed to the reader: a page can stop on a
        // run another reader may not read.
        const list = `tasks:runs:${scheduleId ?? ''}:${status ?? ''}`;
        const sealedFor = callerReaderKey(context);
        const after =
          cursor === undefined ? undefined : openPageCursor(list, cursor, invalidCursor, sealedFor);
        const none = withRunReadMark({ runs: [], nextCursor: null }, [], holdsOf(view), {
          tool: 'tasks.view_runs',
          caller: context,
        });
        const readable = readableSchedules(view, context);
        if (readable && scheduleId !== undefined && !readable.has(scheduleId)) return none;
        if (readable && readable.size === 0) return none;
        const runs = view.listRuns({
          ...(scheduleId !== undefined ? { taskId: scheduleId } : {}),
          ...(readable ? { taskIds: [...readable] } : {}),
          ...(status !== undefined ? { status } : {}),
          limit: limit + 1,
          ...(after ? { after } : {}),
        });
        const page = runs.slice(0, limit);
        const last = page.at(-1);
        const answer = {
          runs: page.map((run) => asRead(run, context)),
          nextCursor:
            runs.length > limit && last
              ? encodePageCursor(list, [last.createdAt, last.id], sealedFor)
              : null,
        };
        return withRunReadMark(answer, page, holdsOf(view), {
          tool: 'tasks.view_runs',
          caller: context,
        });
      },
    }),
    defineCapability({
      id: 'tasks.view_run',
      title: 'Open a scheduled task run',
      description: 'One run of a scheduled task. An agent reads only its own and global ones.',
      tier: 'observe',
      area: 'tasks',
      areaNote: AREA_NOTE,
      input: z.object({ id: z.string().min(1).describe('The run.') }),
      output: TaskRunSchema,
      surfaces: { http: { method: 'get', path: '/api/tasks/runs/{id}' } },
      invoke: async (_deps, { id }, context) => {
        const view = readerOrRefuse();
        const run = view.getRun(id);
        const readable = readableSchedules(view, context);
        if (!run || (readable && !readable.has(run.scheduleId))) {
          throw new CapabilityToolError(RUN_NOT_FOUND);
        }
        return withRunReadMark(asRead(run, context), [run], holdsOf(view), {
          tool: 'tasks.view_run',
          caller: context,
        });
      },
    }),
    defineCapability({
      id: 'tasks.view_connector_reads',
      title: 'See what a schedule’s connected-app reads match',
      description:
        'Each read from a connected app the schedule’s file asks for, as it matches the owner’s ' +
        'grants now: the account and the exact operation version, or why it can’t be approved.',
      tier: 'observe',
      area: 'tasks',
      areaNote: 'a person’s own accounts, shown before they approve a schedule’s reads',
      input: z.object({ id: z.string().min(1).describe('The schedule.') }),
      output: TaskConnectorReadsResponseSchema,
      surfaces: {
        http: {
          method: 'get',
          path: '/api/tasks/{id}/connector-reads',
          audience: 'person',
          callerBar: 'person',
          personCopy: CONNECTOR_READS_PERSON_COPY,
        },
      },
      invoke: async (_deps, { id }, context) => {
        // A program key passes the person bar with login off; account names stay the person's.
        if (context.personBar?.caller !== 'person')
          throw new CapabilityToolError(READS_PERSON_ONLY);
        const reads = await readerOrRefuse().connectorReads(id);
        if (!reads) throw new CapabilityToolError(TASK_NOT_FOUND);
        return { reads };
      },
    }),
    defineCapability({
      id: 'tasks.list_templates',
      title: 'List the schedule templates',
      description:
        'The schedule templates a new task can start from, each with its prompt and cron, as ' +
        'the template gallery shows them. A template with an unreadable schedule offers no cron.',
      tier: 'observe',
      // No area, as the hand route asked none: a template is a starting point, not a task.
      area: null,
      areaNote: 'reading the starting points DorkOS ships for a new schedule',
      input: z.object({}),
      output: z.array(TaskTemplateSchema),
      surfaces: { http: { method: 'get', path: '/api/tasks/templates' } },
      invoke: async () => readerOrRefuse().templates(),
    }),
  ],
};
