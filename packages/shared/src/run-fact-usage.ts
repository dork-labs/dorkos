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
}
