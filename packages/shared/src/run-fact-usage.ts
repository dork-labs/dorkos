/**
 * The `usage` run fact and the turn usage store's contract (DOR-5015): what
 * one run's turn used, sent by the computer that ran it, kept by the space in
 * the `turn_usage` ledger. Kept beside `turn-port.ts`, which lists the fact in
 * `RunFactSchema` and re-exports everything here.
 *
 * The fact holds numbers, one model id and counts per tool kind from a fixed
 * table. No prompt, no output, no tool name, no person's or agent's name: the
 * run row the fact points at already holds the agent, the chat and the ending.
 *
 * @module shared/run-fact-usage
 */
import { z } from 'zod';
import { AGENT_ID_PATTERN } from './dork-ref.js';
import { TELEMETRY_RUNTIMES } from './telemetry-product-events.js';
import { TELEMETRY_TOOL_KINDS, type TelemetryToolKind } from './telemetry-turn-usage.js';

/** The most tokens one turn may report of any one kind. */
export const TURN_USAGE_MAX_TOKENS = 10_000_000_000;

/** The most one turn may cost, in USD. */
export const TURN_USAGE_MAX_COST_USD = 1_000_000;

/** The longest one turn may run, in milliseconds: 30 days. */
export const TURN_USAGE_MAX_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

/** The most tool calls one turn may report. */
export const TURN_USAGE_MAX_TOOL_CALLS = 1_000_000;

/** The longest model id the ledger keeps. */
export const TURN_USAGE_MODEL_MAX_CHARS = 128;

/**
 * The characters a kept model id may use: letters, digits and `. _ : / @ [ ] -`,
 * which covers `claude-opus-5-5[1m]`, `anthropic/claude-sonnet-4` and
 * `gpt-5.1-codex`. The id is stored, then shown in reads.
 */
export const TURN_USAGE_MODEL_PATTERN = /^[A-Za-z0-9._:/@[\]-]+$/;

/** A model id as the ledger keeps it. */
export const TurnUsageModelSchema = z
  .string()
  .min(1)
  .max(TURN_USAGE_MODEL_MAX_CHARS)
  .regex(TURN_USAGE_MODEL_PATTERN);

/**
 * The model id as the ledger may keep it, or `undefined` when it is too long
 * or uses other characters. A turn whose model id is refused keeps its other
 * numbers.
 *
 * @param model - The model id the runtime reported.
 */
export function keepableTurnModel(model: string | undefined): string | undefined {
  return model !== undefined && TurnUsageModelSchema.safeParse(model).success ? model : undefined;
}

const tokens = z.number().int().nonnegative().max(TURN_USAGE_MAX_TOKENS);
const toolCalls = z.number().int().nonnegative().max(TURN_USAGE_MAX_TOOL_CALLS);

/** How many calls of each tool kind a turn made; only kinds from the fixed table. */
export const TurnToolKindCountsSchema = z.strictObject(
  Object.fromEntries(TELEMETRY_TOOL_KINDS.map((kind) => [kind, toolCalls.optional()])) as Record<
    TelemetryToolKind,
    z.ZodOptional<typeof toolCalls>
  >
);

/** Calls per tool kind. See {@link TurnToolKindCountsSchema}. */
export type TurnToolKindCounts = Partial<Record<TelemetryToolKind, number>>;

/**
 * The `usage` fact: one run's turn, as the computer that ran it measured it.
 * A count the runtime did not report is left out, never sent as zero.
 */
export const UsageRunFactSchema = z.strictObject({
  kind: z.literal('usage'),
  runId: z.string().regex(AGENT_ID_PATTERN),
  runtime: z.enum(TELEMETRY_RUNTIMES),
  model: TurnUsageModelSchema.optional(),
  inputTokens: tokens.optional(),
  outputTokens: tokens.optional(),
  cacheReadTokens: tokens.optional(),
  cacheCreationTokens: tokens.optional(),
  costUsd: z.number().nonnegative().max(TURN_USAGE_MAX_COST_USD).optional(),
  durationMs: z.number().int().nonnegative().max(TURN_USAGE_MAX_DURATION_MS),
  toolCalls,
  toolCallsByKind: TurnToolKindCountsSchema,
});

/** The `usage` run fact. See {@link UsageRunFactSchema}. */
export type UsageRunFact = z.infer<typeof UsageRunFactSchema>;

/** One `turn_usage` row, as the store gives it back. */
export interface TurnUsageRow extends Omit<UsageRunFact, 'kind'> {
  /** When the ledger kept it, ISO 8601. */
  createdAt: string;
}

/**
 * What became of one `usage` fact: kept, or refused because it does not match
 * {@link UsageRunFactSchema}, its run is not known, the run is not the
 * reporting computer's, or the run already has a row (first write wins).
 */
export type TurnUsageRecordResult = 'recorded' | 'invalid' | 'no_run' | 'not_owner' | 'duplicate';

/** How the ledger's read groups turns. */
export const TURN_USAGE_GROUPINGS = ['agent', 'chat', 'model', 'runtime', 'day'] as const;

/** One of {@link TURN_USAGE_GROUPINGS}. */
export const TurnUsageGroupingSchema = z.enum(TURN_USAGE_GROUPINGS);

/** One of {@link TURN_USAGE_GROUPINGS}. */
export type TurnUsageGrouping = z.infer<typeof TurnUsageGroupingSchema>;

const total = z.number().nonnegative();

