import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { desc } from 'drizzle-orm';

/** Task definitions cached from .md files. Internal table name retained for migration simplicity. */
export const pulseSchedules = sqliteTable('pulse_schedules', {
  id: text('id').primaryKey(), // ULID
  name: text('name').notNull(),
  description: text('description'),
  displayName: text('display_name'),
  cron: text('cron').notNull(),
  timezone: text('timezone').notNull().default('UTC'),
  /**
   * A person's own cron for a schedule whose file DorkOS will not write — one
   * that came with an installed package (DOR-2302).
   *
   * `cron` above stays what the SKILL.md says, and every sync keeps writing it;
   * this column is never touched by a sync, so the person's choice survives the
   * package's updates. When it is set it is the cron that runs, the one the
   * approval grant is keyed on, and the one every reader sees through
   * `effectiveTiming` (`services/tasks/timing/effective-timing.ts`).
   *
   * NULL means "run on the file's cron". `''` is a real value, not an absent
   * one: the person took the schedule off its timer, so it runs on demand.
   */
  cronOverride: text('cron_override'),
  /**
   * A person's own timezone for a package's schedule, beside
   * {@link cronOverride} and for the same reason. NULL means "the file's
   * timezone". Part of the approval key when set, as the timezone that runs
   * (DOR-2307).
   */
  timezoneOverride: text('timezone_override'),
  /**
   * Whether an installed package owns this schedule's file, as discovery last
   * found it (DOR-2272). `record`: the install's installed-files record lists
   * the file, so the package's next update puts its own copy back. `legacy`:
   * the install predates records, and the location-and-marker answer claimed
   * it. `unknown`: the row existed before this column (migration 0109), so it
   * may have been a package's; the first sync treats it like one it is
   * releasing. NULL: the file is the person's.
   *
   * A cache, like every column here, rewritten by every discovery sync. It is
   * kept on the row for two readers: the sync itself, which has to see the
   * moment a file STOPS being a package's (the person's switch, held on the row
   * while the file was unwritable, is then written into the file), and the
   * app, which shows ownership before a person tries an edit.
   */
  packageOwned: text('package_owned', { enum: ['record', 'legacy', 'unknown'] }),
  /**
   * Whether this row is one project's copy of a global schedule marked
   * `scope: project` (DOR-3376). One file then backs one row per project, so
   * a row is found by its file AND its agent, its switch lives on the row
   * alone, and DorkOS never writes the shared file for it.
   */
  projectOnly: integer('project_only', { mode: 'boolean' }).notNull().default(false),
  prompt: text('prompt').notNull(),
  agentId: text('agent_id'),
  /**
   * Why the schedule should exist, in the proposer's own words. An agent must
   * give one (`tasks_create` requires it); a person creating their own schedule
   * needs no case made to themselves, so their rows are NULL.
   */
  reason: text('reason'),
  /** The session an agent proposed this from, so the operator can read the conversation behind it. */
  proposedBySessionId: text('proposed_by_session_id'),
  /**
   * The working directory of the session that proposed it, which is the key the
   * agent-identity service resolves a display name from. The name itself is
   * deliberately NOT stored: an agent can be renamed or revoked, and a cached
   * name would outlive both.
   */
  proposedByAgentPath: text('proposed_by_agent_path'),
  /** Permission mode the proposer asks a person to approve; never an applied grant. */
  requestedPermissionMode: text('requested_permission_mode'),
  /** JSON array of exact Claude Code rules the proposer asks a person to approve. */
  requestedAllow: text('requested_allow'),
  /**
   * JSON array of task-run rules a person approved; never folder settings. Its
   * own agent may also set exact commands here for a one-shot task (DOR-4315),
   * each pinned in `allow_list_pins`.
   */
  approvedAllow: text('approved_allow'),
  /**
   * JSON array of the connector reads the schedule's file asks for, each `<toolkit>:<OPERATION_SLUG>`
   * (DOR-4832). A cache of the file, rewritten by every sync; NULL when it asks for none.
   */
  requestedConnectorReads: text('requested_connector_reads'),
  /**
   * JSON array of the connector reads a person approved, each `{ request, connectionId,
   * operationRevisionId }`: the exact account and revision they saw (DOR-4832). Only a person
   * writes it, and never a sync. A run gets one only while the file still requests it, so a
   * package update that drops a read drops its approval, and one that adds a read waits.
   */
  approvedConnectorReads: text('approved_connector_reads'),
  /**
   * What each program an agent put in `approved_allow` was when it was set
   * (DOR-4315): its real path and sha256, and when the task's first list was
   * set. A run whose program no longer matches is refused. Kept when the list
   * is cleared, so a later list is never mistaken for a first one.
   */
  allowListPins: text('allow_list_pins'),
  /**
   * A one-shot task (DOR-4315): it has no cron and runs once, as soon as it is
   * armed. `ran_once_at` records the run, so it never fires again, even after
   * a restart. Kept in DorkOS only, never in the SKILL.md.
   */
  runOnce: integer('run_once', { mode: 'boolean' }).notNull().default(false),
  /** When a one-shot task's one run started; NULL until it has. */
  ranOnceAt: text('ran_once_at'),
  /**
   * The working directory of the agent that last changed this schedule (DOR-3703),
   * written on every agent edit through either door. Together with
   * `proposed_by_agent_path` it is who an agent may not approve the schedule
   * as: no agent approves work it made or changed. NULL means DorkOS cannot
   * say, and then no agent may approve it. The migration that added it set
   * every existing row to its proposer.
   */
  lastEditedByAgentPath: text('last_edited_by_agent_path'),
  /** The session that last changed it, read with `last_edited_by_agent_path` (DOR-3703). */
  lastEditedBySessionId: text('last_edited_by_session_id'),
  /**
   * What an agent approved, when an agent approved this schedule (DOR-3703): a
   * SHA-256 over its prompt or SKILL file, timing, mode, agent, folder,
   * account and model. Any later agent edit that changes that hash parks the
   * schedule again. Cleared whenever a person approves it. NULL for a schedule
   * no agent approved.
   */
  agentApprovalKey: text('agent_approval_key'),
  /**
   * The last time an agent set this schedule's mode or approved it (DOR-3703),
   * as JSON `{ kind, agentPath, at, mode, previousMode }`, so the task can show
   * who did it, when, and old → new mode. NULL when no agent has.
   */
  agentModeRecord: text('agent_mode_record'),
  /**
   * The content a PERSON last approved (DOR-3703), as a content key
   * (`scheduleContentKey`: everything but the mode). A schedule runs at a mode
   * looser than Don't ask that an agent set only while a person approved its
   * current content. Written when a person approves or edits it, or answers an
   * agent's card; never by an agent's own Allowed. NULL when no person has.
   */
  personApprovedKey: text('person_approved_key'),
  /**
   * Where this row came from, when that is not a person using DorkOS.
   *
   * `file` means discovery found a `schedule:` block in a SKILL.md and made
   * this row from it (DOR-1485). Nobody asked for it through a route, so the
   * approval card must not credit an agent with proposing it — it shows the
   * file instead. NULL is every other row: a person's own schedule, or an
   * agent's proposal, which is told apart by `proposed_by_agent_path`.
   */
  origin: text('origin', { enum: ['file'] }),
  /**
   * Who wrote `reason`.
   *
   * `dorkos` means DorkOS did — "this file changed since you approved it", or a
   * validation complaint naming a broken setting. NULL means the words belong to
   * whoever proposed the schedule, and the approval card quotes them as such.
   * Rendering our own sentence in quotation marks under "Proposed by an agent"
   * put words in an agent's mouth that it never said.
   */
  reasonSource: text('reason_source', { enum: ['dorkos'] }),
  /**
   * The schedule content a person has actually approved, as a content key
   * (prompt, timing and settings since DOR-2323; `scheduleContentKey` in `schedule-permission-clamp.ts`).
   *
   * This is the arm grant, and it is POSITIVE on purpose. It used to be inferred
   * from `status`, and that inference sprang a leak every time some other writer
   * touched the column: pausing a row for a vanished file, and again for an
   * unregistered agent, each turned "never approved" into "approved" by writing
   * a status the gate read as consent. A stored key cannot be forged by a status
   * write, so the gate no longer consults `status` at all.
   *
   * NULL means nobody has approved this schedule's current content — the state
   * every file-discovered row starts in, and the state a row returns to the
   * moment its content drifts.
   */
  approvedContentKey: text('approved_content_key'),
  /** ISO timestamp for the approval that armed the current task content. */
  approvedAt: text('approved_at'),
  /** JSON identifying the person, agent, or policy that approved the task. */
  approvedBy: text('approved_by'),
  /** The surface or policy path through which the task was approved. */
  approvedVia: text('approved_via', {
    enum: ['inbox', 'schedules', 'home', 'created', 'agent_tool', 'trusted_agent', 'unknown'],
  }),
  /**
   * The approval a park last withdrew, kept so the approval card can say what
   * changed since (DOR-2323): old and new model, runtime, timing and so on.
   *
   * Written only when a park takes `approved_content_key` away, and cleared
   * whenever an approval is recorded. Never read by any gate: it is a record of
   * what was approved, not an approval.
   */
  previousApprovalKey: text('previous_approval_key'),
  /**
   * The schedule content a person declined, as a content key, for a schedule
   * whose file an installed package owns (DOR-2097).
   *
   * That file is the package's, so declining cannot remove it, and the decision
   * lives here instead. While the content that would run still has this key, the
   * schedule stays waiting, never runs, and asks nobody. A changed file has a
   * different key, so it asks again. Cleared by an approval. NULL means nobody
   * declined it.
   */
  declinedContentKey: text('declined_content_key'),
  /**
   * The turn marks of the turn that created or last edited this schedule (DOR-3036,
   * `specs/turn-marks`): JSON `{ outsider?: true, teammate?: [{ roomId, authorId, name?, room? }] }`,
   * or NULL. A marked schedule parks for a person, whatever the trust preset, and its approval
   * card names each mark and where it came from. A person's approval clears it.
   */
  originMarks: text('origin_marks'),
  /**
   * Whether a marked turn ever created or edited this schedule (spec `fewer-asks` §7.1, Security's
   * condition on the "Outside text" switch). Set with {@link originMarks} and, unlike it, never
   * cleared by an approval: a run of such a schedule never counts as a plain start, so the switch
   * never lets its reads through. NULL = never.
   */
  flaggedOrigin: integer('flagged_origin', { mode: 'boolean' }),
  /**
   * The last agent OTHER than the one this schedule runs as that made or changed it (DOR-3938),
   * as JSON `{ agentPath, sessionId, marks }`: its home, its chat, and the marks that chat's turn
   * carried (a teammate's chain; an outsider's mark refuses the write). Every run records it and
   * starts with those marks. NULL for a schedule only its own agent or a person wrote.
   */
  crossAgentWriter: text('cross_agent_writer'),
  /**
   * The agent's runtime, model or effort that changed outside DorkOS since this
   * schedule was approved, while the schedule follows the agent for that part
   * (DOR-2337): JSON `[{ field, from, to }]`, `from` being the value when the
   * change was first seen. Written when such a change parks the schedule, kept
   * current by any later outside change, and cleared whenever an approval is
   * recorded. The schedule's own approval key cannot say this, because it
   * records "follow the agent" rather than what the agent ran on. Never read by
   * any gate: it is what the approval card shows, not an approval.
   */
  followedAgentChanges: text('followed_agent_changes'),
  /**
   * The refusal problem this schedule is in (DOR-4545), as JSON
   * `{ id, refusals, lastRunId, told }`: the run that was refused first, how many
   * have been since, the last of them, and whether anybody was told. Kept here
   * because run history is pruned. Written with a refused run's ending, cleared
   * by a run that completes or a message dropped untold, never by an edit. NULL:
   * no problem.
   */
  refusalProblem: text('refusal_problem'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  /**
   * When this schedule stopped being able to run (switched off, waiting for
   * approval, or paused), or NULL while it is on and active. The team page
   * shows it as "off since" (DOR-3641).
   *
   * Written by the SQLite triggers `pulse_schedules_off_since_*` (migration
   * `dor3641_waker_off_since`), never by app code: more than a dozen writers
   * flip `enabled` or `status`, and a trigger is the one place none of them can
   * forget. A table rebuild drops triggers, so `waker-off-since-migration.test.ts`
   * checks they survive every migration. A project's copy born off (DOR-3376)
   * stays NULL until a person has turned it on and off again.
   */
  offSince: text('off_since'),
  /**
   * The SKILL.md's own `enabled`, as the last sync read it (DOR-3309). A file
   * may switch a task off but never on, so the row and its file can disagree;
   * this is how a sync tells a file that has just started saying "on" from one
   * that always did. NULL: the row is older than the column, so nothing is
   * known yet and nothing is offered.
   */
  fileEnabled: integer('file_enabled', { mode: 'boolean' }),
  /**
   * Whether a person is being offered "Turn on", because the task's file now
   * says on while the task stays off (DOR-3309). Cleared when anybody switches
   * the task either way, or the file says off again.
   */
  offersTurnOn: integer('offers_turn_on', { mode: 'boolean' }).notNull().default(false),
  /**
   * Whether every fire of this schedule RESUMES one persistent session instead
   * of starting a fresh one (DOR-1571).
   *
   * Off (the default) is today's behavior exactly: each run gets its own session,
   * keyed by the run's own id, and carries no context from the run before it. On
   * makes every run of this task share ONE session — `sticky-<taskId>`, derived
   * and stable — so the agent picks up where it left off and can act on "what
   * changed since last time". A cache of the file's `schedule.sticky`, like every
   * other scheduling column here; the SKILL.md is the source of truth.
   */
  sticky: integer('sticky', { mode: 'boolean' }).notNull().default(false),
  maxRuntime: integer('max_runtime'),
  permissionMode: text('permission_mode').notNull().default('acceptEdits'),
  /**
   * Which agent runtime this schedule's runs execute on (DOR-1615).
   *
   * NULL — the state every existing row starts in and the default for a new one
   * — means "whatever this task's agent runs on", which is exactly what every
   * scheduled run did before the column existed. A value overrides the agent.
   *
   * Nullable TEXT rather than a checked enum, and not because a check would be
   * hard: whether a runtime can take a run is a question about what is
   * REGISTERED on the machine that fires it, answered at fire time
   * (`resolve-run-execution.ts`), and a row is a cache of a SKILL.md that a
   * person may have written on another machine entirely.
   */
  runtime: text('runtime'),
  /**
   * The model this schedule's runs execute on, in the resolved runtime's own id
   * space (DOR-1347). NULL follows the agent, then the server's per-runtime
   * default, then whatever the runtime picks.
   */
  model: text('model'),
  /**
   * The reasoning-effort rung this schedule's runs execute at, on the shared
   * ladder. NULL follows the agent and the server default. A runtime whose API
   * has no effort at all drops it rather than pretending.
   */
  effort: text('effort'),
  /**
   * Which Claude account this schedule's runs start on, as a registry id
   * (DOR-2384): which subscription pays for them. NULL follows the agent, then
   * the default. Only claude-code runs read it, and only when a run starts a
   * conversation.
   */
  account: text('account'),
  /**
   * Whether this schedule runs only on its own account (DOR-5097). False, the
   * default: a run whose account is out of usage or signed out runs on another
   * signed-in account with room, chosen the way a room seat's move chooses.
   * True: such a run fails with a plain sentence instead of moving.
   */
  accountPinned: integer('account_pinned', { mode: 'boolean' }).notNull().default(false),
  status: text('status', {
    enum: ['active', 'paused', 'pending_approval'],
  })
    .notNull()
    .default('active'),
  filePath: text('file_path').notNull(), // absolute path to .md file
  tags: text('tags_json').notNull().default('[]'), // JSON array of strings
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * Execution history for task runs. Internal table name retained for migration
 * simplicity.
 *
 * Indexed on `session_id` because the session-origin overlay asks this table
 * "did a scheduled run produce this session?" on every session list a person
 * loads AND on every `session_upserted` the global stream fans out — the latter
 * one row at a time, synchronously, on the write path. Without the index that
 * is a full scan of all run history per broadcast (DOR-1141 review).
 */
export const pulseRuns = sqliteTable(
  'pulse_runs',
  {
    id: text('id').primaryKey(), // ULID
    scheduleId: text('schedule_id')
      .notNull()
      // ON DELETE CASCADE: a run is history *of* a schedule and has no meaning
      // without it. Without the cascade, `foreign_keys = ON` turns every delete
      // of a schedule that ever ran into a FOREIGN KEY violation.
      .references(() => pulseSchedules.id, { onDelete: 'cascade' }),
    status: text('status', {
      // `skipped` is a tick the scheduler deliberately did not run — the cap was
      // full when it came round (DOR-1482). `timeout` predates it and no writer
      // produces it; both are terminal, neither is a failure. `needs_attention`
      // is a run that ran and was refused a tool it reached for, because nobody
      // was there to approve it (DOR-3123) — also terminal, also not a failure.
      // It replaced `blocked`, whose rows a migration rewrote.
      //
      // Drizzle's `enum` is a TYPE, not a CHECK constraint: SQLite stores this
      // column as plain TEXT, so widening the list needs no SQL migration.
      enum: [
        'running',
        'completed',
        'failed',
        'cancelled',
        'timeout',
        'skipped',
        'needs_attention',
      ],
    }).notNull(),
    startedAt: text('started_at').notNull(), // ISO 8601 TEXT
    finishedAt: text('finished_at'),
    durationMs: integer('duration_ms'),
    output: text('output'), // was: output_summary
    error: text('error'),
    sessionId: text('session_id'),
    /**
     * The runtime this run ACTUALLY ran on, stamped at dispatch (DOR-1615).
     *
     * The RESOLVED answer, never the schedule's setting: a schedule that names
     * no runtime still records the one its agent resolved to, so history says
     * what happened rather than what is configured now. Re-reading the schedule
     * would rewrite a run's past every time its agent changed runtime.
     *
     * NULL on every run written before this column, and on one whose dispatch
     * failed before it resolved anything.
     */
    resolvedRuntime: text('resolved_runtime'),
    /**
     * The model this run RESOLVED to (DOR-1347). NULL when nothing chose one
     * and the runtime picked for itself — which is a real answer, not a missing
     * one — or on a run older than the column.
     *
     * A STICKY run that resumes a still-resident session continues on the model
     * that session was CREATED with, so this reports the newly resolved model
     * while the turn used the old one until the session is evicted. See
     * `TaskRunSchema.resolvedModel` in `@dorkos/shared` for the full caveat and
     * why it is model-only.
     */
    resolvedModel: text('resolved_model'),
    /**
     * The tools this run reached for and could not have, because nobody was
     * there to approve them — a JSON array of runtime tool names (DOR-2101).
     *
     * JSON in a TEXT column rather than its own table: it is a short list read
     * only with its own run, never queried across runs, and a second table
     * would cost a join on every page of run history to answer a question
     * nobody asks of it. NULL on every run written before this column; a run
     * written since stores `[]` when it was refused nothing, which is a real
     * answer rather than an absent one.
     */
    refusedTools: text('refused_tools'),
    /**
     * How much a `needs_attention` run got done: `partial` when it carried on
     * without the refused tool and something else succeeded, `nothing_done`
     * when nothing it reached for succeeded (DOR-3123). NULL on every other
     * status, and on every run older than the column.
     */
    outcome: text('outcome', { enum: ['partial', 'nothing_done'] }),
    /**
     * The scheduled occurrence this run stood for, ISO 8601 (DOR-2718). Not
     * when it started: a computer that slept through 09:00 and woke at 09:40
     * records `scheduled_for` 09:00 and `started_at` 09:40, which is how the
     * run history says "Ran 40m late". The same instant the dispatch claim was
     * keyed on. NULL for manual and agent runs, and on every run older than
     * the column.
     */
    scheduledFor: text('scheduled_for'),
    /**
     * Earlier occurrences that never fired while croner waited for this one —
     * a computer asleep through three hourly runs fires once on wake and
     * counts the rest here, capped at 1000 (DOR-2718). One count on the run
     * that did fire rather than a row per missed tick. NULL for manual and
     * agent runs, and on every run older than the column.
     */
    missedTicks: integer('missed_ticks'),
    /**
     * The account this run moved to, because its own was out of usage or signed
     * out (DOR-5097), as JSON `{ from, to, reason }` (each account `{ id, label }`).
     * NULL when the run started on its own account, and on every run older than
     * the column.
     */
    accountMove: text('account_move'),
    /**
     * The agent that made this run's task, read from the task when the run was dispatched
     * (DOR-3938): its home folder. NULL for a task a person (or a file) made, and on every run
     * older than the column. When it is another agent than the one the task runs as, the run
     * started with the marks below.
     */
    creatorAgentPath: text('creator_agent_path'),
    /** The chat that agent made the task from, beside `creator_agent_path`; NULL when unknown. */
    creatorSessionId: text('creator_session_id'),
    /**
     * The marks that chat's turn carried, as JSON `{ outsider?: true, teammate?: [...] }`, which the
     * run started with (DOR-3938). `{}` for an unmarked creator; NULL beside a NULL creator.
     */
    creatorMarks: text('creator_marks'),
    trigger: text('trigger', {
      enum: ['scheduled', 'manual', 'agent'],
    })
      .notNull()
      .default('scheduled'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_pulse_runs_session').on(table.sessionId),
    // Every read of run history is newest-first, and this table is the one that
    // GROWS: a task on a per-minute schedule writes 43,200 rows a month, and
    // until DOR-1482 nothing pruned it between restarts. Without these two, both
    // shapes of that read are a full scan plus a sort of everything.
    //
    // `created_at` alone answers the unfiltered "show me recent runs"
    // (`GET /api/tasks/runs`); the composite answers the per-task reads —
    // `listRuns({ taskId })` and, on the hourly retention sweep, `pruneRuns`,
    // which asks for one task's newest N by exactly this ordering.
    index('idx_pulse_runs_created_at').on(desc(table.createdAt)),
    index('idx_pulse_runs_schedule_created_at').on(table.scheduleId, desc(table.createdAt)),
  ]
);

/**
 * Dispatch dedup log (ADR-285): one row per `(taskId, scheduledFireTime)` the
 * scheduler has dispatched. The UNIQUE index makes `INSERT … ON CONFLICT DO
 * NOTHING` an atomic "did I win this tick?" gate across processes sharing the
 * DB, so a scheduled tick fires at most once even if the env gate and leader
 * lock are both bypassed. Pruned on a fixed TTL — it only needs to outlive the
 * seconds-to-minutes window in which a duplicate fire is possible.
 */
export const pulseDispatchLog = sqliteTable(
  'pulse_dispatch_log',
  {
    taskId: text('task_id').notNull(),
    scheduledFireTime: integer('scheduled_fire_time').notNull(), // epoch ms of the cron tick
    dispatchedAt: integer('dispatched_at').notNull(), // epoch ms when the claim was won
  },
  (t) => ({
    taskTick: uniqueIndex('pulse_dispatch_log_task_tick').on(t.taskId, t.scheduledFireTime),
  })
);
