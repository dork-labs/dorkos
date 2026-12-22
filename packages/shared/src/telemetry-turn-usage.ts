/**
 * One agent turn's usage record, as `agent_turn_completed` sends it (DOR-5004,
 * analytics plan §12 T10): the same shape for every runtime.
 *
 * Every value is a closed enum, a boolean or a bucket. A model id becomes a
 * model family from a fixed table, and a tool name becomes a tool kind from a
 * fixed table; neither raw string is kept or sent. A name the tables do not
 * know never shapes the answer: it is `mcp` when it is an MCP tool and `other`
 * otherwise.
 *
 * {@link buildTurnUsageRecord} is pure and separate from the send, so the local
 * usage ledger (DOR-5015) can build the same record without PostHog.
 *
 * Pure Zod, so it runs in the browser, on the server and on the Edge. Reached
 * through `./telemetry-product-events`, which re-exports it.
 *
 * @module telemetry-turn-usage
 */
import { z } from 'zod';

import {
  COST_BUCKETS,
  COUNT_BUCKETS,
  DURATION_BUCKETS,
  TOKEN_BUCKETS,
  bucketCost,
  bucketCount,
  bucketDuration,
  bucketTokens,
} from './telemetry-buckets.js';
import {
  TELEMETRY_MODEL_FAMILIES,
  telemetryModelId,
  telemetryModelShapeFamily,
  type TelemetryModelFamily,
} from './telemetry-model-id.js';

/**
 * The agent runtimes a telemetry event may name: usage events, the turn
 * record and `$ai_generation`'s `$ai_provider` all use this one list.
 * Anything else (a test runtime, a runtime added later) is not sent. Defined
 * here, the leaf module, so `./telemetry-product-events` can re-export it.
 */
export const TELEMETRY_RUNTIMES = ['claude-code', 'codex', 'opencode', 'doe'] as const;

/**
 * How a turn ended: it finished, it failed, it was stopped, or it ran into a
 * usage limit. Anything else is `failed`; never an error code.
 */
export const TELEMETRY_TURN_ENDINGS = ['completed', 'failed', 'stopped', 'limited'] as const;

/** One of {@link TELEMETRY_TURN_ENDINGS}. */
export type TelemetryTurnEnding = (typeof TELEMETRY_TURN_ENDINGS)[number];

// --- Model families ----------------------------------------------------------

// The families and the known model shapes live in `./telemetry-model-id`, the
// one list `$ai_generation`'s `$ai_model` reads too.
export {
  TELEMETRY_MODEL_FAMILIES,
  telemetryModelId,
  type TelemetryModelFamily,
} from './telemetry-model-id.js';

/**
 * The alias table, first match wins, read against the lowercased model id
 * when it is not a known model shape. Covers the short aliases (`opus`) and
 * ids the shapes do not keep (`claude-3-5-sonnet-20241022`).
 */
const MODEL_FAMILY_TABLE: readonly (readonly [TelemetryModelFamily, RegExp])[] = [
  ['claude-opus', /(^|[^a-z])opus([^a-z]|$)/],
  ['claude-sonnet', /(^|[^a-z])sonnet([^a-z]|$)/],
  ['claude-haiku', /(^|[^a-z])haiku([^a-z]|$)/],
  ['claude-fable', /(^|[^a-z])fable([^a-z]|$)/],
  ['gpt', /(^|[^a-z])(gpt|codex)([^a-z]|$)|(^|\/)o[1-9]([^0-9]|$)/],
  ['gemini', /(^|[^a-z])gemini([^a-z]|$)/],
];

/**
 * The family a model id belongs to: the known shape's family first, then the
 * alias table; `other` for any id neither knows.
 *
 * @param model - The model id the runtime reported.
 */
export function telemetryModelFamily(model: string): TelemetryModelFamily {
  const known = telemetryModelShapeFamily(telemetryModelId(model));
  if (known) return known;
  const id = model.toLowerCase();
  return MODEL_FAMILY_TABLE.find(([, pattern]) => pattern.test(id))?.[0] ?? 'other';
}

// --- Tool kinds --------------------------------------------------------------

/** The kinds of tool a turn may name. Never the tool name itself. */
export const TELEMETRY_TOOL_KINDS = [
  'read',
  'edit',
  'shell',
  'web',
  'search',
  'agent',
  'dorkos',
  'mcp',
  'other',
] as const;

/** One of {@link TELEMETRY_TOOL_KINDS}. */
export type TelemetryToolKind = (typeof TELEMETRY_TOOL_KINDS)[number];

/** Claude Code's built-in tools, by exact name. */
const CLAUDE_CODE_TOOLS: Readonly<Record<string, TelemetryToolKind>> = {
  Read: 'read',
  LS: 'read',
  NotebookRead: 'read',
  Edit: 'edit',
  MultiEdit: 'edit',
  Write: 'edit',
  NotebookEdit: 'edit',
  Bash: 'shell',
  BashOutput: 'shell',
  KillShell: 'shell',
  KillBash: 'shell',
  WebFetch: 'web',
  WebSearch: 'web',
  Grep: 'search',
  Glob: 'search',
  Task: 'agent',
  Agent: 'agent',
};

/**
 * The built-in tools of each runtime, by exact name. Each runtime has its own
 * table, so a tool one runtime builds in never lends its kind to another
 * runtime's tool of the same name: OpenCode names an MCP tool
 * `<server>_<tool>`, which could otherwise match Doe's `web_fetch`. Only an
 * exact match counts.
 */
