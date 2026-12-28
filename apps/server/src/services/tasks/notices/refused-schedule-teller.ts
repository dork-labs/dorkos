/**
 * Who hears that a schedule keeps being refused a tool, and when (DOR-4545).
 *
 * **When.** At the second refused run since the last good one, or at the first
 * when the schedule won't run again within about a day. Then nothing more until a
 * run does its job and a later one is refused. A failed run is neither: it has a
 * notice of its own, and it neither counts here nor ends the problem.
 *
 * **Who.** The agent the schedule runs as, when it can act: it can change the
 * task or ask for a rule. Otherwise the person, and only the person. A schedule
 * that is off, or waiting for approval, runs only when somebody presses Run now,
 * so its first refusal is told to the person.
 *
 * It runs inside the write that ends the run (`history/update-run-row.ts`), so
 * the ending, the count and what is told commit together, and a restart between
 * them cannot lose or repeat any of it.
 *
 * @module services/tasks/notices/refused-schedule-teller
 */
import { randomUUID } from 'node:crypto';
import { Cron } from 'croner';
import type { Db } from '@dorkos/db';
import type { Task, TaskRun } from '@dorkos/shared/types';
import type { TaskStore } from '../task-store.js';
import type { RefusalRef, RefusedScheduleWake } from '../../runs/effects/refused-schedule.js';
import { readRefusalProblem, writeRefusalProblem, type RefusalProblem } from './refusal-problem.js';

/** A schedule that runs again within this long is told about at its second refusal, not its first. */
const SOON_MS = 26 * 60 * 60_000;

/** How many refused runs in a row it takes when the schedule runs again soon. */
const REFUSALS_TO_TELL = 2;

/** The most of these turns one agent gets in a UTC day, the number its to-dos get. */
const TURNS_PER_DAY = 10;

/** How many of a schedule's newest runs are looked at for one that did its job. */
const RECENT_RUNS = 20;

/** The most chats walked up from the one that made a schedule. */
const MAX_HOPS = 64;

/** What the teller reads and writes, wired at startup. */
export interface RefusedScheduleTellerDeps {
  db: Db;
  store: Pick<TaskStore, 'getTask' | 'listRuns' | 'runNotices'>;
  /** Whether an agent is registered and not paused, so a turn of its can start. */
  agentCanAct: (agentId: string) => boolean;
  /** How many of these wakes an agent was sent since a moment (epoch ms). */
  wakesSince: (agentId: string, since: number) => number;
  /** The chat that started a chat, or `null`. */
  startedBy: (sessionId: string) => string | null;
  /** What started a chat, as its row keeps it. */
  launchOrigin: (sessionId: string) => string | null;
  /** Save the agent's wake, and who started its chat, in the caller's transaction. */
  wakeAgent: (wake: RefusedScheduleWake, run: TaskRun) => void;
  /** Save the person's notice, in the caller's transaction. */
  tellPerson: (ref: RefusalRef) => void;
  /** The clock, epoch ms. */
  now?: () => number;
}

/** Counts a schedule's refused runs, and tells somebody once per problem. */
export class RefusedScheduleTeller {
  /**
   * Hold what it reads and writes; {@link observe} starts it.
   *
   * @param deps - The store, the agents, and the two ways of telling.
   */
  constructor(private readonly deps: RefusedScheduleTellerDeps) {}

  /** Hear every run's ending, inside the write that records it. */
  observe(): void {
    this.deps.store.runNotices.ending = (run) => this.ended(run);
  }

  private ended(run: TaskRun): void {
    if (run.status !== 'needs_attention' && run.status !== 'completed') return;
    const { db } = this.deps;
    const before = readRefusalProblem(db, run.scheduleId);
    if (run.status === 'completed') {
      // An older run that overlapped the refused one says nothing about it.
      if (before && run.id > before.lastRunId) writeRefusalProblem(db, run.scheduleId, null);
      return;
    }
    const task = this.deps.store.getTask(run.scheduleId);
    if (!task) return;
    // A slow older run, refused after a newer one did its job, says nothing new.
    if (this.newerRunDidItsJob(run)) return;
    const problem = counted(before, run.id);
    const due =
      !problem.told &&
      (isOn(task)
        ? problem.refusals >= REFUSALS_TO_TELL || !this.runsSoon(task)
        : run.trigger === 'manual');
    if (due) this.tell(task, run, problem.id);
    writeRefusalProblem(db, task.id, { ...problem, told: problem.told || due });
  }

  private tell(task: Task, run: TaskRun, problemId: string): void {
    const ref = { scheduleId: task.id, runId: run.id, problemId };
    const { agentId } = task;
    if (agentId && this.agentCanFix(task, run, agentId)) {
      this.deps.wakeAgent({ ...ref, agentId, sessionId: randomUUID() }, run);
    } else {
      this.deps.tellPerson(ref);
    }
  }

  private agentCanFix(task: Task, run: TaskRun, agentId: string): boolean {
    if (!isOn(task)) return false;
    // Its file changed, so it runs held until a person approves the file.
    if (run.cappedAt) return false;
    if (!this.deps.agentCanAct(agentId)) return false;
    if (this.madeInSuchATurn(task)) return false;
    const today = new Date(this.now()).setUTCHours(0, 0, 0, 0);
    return this.deps.wakesSince(agentId, today) < TURNS_PER_DAY;
  }

  private newerRunDidItsJob(run: TaskRun): boolean {
    return this.deps.store
      .listRuns({ taskId: run.scheduleId, limit: RECENT_RUNS })
      .some((other) => other.status === 'completed' && other.id > run.id);
  }

  /** Whether a turn like the one this would start, or a chat it started, made the schedule. */
  private madeInSuchATurn(task: Task): boolean {
    const seen = new Set<string>();
    let chat = task.proposedBySessionId ?? null;
    while (chat && !seen.has(chat) && seen.size < MAX_HOPS) {
      if (this.deps.launchOrigin(chat) === 'refused-schedule') return true;
      seen.add(chat);
      chat = this.deps.startedBy(chat);
    }
    return false;
  }

  /** Whether the schedule's own timer runs it again within {@link SOON_MS}. */
  private runsSoon(task: Task): boolean {
    if (!task.cron || task.runOnce) return false;
    try {
      const from = new Date(this.now());
      const next = new Cron(task.cron, {
        paused: true,
        timezone: task.timezone ?? undefined,
      }).nextRun(from);
      return next !== null && next.getTime() - from.getTime() <= SOON_MS;
    } catch {
      return false;
    }
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}

/** The problem with one more refused run counted. */
function counted(before: RefusalProblem | undefined, runId: string): RefusalProblem {
  if (!before) return { id: runId, refusals: 1, lastRunId: runId, told: false };
  return {
    ...before,
    refusals: before.refusals + 1,
    lastRunId: runId > before.lastRunId ? runId : before.lastRunId,
  };
}

/**
 * Whether a schedule is on and allowed to run by its timer.
 *
 * @param task - The schedule.
 */
export function isOn(task: Pick<Task, 'enabled' | 'status'>): boolean {
  return task.enabled && task.status === 'active';
}
