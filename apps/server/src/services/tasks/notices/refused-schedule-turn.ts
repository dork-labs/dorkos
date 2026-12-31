/**
 * What the turn about a refused schedule is made of (DOR-4545), read when it
 * starts rather than when it was saved: whether it is still owed, its words, the
 * level it is held to and the marks it carries. The run record asks for these
 * through {@link RefusedSchedules}, which startup hands it.
 *
 * The words are DorkOS's own. The only data in them is the schedule's name, the
 * ids, and the names of the refused tools; never the run's output, its errors,
 * the schedule's prompt or a command.
 *
 * @module services/tasks/notices/refused-schedule-turn
 */
import { eq } from 'drizzle-orm';
import { pulseRuns, type Db } from '@dorkos/db';
import type { TurnPermissionBound, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { Task, TaskRun } from '@dorkos/shared/types';
import { scheduleNoticeName } from '@dorkos/shared/schedule-notice-copy';
import type {
  RefusalRef,
  RefusedSchedules,
  RefusedScheduleTurn,
  RefusedScheduleWake,
} from '../../runs/effects/refused-schedule.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import { launchFacts } from '../../core/computer-reads/computer-reads.js';
import { logger } from '../../../lib/logger.js';
import { notedRefusalMarks, noteScheduleStart } from '../approvals/run-marks.js';
import { readRefusedToolsColumn } from '../history/run-cap-column.js';
import type { TaskStore } from '../task-store.js';
import { readRefusalProblem, writeRefusalProblem } from './refusal-problem.js';
import { isOn } from './refused-schedule-teller.js';

/** The only tool names shown; anything else is "another tool". */
const PLAIN_TOOL_NAME = /^[A-Za-z0-9_.:-]{1,64}$/;

/** The most tools named. */
const MAX_TOOLS = 5;

/** What the turn is read from, wired at startup. */
export interface RefusedScheduleTurnDeps {
  db: Db;
  /** The task store, read at call time: it is built after the run record. */
  store: () => TaskStore | undefined;
  /** A registered agent's home, or `undefined` when it is gone. */
  agentHome: (agentId: string) => string | undefined;
  /** Whether an agent is paused. */
  paused: (agentId: string) => boolean;
  /** The audit trail. */
  audit: (line: RecordAuditInput) => void;
  /** Writes the person's notice for one refused run. */
  notify: (
    run: TaskRun,
    task: Task,
    onStored: Parameters<RefusedSchedules['tellPerson']>[1]
  ) => Promise<{ deduped?: boolean }>;
}

/**
 * The tasks domain's half of a refused schedule's effects.
 *
 * @param deps - The stores, the agents, the audit trail and the notice.
 */
export function refusedSchedules(deps: RefusedScheduleTurnDeps): RefusedSchedules {
  /** The schedule, while its problem is the one being told about. */
  const owed = (ref: RefusalRef): { task: Task; refusals: number } | string => {
    const task = deps.store()?.getTask(ref.scheduleId);
    if (!task) return 'schedule_gone';
    const problem = readRefusalProblem(deps.db, ref.scheduleId);
    if (problem?.id !== ref.problemId) return 'ran_well_since';
    return { task, refusals: problem.refusals };
  };
  /** Tell nobody, and forget the problem: a refusal after this is counted from the start. */
  const letGo = (ref: RefusalRef, reason: string): { kind: 'over'; reason: string } => {
    writeRefusalProblem(deps.db, ref.scheduleId, null);
    return { kind: 'over', reason };
  };
  const words = (wake: RefusedScheduleWake): string | undefined => {
    const still = owed(wake);
    if (typeof still === 'string') return undefined;
    noteScheduleStart(still.task, wake.sessionId);
    return refusedScheduleWords(still.task, still.refusals, refusedRunOf(deps.db, wake.runId));
  };
  return {
    async power(wake) {
      const agent = deps.agentHome(wake.agentId);
      if (agent === undefined) return undefined;
      try {
        const facts = await launchFacts({ agent, newChat: {} });
        return {
          level: facts?.level ?? 'runtime-default',
          ...(facts?.runtimeKnown ? { runtime: facts.runtime } : {}),
        };
      } catch (err) {
        logger.warn('[tasks] could not read an agent’s level; holding its turn to the default', {
          error: err instanceof Error ? err.message : String(err),
        });
        return { level: 'runtime-default' };
      }
    },
    look(wake, power) {
      const still = owed(wake);
      if (typeof still === 'string') return { kind: 'over', reason: still };
      const { task, refusals } = still;
      if (!isOn(task)) return letGo(wake, 'schedule_off');
      if (task.agentId !== wake.agentId) return letGo(wake, 'another_agent');
      if (!power) return { kind: 'person', reason: 'agent_gone' };
      if (deps.paused(wake.agentId)) return { kind: 'person', reason: 'agent_paused' };
      const run = refusedRunOf(deps.db, wake.runId);
      const marks = notedRefusalMarks(deps.store()!, task, run, wake.sessionId);
      return {
        kind: 'turn',
        turn: {
          content: refusedScheduleWords(task, refusals, run),
          permissionCeiling: [power.level, marks.permissionCeiling].flatMap(boundsOf),
          outsider: marks.carriedMarks?.outsider === true,
          ...(power.runtime !== undefined ? { runtime: power.runtime } : {}),
        },
      };
    },
    words,
    started(wake, turn) {
      deps.audit(startedLine(wake, turn, deps.store()?.getTask(wake.scheduleId)));
    },
    async tellPerson(ref, onStored) {
      const still = owed(ref);
      if (typeof still === 'string') return 'gone';
      const run = deps.store()?.getRun(ref.runId) ?? prunedRun(ref);
      // Switched off since, by somebody who no longer needs it. One somebody ran by hand
      // while it was off is told about all the same.
      if (!isOn(still.task) && run.trigger !== 'manual') {
        letGo(ref, 'schedule_off');
        return 'gone';
      }
      return deps.notify(run, still.task, onStored);
    },
  };
}

/** A ceiling as the bounds it is made of. */
function boundsOf(ceiling: TurnPermissionCeiling | undefined): readonly TurnPermissionBound[] {
  if (ceiling === undefined) return [];
  return Array.isArray(ceiling) ? ceiling : [ceiling as TurnPermissionBound];
}

/** What the words and the marks read of the refused run, or `undefined` once it is pruned. */
function refusedRunOf(db: Db, runId: string) {
  return db.select().from(pulseRuns).where(eq(pulseRuns.id, runId)).get();
}

/** What is still known of a refused run once history dropped it: that it was refused. */
function prunedRun(ref: RefusalRef): TaskRun {
  return {
    id: ref.runId,
    scheduleId: ref.scheduleId,
    status: 'needs_attention',
    trigger: 'scheduled',
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    outputSummary: null,
    error: null,
    sessionId: null,
    resolvedRuntime: null,
    resolvedModel: null,
    refusedTools: null,
    outcome: null,
    scheduledFor: null,
    missedTicks: null,
    createdAt: new Date().toISOString(),
  };
}

/** The refused tools a person or an agent is shown: known shapes only, each once. */
function toolNames(stored: string | null | undefined): string[] {
  const tools = readRefusedToolsColumn(stored ?? null).tools ?? [];
  const shown = tools.map((tool) => (PLAIN_TOOL_NAME.test(tool) ? tool : 'another tool'));
  return [...new Set(shown)].slice(0, MAX_TOOLS);
}

/**
 * What the agent reads.
 *
 * @param task - Its schedule.
 * @param refusals - How many runs have been refused since the last good one.
 * @param run - The refused run, or `undefined` once history dropped it.
 * @internal Exported for testing.
 */
export function refusedScheduleWords(
  task: Pick<Task, 'id' | 'name' | 'displayName' | 'packageOwned' | 'runOnce'>,
  refusals: number,
  run: { sessionId: string | null; refusedTools: string | null } | undefined
): string {
  const name = scheduleNoticeName(task).replaceAll('"', '');
  const refused =
    refusals === 1
      ? `Your schedule "${name}" (id ${task.id}) was refused a tool on its last run`
      : `Your schedule "${name}" (id ${task.id}) keeps being refused a tool: ${refusals} runs so far`;
  const tools = toolNames(run?.refusedTools);
  const editing = task.packageOwned
    ? 'It came with a package, so its instructions can’t be edited here.'
    : 'Change what it does, so it no longer needs the tool.';
  return [
    'This message is from DorkOS. No person wrote it.',
    `${refused}. Nobody was there to approve it.`,
    ...(tools.length > 0 ? [`Refused: ${tools.join(', ')}.`] : []),
    ...(run?.sessionId
      ? [`To see what happened, read the run’s chat (${run.sessionId}) with \`chat_read\`.`]
      : []),
    [
      'Fix it with `tasks_update`, in one of two ways:',
      `- ${editing}`,
      '- Or ask for a rule with `requestedAllow`. A person has to approve it. Ask for the one ' +
        'exact command, not a prefix. If you can’t tell which, change the task.',
    ].join('\n'),
    ...(task.runOnce
      ? [
          'It runs only once, so fixing it does not run it again. If the work still matters, do it another way.',
        ]
      : []),
    'The person has not been told. You get this once: nothing more until a run works and a ' +
      'later one is refused.',
  ].join('\n\n');
}

/** The audit line for a wake that made its turn. */
function startedLine(
  wake: RefusedScheduleWake,
  turn: RefusedScheduleTurn,
  task: Task | null | undefined
): RecordAuditInput {
  return {
    source: { surface: 'system' },
    action: 'tasks.refusals_told',
    operation: 'execute',
    outcome: 'ok',
    target: {
      type: 'schedule',
      id: wake.scheduleId,
      name: task ? scheduleNoticeName(task) : wake.scheduleId,
    },
    change: [
      { field: 'agent', after: wake.agentId },
      { field: 'run', after: wake.runId },
      { field: 'level', after: turn.permissionCeiling },
      { field: 'outsider', after: turn.outsider },
      { field: 'personTold', after: false },
    ],
    summary: 'DorkOS told an agent that its schedule keeps being refused a tool.',
  };
}