/**
 * One group of turns: its key (the agent or chat id, the model id, the
 * runtime, or the UTC day), a name joined at read time where there is one,
 * and the group's totals. A count no turn reported adds nothing.
 */
export const TurnUsageGroupSchema = z.strictObject({
  /** The agent or chat id, model id, runtime or `YYYY-MM-DD`; `null` when the turn named none. */
  key: z.string().nullable(),
  /** The agent's name today, for an agent group; `null` otherwise or when unknown. */
  name: z.string().nullable(),
  /** The agent this group names was removed, so it has no name any more. */
  removed: z.boolean(),
  /**
   * For a chat group, the name of the agent its turns ran on, as the space
   * knows it today; `null` otherwise or when unknown.
   */
  agentName: z.string().nullable(),
  /** For a chat group, when the chat's first kept turn started, ISO 8601; `null` otherwise. */
  startedAt: z.string().nullable(),
  turns: total,
  /** Turns in the group that reported no cost, so {@link costUsd} leaves them out. */
  unpricedTurns: total,
  inputTokens: total,
  outputTokens: total,
  cacheReadTokens: total,
  cacheCreationTokens: total,
  costUsd: total,
  durationMs: total,
  toolCalls: total,
});

/** One group of turns. See {@link TurnUsageGroupSchema}. */
export type TurnUsageGroup = z.infer<typeof TurnUsageGroupSchema>;

/**
 * What the ledger's read answers: the grouping, the window, and one page of
 * its groups, biggest cost first; `nextCursor` reads the next page, `null` on
 * the last.
 */
export const TurnUsageReportSchema = z.strictObject({
  groupBy: TurnUsageGroupingSchema,
  from: z.string(),
  to: z.string(),
  groups: z.array(TurnUsageGroupSchema),
  nextCursor: z.string().nullable(),
  /**
   * When the ledger's oldest kept turn was kept, ISO 8601; `null` when it
   * keeps none, or for a caller held to some chats (an agent).
   */
  since: z.string().nullable(),
});

/** What the ledger's read answers. See {@link TurnUsageReportSchema}. */
export type TurnUsageReport = z.infer<typeof TurnUsageReportSchema>;

/** What one read of the turn usage history asks for (`GET /api/runs/turn-usage`). */
export interface TurnUsageReadQuery {
  /** How to group the turns. */
  groupBy: TurnUsageGrouping;
  /** Turns kept at or after this time, ISO 8601. */
  from: string;
  /** Turns kept before this time, ISO 8601. */
  to: string;
  /** Only this agent's turns. */
  agentId?: string;
  /** Only turns of this model id. */
  model?: string;
  /** For `day`: the reader's clock as minutes from UTC. */
  utcOffsetMinutes?: number;
  /** How many groups the page holds. */
  limit?: number;
  /** The previous page's `nextCursor`. */
  cursor?: string;
}

/** What one read of the ledger asks for. */
export interface TurnUsageQuery {
  /** How to group the turns. */
  groupBy: TurnUsageGrouping;
  /** Turns kept at or after this time, ISO 8601. */
  from: string;
  /** Turns kept before this time, ISO 8601. */
  to: string;
  /** When given, only turns of these chats count: what an agent caller may read. */
  onlyChats?: ReadonlySet<string>;
  /** When given, only this agent's turns count. */
  agentId?: string;
  /** When given, only turns of this model id count. */
  model?: string;
  /**
   * For `day`: minutes to add to UTC before cutting the day, so days follow
   * the reader's clock (`-360` for UTC-6). `0` when not given.
   */
  utcOffsetMinutes?: number;
  /** Skip this many groups, in the read's order, for a page after the first. `0` when not given. */
  offset?: number;
  /** At most this many groups; every group when not given. */
  limit?: number;
}

/**
 * The space's turn usage ledger (DOR-5015). The local store
 * (`services/runs/turn-usage/turn-usage-store.ts`) passes `turnUsageConformance` in
 * `@dorkos/test-utils`; the space store's half is its own ticket.
 */
export interface TurnUsageStore {
  /**
   * Keep one turn's usage. The fact is checked against
   * {@link UsageRunFactSchema} here too, whoever parsed it before. Refused
   * unless the run exists and the computer reporting it is the one that owns
   * the run; a run's first row wins.
   *
   * @param fact - The `usage` fact, as it arrived.
   * @param reporter - The reporting computer, as the run row names its owner.
   */
  record(fact: unknown, reporter: string): TurnUsageRecordResult;
  /**
   * One run's row, if kept.
   *
   * @param runId - The run.
   */
  get(runId: string): TurnUsageRow | undefined;
  /**
   * Delete rows kept before `before`, a few at a time.
   *
   * @param before - ISO 8601; older rows go.
   * @returns How many rows went.
   */
  prune(before: string): number;
  /**
   * Delete every row.
   *
   * @returns How many rows went.
   */
  clear(): number;
  /**
   * The chats with turns in a window, for a caller's visibility check.
   *
   * @param from - ISO 8601, inclusive.
   * @param to - ISO 8601, exclusive.
   */
  chatsIn(from: string, to: string): string[];
  /**
   * The turns in a window, grouped and totalled, biggest cost first, then by
   * key; `offset` and `limit` cut one page of that order. An agent group's name
   * is joined from the agents the space knows today.
   *
   * @param query - The grouping, the window and, for an agent caller, its chats.
   */
  summarize(query: TurnUsageQuery): TurnUsageGroup[];
  /** When the oldest kept row was kept, ISO 8601, or `null` when there is none. */
  firstAt(): string | null;
}
