import { RunNoticeObserver } from './notices/run-notice-observer.js';
import {
  INTERRUPTED_BY_RESTART,
  updateRunRow,
  type RunEndingFields,
  type RunUpdate,
} from './history/update-run-row.js';
import { eq, ne, desc, and, count, inArray, notInArray, lt, isNull, sql } from 'drizzle-orm';
import {
  pulseSchedules,
  pulseRuns,
  pulseDispatchLog,
  hasPercentileSupport,
  type Db,
} from '@dorkos/db';
import { ulid } from 'ulidx';
import type {
  Task,
  TaskRun,
  TaskRunAccountMove,
  TaskHealth,
  TaskRunTrigger,
  UpdateTaskRequest,
} from '@dorkos/shared/types';
import { parseDuration } from '@dorkos/skills/duration';
import { logger } from '../../lib/logger.js';
import { TaskApprovals } from './approvals/task-approvals.js';
import { TaskRunControls } from './store/task-run-controls.js';
import { RunSessionStore, type RunSessionBinding } from './session/run-session-store.js';
import { TaskFileSync } from './sync/task-file-sync.js';
import { scheduleContentKey } from './schedule-permission-clamp.js';
import { mapTaskRow, mapRunRow } from './task-row-mappers.js';
import { runsAfter } from './store/run-keyset.js';
import { lastRunStarts, type ScheduleReliability } from './history/run-history.js';
import { HEALTHY, scheduleHealth } from './history/schedule-health.js';
import { FINISHED_RUN_STATUSES, isTerminalRunStatus } from './lifecycle/run-statuses.js';
import { timingColumnWrites } from './timing/effective-timing.js';
import { runCreatorColumns } from './approvals/cross-agent.js';
import {
  activationTaskApprovalColumns,
  createTaskApprovalColumns,
} from './approvals/task-approval-receipt.js';
import type {
  CreateTaskStoreInput,
  UntimedTaskUpdate,
  UntimedTaskUpdateOptions,
  UpdateTaskOptions,
} from './store/task-store-types.js';

export type {
  CreateTaskStoreInput,
  UntimedTaskUpdate,
  UntimedTaskUpdateOptions,
  UpdateTaskOptions,
} from './store/task-store-types.js';

/** Options for listing runs. */
interface ListRunsOptions {
  taskId?: string;
  /** Only runs of these schedules; a reader's own reach (`tasks.view_runs`). Never empty. */
  taskIds?: readonly string[];
  status?: string;
  limit?: number;
  /** Only runs after this one in the order, newest first: its `[createdAt, id]` (DOR-4982). */
  after?: readonly [createdAt: string, id: string];
}

/**
 * Callback fired exactly once when a run transitions to a terminal status
 * (DOR-240). The store stays a pure data layer: it holds this reference and
 * calls it fire-and-forget after the DB write — it contains no
 * binding/relay/notification logic of its own.
 *
 * @param run - The run as persisted at the terminal write.
 * @param task - The run's task, or null if it could not be read.
 */
export type RunTerminalListener = (run: TaskRun, task: Task | null) => void;

/**
 * Persistence layer for Task scheduler data.
 *
 * The DB is a derived cache — files on disk are the source of truth.
 * API routes write files first, then call `upsertFromFile()` or `createTask()`
 * for immediate consistency. The reconciler periodically re-syncs.
 */
export class TaskStore {
  /** Committed run observations used only for quiet system notices. */
  readonly runNotices = new RunNoticeObserver();
  private db: Db;
  /** Durable ownership and history for each task run's chat. */
  readonly runSessions: RunSessionStore;
  /** Optional listener fired once per run's terminal transition (DOR-240). */
  private onRunTerminal: RunTerminalListener | null = null;
  /**
   * The file half of the store, over its database (DOR-2329): SKILL.md → row
   * with the content gates, a vanished file's pause, and the lookup by path.
   * See `sync/task-file-sync.ts`.
   */
  readonly fileSync: TaskFileSync;
  /**
   * The approval lifecycle, over this store's database (DOR-2329): recording,
   * withdrawing and settling a person's approval, and carrying it across a
   * file move or a key-format upgrade. See `approvals/task-approvals.ts`.
   */
  readonly approvals: TaskApprovals;
  /** An agent-set allow list, its pins and the one-shot claim (DOR-4315). */
  readonly runControls: TaskRunControls;

  constructor(db: Db) {
    this.db = db;
    this.runSessions = new RunSessionStore(db);
    this.approvals = new TaskApprovals(db);
    this.runControls = new TaskRunControls(db);
    this.fileSync = new TaskFileSync(db, (id) => this.getTask(id), this);
  }

  /**
   * Register the run-terminal listener (DOR-240). Fired fire-and-forget exactly
   * once, on the write that moves a non-terminal run to a terminal status —
   * never on the already-terminal no-op, never on a `running` write. When unset
   * (tests, `packages/relay` consumers that build their own store), behavior is
   * unchanged.
   *
   * @param listener - Callback invoked after the terminal DB write.
   */
  setOnRunTerminal(listener: RunTerminalListener): void {
    this.onRunTerminal = listener;
  }

  // === Task CRUD ===

  /** Read all tasks from the database. */
  getTasks(): Task[] {
    const rows = this.db.select().from(pulseSchedules).all();
    return rows.map(mapTaskRow);
  }

