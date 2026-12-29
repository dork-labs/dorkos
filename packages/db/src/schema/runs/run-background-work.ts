import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * The background work each run registered as it started (spec
 * `computer-side-starts-alone` §5.1, condition 1; step C10-3b).
 *
 * A runtime that starts a piece of background work (a helper agent, a shell
 * command, a monitor) reports it with the `background_work_registered`
 * computer record. The space side keeps one row per item, only while its run
 * is live, and only once: the primary key is the run and the runtime's own id
 * for the item, so a second registration of it is a constraint error. Every
 * value is the computer's claim (security K3), bounded by the record's schema;
 * none is a credential.
 *
 * A call from background work may later name its run and its item (C11). In
 * C10 every such call is refused, and this table is only written.
 *
 * Only `apps/server/src/services/runs/run-background-work.ts` reads or writes
 * this table.
 */
export const runBackgroundWork = sqliteTable(
  'run_background_work',
  {
    /** The run it was started for, `turn_runs.id`. */
    runId: text('run_id').notNull(),
    /** The runtime's own id for it (its `taskId`). */
    backgroundWorkId: text('background_work_id').notNull(),
    /** `agent`, `bash` or `other`. */
    workKind: text('work_kind', { enum: ['agent', 'bash', 'other'] }).notNull(),
    /** What it is, in the runtime's words. */
    label: text('label').notNull(),
    /** When it started, on the computer's clock (ms). */
    startedAt: integer('started_at').notNull(),
    /**
     * The runtime's `subagentSessionId`. On Claude Code this is the chat that started the item
     * (the parent's session id), not the helper's own; the helper is named by `background_work_id`.
     */
    subagentSessionId: text('subagent_session_id'),
    /** The tool call that started it, when the runtime names one. */
    toolUseId: text('tool_use_id'),
    /** When the space side registered it, ISO 8601. */
    registeredAt: text('registered_at').notNull(),
    /** When a person first stopped it on another computer, ISO 8601; null while nobody has (W18). */
    stoppedAt: text('stopped_at'),
  },
  (t) => [primaryKey({ columns: [t.runId, t.backgroundWorkId] })]
);
