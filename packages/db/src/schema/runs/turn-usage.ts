import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * The turn usage ledger (DOR-5015): what each run's turn used, as the
 * computer that ran it measured it and sent it in its `usage` run fact.
 *
 * One row per run, keyed by `run_id` (`turn_runs.id`). The primary key is
 * what makes the first write win: a second `usage` fact for the same run is a
 * constraint error, never an overwrite. The run row already holds the agent,
 * the chat, the account and how the turn ended; this table points at it and
 * repeats none of them. No words of the turn, no tool names and no names of
 * people or agents are kept here.
 *
 * A count the runtime did not report is NULL, never zero. Rows older than the
 * retention setting (`turnUsage.retentionMonths`) are pruned; a person or agent
 * allowed to may clear them all. Never sent anywhere: not to telemetry, not
 * to a custom telemetry destination.
 *
 * Only `apps/server/src/services/runs/turn-usage/turn-usage-store.ts` writes
 * this table; the grouped read joins it to `turn_runs` in the run store's
 * `run-queries.ts`.
 */
export const turnUsage = sqliteTable(
  'turn_usage',
  {
    /** The run, `turn_runs.id`. */
    runId: text('run_id').primaryKey(),
    /** The runtime's type, as the fact named it. */
    runtime: text('runtime').notNull(),
    /** The raw model id, length- and character-checked; NULL when not reported. */
    model: text('model'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    cacheReadTokens: integer('cache_read_tokens'),
    cacheCreationTokens: integer('cache_creation_tokens'),
    /** The turn's own cost in USD; NULL when the runtime did not report one. */
    costUsd: real('cost_usd'),
    /** Wall-clock turn length, in milliseconds. */
    durationMs: integer('duration_ms').notNull(),
    /** How many tool calls the turn started. */
    toolCalls: integer('tool_calls').notNull(),
    /** JSON: calls per tool kind, kinds from the fixed table only. */
    toolCallsByKind: text('tool_calls_by_kind').notNull(),
    /** When the ledger kept it, ISO 8601. */
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('turn_usage_created_idx').on(t.createdAt)]
);

/** A row of {@link turnUsage}. */
export type TurnUsageDbRow = typeof turnUsage.$inferSelect;