  /** Get a single task by ID. */
  getTask(id: string): Task | null {
    const row = this.db.select().from(pulseSchedules).where(eq(pulseSchedules.id, id)).get();
    return row ? mapTaskRow(row) : null;
  }

  /** Create a new task and persist to the database. */
  createTask(input: CreateTaskStoreInput): Task {
    const now = new Date().toISOString();
    const id = ulid();

    this.db
      .insert(pulseSchedules)
      .values({
        id,
        name: input.name,
        displayName: input.displayName ?? null,
        description: input.description,
        prompt: input.prompt,
        cron: input.cron ?? '',
        timezone: input.timezone ?? 'UTC',
        agentId: input.agentId ?? null,
        enabled: input.enabled ?? true,
        sticky: input.sticky ?? false,
        maxRuntime: input.maxRuntime ?? null,
        permissionMode: input.permissionMode ?? 'acceptEdits',
        requestedPermissionMode: input.requestedPermissionMode ?? null,
        requestedAllow:
          input.requestedAllow === undefined || input.requestedAllow === null
            ? null
            : JSON.stringify(input.requestedAllow),
        runtime: input.runtime ?? null,
        model: input.model ?? null,
        effort: input.effort ?? null,
        account: input.account ?? null,
        status: 'active',
        // An operator create is itself the approval, so the row arrives armed.
        // A caller that must not arm anything — an agent — is parked by the
        // route straight after, and that park withdraws this through
        // `updateTask`.
        approvedContentKey: scheduleContentKey({
          prompt: input.prompt,
          cron: input.cron ?? '',
          timezone: input.timezone ?? 'UTC',
          name: input.name,
          runtime: input.runtime ?? null,
          model: input.model ?? null,
          effort: input.effort ?? null,
          maxRuntime: input.maxRuntime ?? null,
          sticky: input.sticky ?? false,
          account: input.account ?? null,
        }),
        ...createTaskApprovalColumns(input.approval),
        filePath: input.filePath,
        reason: input.reason ?? null,
        proposedBySessionId: input.proposedBySessionId ?? null,
        proposedByAgentPath: input.proposedByAgentPath ?? null,
        tags: '[]',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    // Created armed, so it is an approval like any other (DOR-2337).
    this.approvals.notifyApproved(input.agentId);
    return this.getTask(id)!;
  }

  /**
   * Update an existing task. Returns the updated task or null if not found.
   *
   * An update carrying `cron`, `timezone` or `resetTiming` must say where its
   * timing lands ({@link UpdateTaskOptions}); the types require it, and so does
   * this method, for a caller the types cannot see.
   *
   * @param id - The task to update.
   * @param input - The fields to change; an omitted field is left alone.
   * @param options - Where the request's timing lands; see {@link UpdateTaskOptions}.
   */
  updateTask(id: string, input: UntimedTaskUpdate, options?: UntimedTaskUpdateOptions): Task | null;
  updateTask(id: string, input: UpdateTaskRequest, options: UpdateTaskOptions): Task | null;
  updateTask(
    id: string,
    input: UpdateTaskRequest,
    options?: UpdateTaskOptions | UntimedTaskUpdateOptions
  ): Task | null {
    const carriesTiming =
      input.cron !== undefined || input.timezone !== undefined || input.resetTiming !== undefined;
    if (carriesTiming && !options) {
      throw new Error('updateTask: an update carrying timing must say where it lands');
    }
    const existing = this.db.select().from(pulseSchedules).where(eq(pulseSchedules.id, id)).get();
    if (!existing) return null;

    const updates: Record<string, unknown> = {
      updatedAt: new Date().toISOString(),
    };

    if (input.name !== undefined) updates.name = input.name;
    if (input.displayName !== undefined) updates.displayName = input.displayName ?? null;
    if (input.description !== undefined) updates.description = input.description;
    if (input.prompt !== undefined) updates.prompt = input.prompt;
    // `''`, never `null` — the column is NOT NULL and an empty cron is what
    // "on demand" means in it, the same way {@link createTask} and
    // {@link upsertFromFile} both already write it (`registerTask` reads a
    // falsy cron as "do not schedule this"). A literal null threw a NOT NULL
    // constraint error straight out of this method, and the cockpit's edit form
    // sends exactly that on every save of a task with no cron
    // (`cron: cronTrimmed || null` in `TaskFormInner.tsx`) — so editing an
    // on-demand task's prompt failed, AFTER its file had already been rewritten.
    //
    // For a package's schedule the same two fields land in the override
    // columns instead, and a reset clears them (DOR-2302) — one rule, in
    // `timingColumnWrites`, so the NOT NULL spelling above holds on both paths.
    const timingLandsOn = options && 'timingLandsOn' in options ? options.timingLandsOn : 'file';
    Object.assign(updates, timingColumnWrites(existing, input, timingLandsOn));
    // Switching a task either way answers a "Turn on" offer its file made
    // (DOR-3309): on takes it, off declines it.
    if (input.enabled !== undefined)
      Object.assign(updates, { enabled: input.enabled, offersTurnOn: false });
    if (input.sticky !== undefined) updates.sticky = input.sticky;
    if (input.maxRuntime !== undefined) {
      updates.maxRuntime =
        typeof input.maxRuntime === 'string' ? parseDuration(input.maxRuntime) : null;
    }
    if (input.permissionMode !== undefined) updates.permissionMode = input.permissionMode;
    if (input.requestedPermissionMode !== undefined)
      updates.requestedPermissionMode = input.requestedPermissionMode;
    if (input.requestedAllow !== undefined)
      updates.requestedAllow =
        input.requestedAllow === null ? null : JSON.stringify(input.requestedAllow);
    if (input.approvedAllow !== undefined)
      updates.approvedAllow =
        input.approvedAllow === null ? null : JSON.stringify(input.approvedAllow);
    // `null` CLEARS the override, which is a state a person chooses: back to
    // "whatever this task's agent runs on". The column and the request spell it
    // the same way, so the three need no translation (DOR-1615/DOR-1347).
    if (input.runtime !== undefined) updates.runtime = input.runtime;
    if (input.model !== undefined) updates.model = input.model;
    if (input.effort !== undefined) updates.effort = input.effort;
    if (input.account !== undefined) updates.account = input.account;
    if (input.accountPinned !== undefined) updates.accountPinned = input.accountPinned;
    if (input.status !== undefined) updates.status = input.status;

    const activates = existing.status === 'pending_approval' && input.status === 'active';
    if (activates)
      Object.assign(updates, activationTaskApprovalColumns(existing, updates, options?.approval));
    this.db.update(pulseSchedules).set(updates).where(eq(pulseSchedules.id, id)).run();

    // **Status changes through this method ARE the operator's decision.**
    //
    // `status` is operator-only (`task-write-policy.ts`), so anything reaching
    // here with one has already cleared the agent bar — which makes this the one
    // place a person's approval can be recorded, and the one place it must be
    // withdrawn. Doing it centrally rather than in the route is what keeps the
    // MCP tools, the CLI and any future writer honest without each remembering.
    //
    // Read AFTER the update, deliberately: a single PATCH may change the cron
    // and approve it in the same breath, and what was approved is the content
    // the caller is leaving behind, not the one they found.
    if (input.status === 'active') {
      // An activation wrote its grant and receipt in the update above, in the
      // same write as the status (DOR-3641); it still tells the listener.
      if (activates) this.approvals.notifyApproved(existing.agentId);
      else this.approvals.recordApproval(id, options?.approval);
    } else if (input.status !== undefined) {
      this.approvals.withdrawApproval(id);
    }

    return this.getTask(id);
  }

  /**
   * Record who proposed a schedule and why, on a row that already exists.
   *
   * Separate from {@link updateTask} rather than folded into it, because these
   * are not fields a task write may carry. `proposedByAgentPath` is stamped from
   * a resolved credential and `proposedBySessionId` from the invoking session —
   * both are things the server KNOWS about a caller, and a caller that could
   * send them could claim to be any agent it liked.
   *
   * `reason` rides along here rather than through the update mapping for the
   * same reason it is written at all: it belongs to the proposal, and the only
   * moment it is set is the moment a schedule parks.
   *
   * Exists because the REST create path writes a file first and syncs through
   * `upsertFromFile`, which builds its row from a SKILL.md and so has nowhere to
   * carry any of this. The MCP path calls `createTask` and needs none of it.
   *
   * @param id - The task to stamp.
   * @param proposal - The fields to write; an omitted field is left alone.
   * @returns The updated task, or null when no such task exists.
   */
  recordProposal(
    id: string,
    proposal: {
      reason?: string | null;
      proposedBySessionId?: string | null;
      proposedByAgentPath?: string | null;
      requestedPermissionMode?: Task['permissionMode'] | null;
      requestedAllow?: string[] | null;
    }
  ): Task | null {
    if (!this.getTask(id)) return null;

    const updates: Record<string, unknown> = { updatedAt: new Date().toISOString() };
    if (proposal.reason !== undefined) {
      updates.reason = proposal.reason;
      // A proposer's own words, so the card quotes them and names who said it.
      // Clearing the marker matters on a row DorkOS had written a reason onto
      // earlier: without it, a real proposal would keep rendering as our prose.
      updates.reasonSource = null;
    }
    if (proposal.proposedBySessionId !== undefined)
      updates.proposedBySessionId = proposal.proposedBySessionId;
    if (proposal.proposedByAgentPath !== undefined)
      updates.proposedByAgentPath = proposal.proposedByAgentPath;
    if (proposal.requestedPermissionMode !== undefined)
      updates.requestedPermissionMode = proposal.requestedPermissionMode;
    if (proposal.requestedAllow !== undefined)
      updates.requestedAllow =
        proposal.requestedAllow === null ? null : JSON.stringify(proposal.requestedAllow);

    this.db.update(pulseSchedules).set(updates).where(eq(pulseSchedules.id, id)).run();
    return this.getTask(id);
  }

  /**
   * Delete a task and everything keyed to it. Returns true if found and deleted.
   *
   * Both child deletes are explicit, in one transaction, rather than left to
   * the database:
   *
   * - `pulse_runs` has an `ON DELETE CASCADE` foreign key, so the delete would
   *   succeed without this. It stays because the cascade is only in force while
   *   `foreign_keys = ON`; a connection opened without that pragma would leave
   *   run rows pointing at a task that no longer exists.
   * - `pulse_dispatch_log` has no foreign key at all (it is a dedup ledger keyed
   *   on task id, deliberately unconstrained so a claim is one cheap INSERT).
   *   Nothing else deletes its rows on task deletion — the scheduler only prunes
   *   them on a 7-day TTL, and only at startup — so without this they outlive
   *   the task they belong to.
   */
  deleteTask(id: string): boolean {
    // Read the path before the row goes: the reconciler deletes tasks whose file
    // has been gone for 24 hours, and a refusal remembered against a path with
    // no task left would silence the first warning about whatever lands there
    // next.
    const filePath = this.db
      .select({ filePath: pulseSchedules.filePath })
      .from(pulseSchedules)
      .where(eq(pulseSchedules.id, id))
      .get()?.filePath;

    const deleted = this.db.transaction((tx) => {
      tx.delete(pulseRuns).where(eq(pulseRuns.scheduleId, id)).run();
      tx.delete(pulseDispatchLog).where(eq(pulseDispatchLog.taskId, id)).run();
      const result = tx.delete(pulseSchedules).where(eq(pulseSchedules.id, id)).run();
      return result.changes > 0;
    });

    if (deleted && filePath) this.fileSync.fileGates.forget(filePath);
    return deleted;
  }

  // === Run CRUD ===

  /**
   * Create a new run record. Returns the created run.
   *
   * @param taskId - The task being run.
   * @param trigger - What started it.
   * @param scheduledFor - The occurrence it stands for, when that is not now: a
   *   scheduled run tried again after the computer's sleep broke it (DOR-3286).
   */
  createRun(taskId: string, trigger: TaskRunTrigger, scheduledFor?: string | null): TaskRun {
    const id = ulid();
    const now = new Date().toISOString();

    this.db
      .insert(pulseRuns)
      .values({
        id,
        scheduleId: taskId,
        status: 'running',
        startedAt: now,
        trigger,
        createdAt: now,
        ...(scheduledFor ? { scheduledFor } : {}),
      })
      .run();

    return this.getRun(id)!;
  }

  /**
   * Stamp what a run RESOLVED to execute on, at the moment it is dispatched
   * (DOR-1615/DOR-1347).
   *
   * Its own method rather than a widening of {@link updateRun}, for two reasons
   * that both matter. This is not a lifecycle update — it records a fact settled
   * before the turn starts, and it must land whatever the run then does. And
   * `updateRun` deliberately ignores a write to a run that already reached a
   * terminal status; in-process relay delivery runs an entire turn inside
   * `publish()`, so a stamp written on that path afterwards would be silently
   * dropped. Both dispatch paths therefore call this BEFORE they hand the work
   * over, where the run is by construction still open.
   *
   * `null` for the model is a real answer and is stored as one: nothing chose a
   * model, so the runtime picked.
   *
   * Who made the task is recorded beside it, from the task's own row (DOR-3938, Security's
   * Must 3): the other agent that last wrote it, else its proposer. Never from the dispatch.
   *
   * @param id - The run being dispatched.
   * @param execution - The resolved runtime, and the model if one was chosen.
   */
  recordRunExecution(id: string, execution: { runtime: string; model?: string | null }): void {
    const columns = { resolvedRuntime: execution.runtime, resolvedModel: execution.model ?? null };
    const task = this.getTask(this.getRun(id)?.scheduleId ?? '');
    this.db
      .update(pulseRuns)
      .set({ ...columns, ...runCreatorColumns(task, this) })
      .where(eq(pulseRuns.id, id))
      .run();
  }

  /**
   * Record that a run starts on another account than its own, and why
   * (DOR-5097). Written before the run's turn starts, like
   * {@link recordRunExecution}, so the history says it whichever way the run ends.
   *
   * @param id - The run.
   * @param move - The account it would have used, the one it uses, and why.
   */
  recordRunAccountMove(id: string, move: TaskRunAccountMove): void {
    this.db
      .update(pulseRuns)
      .set({ accountMove: JSON.stringify(move) })
      .where(eq(pulseRuns.id, id))
      .run();
  }

  /**
   * Rewrite a run's output and nothing else — the one write a terminal run
   * accepts, for the words its agent says after its turn ended (DOR-2717).
   * {@link updateRun} refuses every write to a terminal run, and the outcome
   * the run settled to must stay as it was.
   *
   * @param id - The run.
   * @param output - Its whole output, as it should now read.
   */
  setRunOutput(id: string, output: string): void {
    this.db.update(pulseRuns).set({ output }).where(eq(pulseRuns.id, id)).run();
  }

  /**
   * Update fields on an existing run. Returns the updated run or null.
   *
   * A run's outcome is immutable once terminal (`completed`/`failed`/
   * `cancelled`/`skipped`, see {@link isTerminalRunStatus}): this is a no-op that
   * returns the run unchanged. This is the durable fix for DOR-248 — the
   * scheduler's post-publish `status: 'running'` write can lose a race with
   * the handler's own terminal write on synchronous (in-process) relay
   * delivery, and this guard makes that race harmless regardless of which
   * caller loses it.
   */
  updateRun(id: string, update: RunUpdate): TaskRun | null {
    const existing = this.getRun(id);
    if (!existing) return null;

    if (isTerminalRunStatus(existing.status)) {
      logger.debug(
        `TaskStore: ignoring updateRun(${id}) — run is already terminal (${existing.status})`
      );
      return existing;
    }

    updateRunRow(this.db, id, existing, update, () => this.runNotices.ending?.(this.getRun(id)!));

    const updated = this.getRun(id);
    // Told only once the write committed: a caller's transaction that rolled
    // it back (the run record's, DOR-5496) leaves the run as it was, and tells nobody.
    const committed = (): boolean => this.getRun(id)?.status !== existing.status;
    if (update.status && isTerminalRunStatus(update.status))
      this.runNotices.emit('terminal', updated, committed);

    // Terminal consumers observe only genuine transitions, after the write.
    if (this.onRunTerminal && updated && update.status && isTerminalRunStatus(update.status)) {
      const listener = this.onRunTerminal;
      const task = this.getTask(updated.scheduleId);
      queueMicrotask(() => {
        if (!committed()) return;
        try {
          listener(updated, task);
        } catch (err) {
          logger.debug(`TaskStore: onRunTerminal listener threw for run ${id}`, err);
        }
      });
    }

    return updated;
  }

  /** Get a single run by ID. */
  getRun(id: string): TaskRun | null {
    const row = this.db.select().from(pulseRuns).where(eq(pulseRuns.id, id)).get();
    return row ? mapRunRow(row) : null;
  }

  /** List runs with optional task/status filter and pagination. */
  listRuns(opts: ListRunsOptions = {}): TaskRun[] {
    const limit = opts.limit ?? 50;

    const conditions = opts.after ? [runsAfter(opts.after)] : [];
    if (opts.taskId) conditions.push(eq(pulseRuns.scheduleId, opts.taskId));
    if (opts.taskIds) conditions.push(inArray(pulseRuns.scheduleId, [...opts.taskIds]));
    if (opts.status) {
      conditions.push(
        eq(pulseRuns.status, opts.status as (typeof pulseRuns.status.enumValues)[number])
      );
    }

    const query = this.db
      .select()
      .from(pulseRuns)
      // The id breaks a tie, so a page cut at a shared start time never repeats a run.
      .orderBy(desc(pulseRuns.createdAt), desc(pulseRuns.id))
      .limit(limit);

    if (conditions.length > 0) {
      const rows = query.where(and(...conditions)).all();
      return rows.map(mapRunRow);
    }

    return query.all().map(mapRunRow);
  }

  /**
   * What run history says about each schedule, read once for every schedule:
   * when it last started a run (DOR-2914), or `null` when it never has, and
   * whether its last finished run did its job (DOR-3123), healthy when none
   * has finished.
   */
  runHistory(): (taskId: string) => { lastRunAt: string | null; health: TaskHealth } {
    const starts = lastRunStarts(this.db);
    const health = scheduleHealth(this.db);
    return (id) => ({ lastRunAt: starts.get(id) ?? null, health: health.get(id) ?? HEALTHY });
  }

  /** Get all currently running runs. */
  getRunningRuns(): TaskRun[] {
    const rows = this.db.select().from(pulseRuns).where(eq(pulseRuns.status, 'running')).all();
    return rows.map(mapRunRow);
  }

  /**
   * Whether this task already has a run in flight (DOR-1571).
   *
   * The single-session serialization a STICKY task needs: it runs everything on
   * one session, so a fire that arrives while the previous run is still going
   * must NOT start a second turn on it. The scheduler asks this before claiming
   * a tick and writes a `skipped` run instead, exactly as it does at the
   * concurrency cap — the session is left to finish the turn it is on rather
   * than corrupted with two at once.
   *
   * A `running` row is the only non-terminal status a run can hold (every other
   * status is in {@link isTerminalRunStatus}), so this is the whole test.
   *
   * @param taskId - The task to check.
   * @returns True when a run of this task is currently `running`.
   */
  hasRunningRunForTask(taskId: string): boolean {
    const row = this.db
      .select({ id: pulseRuns.id })
      .from(pulseRuns)
      .where(and(eq(pulseRuns.scheduleId, taskId), eq(pulseRuns.status, 'running')))
      .limit(1)
      .get();
    return row !== undefined;
  }

  /**
   * The REAL SDK session id of this task's most recent run that actually ran a
   * turn — the resume target for the next sticky fire (DOR-1571).
   *
   * A run row carries `sessionId` only once it reaches a terminal status, and a
   * sticky run writes the runtime's OWN session id there (the UUID the SDK minted
   * or kept), not a synthetic one — because the SDK writes its transcript on disk
   * under that id, and resume finds `{sessionId}.jsonl` only when the id is the
   * real one (`launch-resolver.ts` sets `resume = session.sdkSessionId`). So the
   * most recent run's stored id is exactly the session the next fire must resume
   * to pick the conversation back up, cold across eviction and restart. The very
   * first fire finds none and starts fresh; every later fire resumes.
   *
   * A `skipped` run never ran and never wrote a `sessionId`, so it is correctly
   * absent; the current (still-running) run has a NULL `sessionId` too, so it can
   * never be its own resume target.
   *
   * ## …and which runtime it ran on
   *
   * Returned from the SAME row, deliberately, because a sticky task that has
   * since been moved to another runtime must NOT resume it (ADR-0255,
   * DOR-1615): a session belongs to one runtime and the id names a transcript in
   * that program's store.
   *
   * The run row is the authority on that, not `session_metadata`. Scheduled
   * runs used to record no binding there, so asking the registry answered
   * `null` for every scheduled run, which made the rule inert in production
   * (DOR-1615 review). Runs record one now (DOR-4027), but older sessions still
   * have none; `resolved_runtime` is stamped by the scheduler on every
   * dispatch, so it is the one place the answer exists for every run.
   *
   * One query rather than two, so the id and the runtime cannot come from
   * different runs.
   *
   * @param taskId - The task whose latest session to resume.
   * @returns The resume target and the runtime it ran on, or null when none has
   *   run yet. `runtime` is null for a run recorded before that column existed,
   *   which reads as "no owner on record" and never as a mismatch.
   */
  latestStickyRun(taskId: string): { sessionId: string; runtime: string | null } | null {
    return this.runSessions.latestStickyRun(taskId);
  }

  /** Read a prior conversation's durable runtime and owner, never inferred from cwd. */
  getRunSessionBinding(sessionId: string): RunSessionBinding | null {
    return this.runSessions.getRunSessionBinding(sessionId);
  }

  /** Count total runs, optionally filtered by task. */
  countRuns(taskId?: string): number {
    if (taskId) {
      const result = this.db
        .select({ count: count() })
        .from(pulseRuns)
        .where(eq(pulseRuns.scheduleId, taskId))
        .get();
      return result?.count ?? 0;
    }
    const result = this.db.select({ count: count() }).from(pulseRuns).get();
    return result?.count ?? 0;
  }

  /**
   * Prune old runs, keeping the most recent `retentionCount` per task.
   *
   * **A run that has not finished is never deleted, however old it is.**
   * Retention is about HISTORY, and a live run is not history — deleting its
   * row mid-flight destroys the only record of work that is still happening:
   * the scheduler's terminal write then finds nothing to update and the outcome
   * is discarded, the run-terminal hook never fires (no notification, no
   * attention badge), and the concurrency slot it was holding is silently
   * handed back, so the cap quietly grows.
   *
   * This guard was not needed while pruning happened once, at startup, directly
   * after a sweep that had just ended every running row — there was no live run
   * left for it to hit. Both halves of that changed in DOR-1482: pruning now
   * runs hourly, and the sweep deliberately leaves other processes' runs alone.
   * So the protection has to be stated here rather than inherited from when it
   * is called.
   *
   * Written as "delete only what is finished" rather than "skip `running`", so
   * a status added later is protected by default and has to be opted IN to
   * deletion.
   *
   * ## `retentionCount` counts FINISHED runs
   *
   * The keeper query is restricted the same way, so a live run never occupies a
   * keeper slot. Two things go wrong when it can. `created_at` is an ISO string
   * at millisecond resolution with no tiebreaker, so runs written in the same
   * millisecond order arbitrarily — a live run can win a slot on one pass and
   * lose it on the next, which makes how much history survives depend on a
   * coin toss. And a slot spent on a run that is protected anyway is a slot not
   * spent on history, so "keep the last 100" silently kept 99 whenever a run
   * was in flight.
   *
   * @param taskId - The task whose history is being trimmed.
   * @param retentionCount - How many of the newest FINISHED runs to keep.
   * @returns How many rows were deleted.
   */
  pruneRuns(taskId: string, retentionCount: number): number {
    const keepers = this.db
      .select({ id: pulseRuns.id })
      .from(pulseRuns)
      .where(
        and(eq(pulseRuns.scheduleId, taskId), inArray(pulseRuns.status, FINISHED_RUN_STATUSES))
      )
      .orderBy(desc(pulseRuns.createdAt))
      .limit(retentionCount)
      .all();

    const keeperIds = keepers.map((r) => r.id);

    const conditions = [
      eq(pulseRuns.scheduleId, taskId),
      inArray(pulseRuns.status, FINISHED_RUN_STATUSES),
    ];
    if (keeperIds.length > 0) conditions.push(notInArray(pulseRuns.id, keeperIds));

    const result = this.db
      .delete(pulseRuns)
      .where(and(...conditions))
      .run();
    return result.changes;
  }

  /**
   * Atomically claim a scheduled tick AND open its run row, in one transaction
   * (ADR-285; made atomic by DOR-1482).
   *
   * The claim is backed by a UNIQUE index, so `INSERT … ON CONFLICT DO NOTHING`
   * succeeds for exactly one caller per tick across every process sharing this
   * database. The run row rides in the SAME transaction because the two used to
   * be consecutive statements, and a process that died between them consumed
   * the occurrence for the whole seven-day dedup window while leaving no
   * evidence it had ever happened: no run row, nothing in the history, and a
   * `nextRun` that had already moved on. Either both rows exist or neither
   * does, so a crashed dispatch is simply a tick that was never claimed and the
   * next process to see it may take it.
   *
   * The run row also records WHICH occurrence it was for (`scheduledFor`, the
   * same instant as the claim key) and how many earlier occurrences never fired
   * (`missedTicks`), so a run that fired late after the computer slept says so
   * in its own history (DOR-2718).
   *
   * @param taskId - The task being dispatched.
   * @param scheduledFireTime - The occurrence this run stands for (epoch ms),
   *   never the wall-clock fire instant — see `resolveOccurrence` in
   *   `timing/occurrence.ts`. It is the claim key and the run's `scheduledFor`.
   * @param outcome - `running` opens a live run; `skipped` records a tick this
   *   scheduler deliberately did not run, with the reason a person will read.
   * @param missedTicks - Earlier occurrences that never got a fire of their own
   *   while croner waited (a sleeping computer); 0 when there were none.
   * @returns The new run, or null when another caller already claimed this tick.
   */
  claimScheduledRun(
    taskId: string,
    scheduledFireTime: number,
    outcome: { status: 'running' } | { status: 'skipped'; reason: string },
    missedTicks = 0
  ): TaskRun | null {
    const now = new Date().toISOString();
    const runId = this.db.transaction((tx) => {
      const claim = tx
        .insert(pulseDispatchLog)
        .values({ taskId, scheduledFireTime, dispatchedAt: Date.now() })
        .onConflictDoNothing()
        .run();
      if (claim.changes !== 1) return null;

      const id = ulid();
      tx.insert(pulseRuns)
        .values({
          id,
          scheduleId: taskId,
          status: outcome.status,
          startedAt: now,
          trigger: 'scheduled',
          createdAt: now,
          scheduledFor: new Date(scheduledFireTime).toISOString(),
          missedTicks,
          // A skipped tick is over the moment it is recorded: it has an ending,
          // it took no time, and the reason is the whole point of writing it.
          ...(outcome.status === 'skipped'
            ? { finishedAt: now, durationMs: 0, error: outcome.reason }
            : {}),
        })
        .run();
      return id;
    });

    const run = runId ? this.getRun(runId) : null;
    this.runNotices.emit('scheduled', run);
    return run;
  }

  /**
   * Prune dispatch-dedup rows whose scheduled tick is older than `ttlMs`. The key
   * only needs to outlive the brief window in which a duplicate fire is possible,
   * so a generous TTL bounds table growth with ample safety margin.
   *
   * @param ttlMs - Age threshold; rows with `scheduledFireTime` older than this are deleted.
   * @returns The number of rows pruned.
   */
  pruneDispatchLog(ttlMs: number): number {
    const cutoff = Date.now() - ttlMs;
    const result = this.db
      .delete(pulseDispatchLog)
      .where(lt(pulseDispatchLog.scheduledFireTime, cutoff))
      .run();
    return result.changes;
  }

  /**
   * Mark NAMED runs as failed because a restart interrupted them (DOR-249).
   *
   * Takes explicit ids rather than sweeping every `running` row, which is what
   * this used to do: the database is shared by every process using one
   * `dorkHome` (ADR-285), so an unscoped sweep let one process's boot end
   * another process's live runs. Deciding WHICH runs a crash left behind is a
   * judgement about leadership and ownership, so it lives in
   * `crash-recovery.ts`; this method only carries out the decision.
   *
   * Scoped to rows that are genuinely unfinished (`finishedAt IS NULL`) —
   * a `running` row that already carries a real `finishedAt` was completed
   * and is only sitting in `running` due to a status-write race (the
   * `updateRun` terminal guard above closes that race going forward, but
   * this sweep must not assume every writer is patched). Never overwrite an
   * existing `finishedAt`: that timestamp is the only record of when the run
   * actually finished.
   *
   * Quiet: no terminal consumer hears it. The run record also ends a task
   * run here, with its turn's ending, when it is past the restart age bound
   * and nothing may wake (DOR-5496).
   *
   * @param runIds - The runs to end. An empty list writes nothing.
   * @param ending - The status and line they end with; a restart's, by default.
   * @returns How many rows were changed.
   */
  markRunsInterrupted(runIds: string[], ending: RunEndingFields = INTERRUPTED_BY_RESTART): number {
    if (runIds.length === 0) return 0;
    const now = new Date().toISOString();
    const result = this.db
      .update(pulseRuns)
      .set({ status: ending.status, finishedAt: now, error: ending.error })
      .where(
        and(
          inArray(pulseRuns.id, runIds),
          eq(pulseRuns.status, 'running'),
          isNull(pulseRuns.finishedAt)
        )
      )
      .run();
    return result.changes;
  }

  /**
   * Pause every task linked to an agent that was just unregistered.
   *
   * Mirrors {@link markRemovedByFilePath} on purpose (DOR-2082, follow-up to
   * DOR-2058): `status: 'paused'` alone stops the clock — the scheduler and
   * the registrar both require `enabled` AND `active` — and `enabled` is left
   * untouched because it is a person's switch, not the server's. This used to
   * write `enabled: false` too, which meant re-registering the agent brought
   * an approved, switched-on package schedule back APPROVED but switched OFF:
   * `upsertFromFile`'s package-owned branch (`file-sync-gates.ts`,
   * `keepsRowEnabled`) leaves `enabled` exactly as the row already has it
   * once the approval still stands, so a wrongly-written `false` here would
   * never self-heal.
   *
   * No status VALUE filter, same as `markRemovedByFilePath`: a
   * `pending_approval` row gets paused too, and un-parks back to
   * `pending_approval` (never `active`) the moment discovery re-reads its
   * file, because nothing here ever touches the stored approval key. It DOES
   * exclude rows already `paused`, so the count this returns — and the line
   * the one caller logs from it — says how many schedules this call actually
   * stopped, not how many it merely re-touched: unregistering an agent twice,
   * or unregistering one with no live schedules left, must not claim a second
   * round of pausing that did nothing.
   *
   * **No backfill for rows this method already wrote `enabled: false` onto,
   * before this fix.** Nothing on a row distinguishes "the person switched
   * this off" from "this writer switched it off for them" — both look like
   * `enabled: false`, same as any other row — so a sweep that flipped every
   * such row back to `true` would just as often overturn a real "no" as
   * repair a wrong one. That is a worse failure than the one being fixed: a
   * schedule the person is currently relying on staying off. A pre-existing
   * row is instead repaired the ordinary way, by touching it — switching it
   * off and on again, or any edit that re-syncs its file — which is already
   * true of every schedule this ships next to.
   *
   * @param agentId - The agent ULID whose linked tasks should be paused
   * @returns The number of tasks that were paused
   */
  disableTasksByAgentId(agentId: string): number {
    const now = new Date().toISOString();
    const result = this.db
      .update(pulseSchedules)
      .set({ status: 'paused', updatedAt: now })
      .where(and(eq(pulseSchedules.agentId, agentId), ne(pulseSchedules.status, 'paused')))
      .run();
    return result.changes;
  }

  /**
   * Resolve Pulse task origin for a batch of session ids, keyed by the id.
   * One indexed IN query over pulse_runs joined to pulse_schedules — O(1)
   * queries regardless of list size, used by the session-list origin
   * overlay (never called per-session).
   *
   * @param sessionIds - Session ids to look up; sessions with no matching run are absent from the returned map
   */
  resolveTaskOrigins(sessionIds: string[]): Map<string, { taskName: string }> {
    if (sessionIds.length === 0) return new Map();
    const rows = this.db
      .select({ sessionId: pulseRuns.sessionId, taskName: pulseSchedules.name })
      .from(pulseRuns)
      .innerJoin(pulseSchedules, eq(pulseRuns.scheduleId, pulseSchedules.id))
      .where(inArray(pulseRuns.sessionId, sessionIds))
      .all();
    const map = new Map<string, { taskName: string }>();
    for (const row of rows) {
      if (row.sessionId) map.set(row.sessionId, { taskName: row.taskName });
    }
    return map;
  }

  // === Reliability ===

  /**
   * Per-schedule reliability: success rate and p95 run duration, computed
   * over terminal runs only -- an in-flight run hasn't concluded yet, so it
   * can't count for or against a schedule (DOR-166).
   *
   * Service-layer query with no route/UI consumer yet: wire up an endpoint
   * when a surface needs "how slow and how reliable is this schedule".
   *
   * @param scheduleId - Restrict to one schedule. Omit for every schedule
   *   that has at least one terminal run.
   * @returns One row per schedule with at least one terminal run -- a
   *   schedule with none (never run, or only ever `running`) is simply
   *   absent, never a fabricated zero-filled row.
   */
  getScheduleReliability(scheduleId?: string): ScheduleReliability[] {
    // percentile_cont() ships in better-sqlite3 12.10+ (DOR-166); feature-detect
    // once and fall back to NULL instead of letting the query throw on an
    // older binary -- success rate must keep working either way.
    const p95Expr = hasPercentileSupport(this.db)
      ? sql<number | null>`percentile_cont(${pulseRuns.durationMs}, 0.95)`
      : sql<number | null>`NULL`;

    // Filter by the explicit terminal set, not `!= 'running'`, so this stays
    // in lockstep with TERMINAL_RUN_STATUSES (the run-lifecycle guard).
    // 'timeout' is appended because it exists only in the DB column's enum
    // (no writer produces it today, and the shared TaskRunStatus type omits
    // it): if such a row ever appears, it's a run that ended without
    // success, so it must count against the success rate rather than be
    // silently ignored.
    //
    // 'skipped' is excluded for the mirror-image reason: the agent never ran,
    // so the schedule neither succeeded nor failed. Counting a busy server
    // against the task's reliability would blame the task for the queue.
    const reliabilityTerminalStatuses = FINISHED_RUN_STATUSES.filter(
      (status) => status !== 'skipped'
    );
    const conditions = [inArray(pulseRuns.status, reliabilityTerminalStatuses)];
    if (scheduleId) {
      conditions.push(eq(pulseRuns.scheduleId, scheduleId));
    }

    return this.db
      .select({
        scheduleId: pulseRuns.scheduleId,
        totalRuns: count(),
        successRate: sql<number>`AVG(CASE WHEN ${pulseRuns.status} = 'completed' THEN 1.0 ELSE 0.0 END)`,
        p95DurationMs: p95Expr,
      })
      .from(pulseRuns)
      .where(and(...conditions))
      .groupBy(pulseRuns.scheduleId)
      .all();
  }

  /** Close the database connection. No-op since the shared Db lifecycle is managed externally. */
  close(): void {
    logger.debug('[Tasks] TaskStore close() is a no-op — the db lifecycle is managed externally');
  }
}