const BUILT_IN_TOOL_KINDS: Readonly<Record<string, Readonly<Record<string, TelemetryToolKind>>>> = {
  'claude-code': CLAUDE_CODE_TOOLS,
  codex: { Shell: 'shell', ApplyPatch: 'edit', WebSearch: 'web' },
  opencode: {
    read: 'read',
    list: 'read',
    edit: 'edit',
    write: 'edit',
    patch: 'edit',
    multiedit: 'edit',
    bash: 'shell',
    webfetch: 'web',
    websearch: 'web',
    grep: 'search',
    glob: 'search',
    codesearch: 'search',
    task: 'agent',
  },
  doe: { read: 'read', edit: 'edit', write: 'edit', search: 'search', web_fetch: 'web' },
};

/** How an MCP tool's name starts on Claude Code and Codex: `mcp__<server>__<tool>`. */
const MCP_TOOL_PREFIX = 'mcp__';

/**
 * The kind of tool a call was, from the runtime's fixed table. A DorkOS tool
 * is `dorkos`; the caller says so, because each runtime spells DorkOS's tools
 * its own way. Any other `mcp__` name is `mcp`, whatever its server is called.
 * A name the runtime's table does not list is `other`.
 *
 * @param runtime - The runtime's type.
 * @param name - The tool name the runtime reported.
 * @param isDorkos - Whether this runtime's spelling marks it as a DorkOS tool.
 */
export function telemetryToolKind(
  runtime: string,
  name: string,
  isDorkos: boolean
): TelemetryToolKind {
  if (isDorkos) return 'dorkos';
  if (name.startsWith(MCP_TOOL_PREFIX)) return 'mcp';
  const table = Object.hasOwn(BUILT_IN_TOOL_KINDS, runtime)
    ? BUILT_IN_TOOL_KINDS[runtime]
    : undefined;
  return table && Object.hasOwn(table, name) ? (table[name] ?? 'other') : 'other';
}

// --- The event ---------------------------------------------------------------

/**
 * Properties for `agent_turn_completed`: which runtime, how the turn ended,
 * roughly how long, how many tokens and what it cost (each left out when the
 * runtime does not say), whether a prompt cache was used, the model family,
 * roughly how many tool calls, and which kinds of tool.
 */
export const AgentTurnCompletedProperties = z.strictObject({
  runtime: z.enum(TELEMETRY_RUNTIMES),
  ending: z.enum(TELEMETRY_TURN_ENDINGS),
  duration: z.enum(DURATION_BUCKETS),
  turnTokensIn: z.enum(TOKEN_BUCKETS).optional(),
  turnTokensOut: z.enum(TOKEN_BUCKETS).optional(),
  cacheUsed: z.boolean(),
  cost: z.enum(COST_BUCKETS).optional(),
  modelFamily: z.enum(TELEMETRY_MODEL_FAMILIES).optional(),
  toolCalls: z.enum(COUNT_BUCKETS),
  toolKinds: z.array(z.enum(TELEMETRY_TOOL_KINDS)).max(TELEMETRY_TOOL_KINDS.length),
});

/** The properties `agent_turn_completed` carries. */
export type AgentTurnCompleted = z.infer<typeof AgentTurnCompletedProperties>;

/**
 * What one turn reported, already reduced to numbers, flags and kinds: no
 * prompt, no output, no tool name. The model id is the one string, and it
 * becomes a family here.
 */
export interface TurnUsageHarvest {
  /** The runtime's type. */
  runtime: string;
  /** How the turn ended. */
  ending: TelemetryTurnEnding;
  /** Wall-clock turn length, in milliseconds. */
  durationMs: number;
  /** Turn-total input tokens, when the runtime reported them. */
  inputTokens?: number;
  /** Turn-total output tokens, when the runtime reported them. */
  outputTokens?: number;
  /** Whether the turn read from or wrote to a prompt cache. */
  cacheUsed: boolean;
  /** The turn's own cost in USD, when the runtime reported it. */
  costUsd?: number;
  /** The model id, when the runtime reported one. */
  model?: string;
  /** How many tool calls the turn started. */
  toolCalls: number;
  /** The kinds of tool the turn called. */
  toolKinds: Iterable<TelemetryToolKind>;
}

/**
 * The `agent_turn_completed` properties for one turn, or `null` for a runtime
 * the event may not name (a test runtime, one added later). Pure: the same
 * harvest always gives the same record.
 *
 * @param harvest - What the turn reported.
 */
export function buildTurnUsageRecord(harvest: TurnUsageHarvest): AgentTurnCompleted | null {
  if (!(TELEMETRY_RUNTIMES as readonly string[]).includes(harvest.runtime)) return null;
  const kinds = new Set(harvest.toolKinds);
  return {
    runtime: harvest.runtime as AgentTurnCompleted['runtime'],
    ending: harvest.ending,
    duration: bucketDuration(harvest.durationMs),
    ...(harvest.inputTokens !== undefined
      ? { turnTokensIn: bucketTokens(harvest.inputTokens) }
      : {}),
    ...(harvest.outputTokens !== undefined
      ? { turnTokensOut: bucketTokens(harvest.outputTokens) }
      : {}),
    cacheUsed: harvest.cacheUsed,
    ...(harvest.costUsd !== undefined ? { cost: bucketCost(harvest.costUsd) } : {}),
    ...(harvest.model !== undefined ? { modelFamily: telemetryModelFamily(harvest.model) } : {}),
    toolCalls: bucketCount(harvest.toolCalls),
    toolKinds: TELEMETRY_TOOL_KINDS.filter((kind) => kinds.has(kind)),
  };
}
