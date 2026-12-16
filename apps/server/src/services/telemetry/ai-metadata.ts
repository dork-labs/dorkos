/**
 * AI-run metadata harvesting for the runtime-turn boundary (ADR 260713-143958
 * Phase 7). One place turns the per-turn usage a runtime already reports into
 * two independent observability outputs, both metadata-only:
 *
 * - **Plane 2 — the operator's own trace.** When tracing is on, the turn's
 *   `gen_ai.*` OpenTelemetry semantic-convention attributes (model, token
 *   counts, cost) are set on the existing `runtime.send_message` span, so an
 *   operator piping spans to a file or their own OTLP stack gets standards-based
 *   LLM observability for free. Nothing reaches DorkOS.
 * - **Plane 1, Tier 2 — the opt-in bridge.** When (and only when) the operator
 *   has turned on `telemetry.aiMetadata`, a `$ai_generation` event is emitted per
 *   turn to DorkOS's own ingest. The bridge is installed as a nullable callback
 *   here by {@link setAiMetadataBridge}; when it is null the bridge is off.
 *
 * The two are wired independently: tracing gates the span, the bridge callback
 * gates the event. Either, both, or neither can be active. Both read the shared
 * turn usage fold (`lib/telemetry-events/turn-usage-fold.ts`), the same one the
 * usage ledger reads, which keeps only numbers, the model id and coarse flags —
 * never a prompt, a path, or content — so nothing content-shaped can reach a
 * span attribute or a bridge event even if a runtime were to attach extra
 * fields to an event.
 *
 * @module services/telemetry/ai-metadata
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  createTurnUsageFold,
  type RunUsageHarvest,
  type StreamEnd,
} from '../../lib/telemetry-events/turn-usage-fold.js';
import { startSpan, isTracingEnabled } from './otel.js';
import { createToolCallFold, type AiToolCall } from './ai-tool-calls.js';
import { SPAN, ATTR, GEN_AI, GEN_AI_OPERATION, genAiProviderName } from './attributes.js';

/**
 * The non-content metadata harvested from one completed runtime turn. Every
 * field is a coarse id, a count, a duration, or a cost — the complete set of
 * things the AI-observability path may ever carry.
 */
export interface AiTurnMetadata {
  /** The DorkOS runtime id (`claude-code` | `codex` | `opencode`). Always known. */
  runtime: string;
  /** The model that answered the turn, when the runtime reported one. */
  model?: string;
  /** Turn-total input tokens (summed across the turn), when known. */
  inputTokens?: number;
  /** Turn-total output tokens (summed across the turn), when known. */
  outputTokens?: number;
  /** Turn cost in USD, when the runtime reported one. */
  costUsd?: number;
  /** Wall-clock turn duration in milliseconds. Always known. */
  latencyMs: number;
  /** Whether the turn failed or ran into a limit, as the run-level fold reads it. */
  failed: boolean;
  /** The turn's tool calls, each reduced to its kind, time and error flag. */
  toolCalls: AiToolCall[];
}

/** The bridge sink installed by the AI-metadata reporter; null when the bridge is off. */
type AiMetadataBridge = (metadata: AiTurnMetadata) => void;

let bridge: AiMetadataBridge | null = null;

/**
 * Install (or, with `null`, tear down) the Tier 2 bridge sink. Called once at
 * boot by the composition root after it has resolved `telemetry.aiMetadata`
 * consent: it passes the reporter's emit function when the bridge is on, and
 * `null` when off. Wiring it BEFORE runtimes register lets {@link isAiBridgeEnabled}
 * report the right state at the single runtime-wrap seam.
 *
 * @param sink - The per-turn emit function, or `null` to disable the bridge.
 */
export function setAiMetadataBridge(sink: AiMetadataBridge | null): void {
  bridge = sink;
}

/** Whether the opt-in AI-metadata bridge is currently installed. */
export function isAiBridgeEnabled(): boolean {
  return bridge !== null;
}

/** The runtime a turn ran on, as its cost reading needs it. */
export type CostRuntime = Pick<AgentRuntime, 'type' | 'getCapabilities'>;

/**
 * Whether a runtime's status `costUsd` is the session's RUNNING total, never one turn's, as it
 * declares (`RuntimeCapabilities.costUsdIsRunningTotal`). A runtime whose capabilities can't be
 * read is taken at its status cost, as every runtime but Claude Code reports it.
 */
function reportsRunningCost(runtime: CostRuntime): boolean {
  try {
    return runtime.getCapabilities().costUsdIsRunningTotal === true;
  } catch {
    return false;
  }
}

/**
 * A turn's own cost from what its runtime reported, or `undefined` when it reported none. For a
 * runtime whose status `costUsd` is the session's RUNNING total there is no fallback to it.
 */
function turnCostOf(runningTotal: boolean, state: HarvestState): number | undefined {
  return state.turnCostUsd ?? (runningTotal ? undefined : state.costUsd);
}

/**
 * Read one turn's own cost off its events as they pass: `see` each event, then `costUsd` once the
 * turn ends (`undefined` when none was reported). Used by the teammate turn cost
 * (`core/turn-power/teammate-turn-cost.ts`). The last status wins, so unlike the shared usage fold
 * the trace and the bridge read, it does not sum OpenCode's per-message costs.
 *
 * @param runtime - The runtime the turn ran on.
 */
export function turnCostReader(runtime: CostRuntime): {
  see: (event: StreamEvent) => void;
  costUsd: () => number | undefined;
} {
  const state: HarvestState = {};
  const runningTotal = reportsRunningCost(runtime);
  return {
    see: (event) => harvestEvent(event, state),
    costUsd: () => turnCostOf(runningTotal, state),
  };
}

/** Whether either observability output (span or bridge) is active for a turn. */
export function isAiObservabilityActive(): boolean {
  return isTracingEnabled() || bridge !== null;
}

/** The two cost fields {@link turnCostReader} reads; the last value of each wins. */
interface HarvestState {
  costUsd?: number;
  /** The turn's own cost, when the runtime separates it from the running cost. */
  turnCostUsd?: number;
}

/**
 * Fold one StreamEvent into the cost reading. Reads ONLY the two cost numbers
 * off a `session_status` event's data; any other event or field is ignored.
 *
 * @param event - A StreamEvent from the turn.
 * @param state - The mutable accumulator (last value wins).
 */
function harvestEvent(event: StreamEvent, state: HarvestState): void {
  if (event.type !== 'session_status') return;
  const data = event.data as { costUsd?: unknown; turnCostUsd?: unknown };
  if (typeof data.costUsd === 'number') state.costUsd = data.costUsd;
  if (typeof data.turnCostUsd === 'number') state.turnCostUsd = data.turnCostUsd;
}

/**
 * The `gen_ai.*` attributes for one turn, from the run-level usage fold, so the
 * span carries the numbers the usage ledger and `agent_turn_completed` carry
 * (DOR-5006). Pure; a value the runtime did not report is left off, never zero.
 *
 * @param harvest - What the turn used, from the shared fold.
 * @param sessionId - The opaque DorkOS session id.
 */
function genAiSpanAttributes(
  harvest: RunUsageHarvest,
  sessionId: string
): Record<string, string | number> {
  const optional: Array<[string, string | number | undefined]> = [
    [GEN_AI.RESPONSE_MODEL, harvest.model],
    [GEN_AI.USAGE_INPUT_TOKENS, harvest.inputTokens],
    [GEN_AI.USAGE_OUTPUT_TOKENS, harvest.outputTokens],
    [GEN_AI.USAGE_CACHE_READ_INPUT_TOKENS, harvest.cacheReadTokens],
    [GEN_AI.USAGE_CACHE_CREATION_INPUT_TOKENS, harvest.cacheCreationTokens],
    [GEN_AI.USAGE_REASONING_OUTPUT_TOKENS, harvest.thinkingTokens],
    [GEN_AI.COST_USD, harvest.costUsd],
  ];
  return {
    [GEN_AI.OPERATION_NAME]: GEN_AI_OPERATION.INVOKE_AGENT,
    [GEN_AI.PROVIDER_NAME]: genAiProviderName(harvest.runtime),
    [GEN_AI.SYSTEM]: harvest.runtime,
    [GEN_AI.CONVERSATION_ID]: sessionId,
    ...Object.fromEntries(optional.filter(([, value]) => value !== undefined)),
  };
}

/**
 * Wrap one runtime `sendMessage` turn so its AI-run metadata is harvested. Items
 * pass through untouched. On completion (or error), sets the `gen_ai.*`
 * attributes on the `runtime.send_message` span when tracing is on, and hands
 * the metadata to the opt-in bridge when it is installed. Both read the shared
 * turn usage fold, the one the usage ledger reads.
 *
 * Only called from {@link import('./trace-runtime.js').traceRuntime} when at
 * least one output is active, so the off-path pays nothing.
 *
 * @param runtime - The runtime the turn runs on (`target`).
 * @param sessionId - The DorkOS session id (an opaque id, stamped on the span).
 * @param source - The runtime's real `sendMessage` generator.
 */
export async function* observeRuntimeTurn(
  runtime: CostRuntime,
  sessionId: string,
  source: AsyncGenerator<StreamEvent>
): AsyncGenerator<StreamEvent> {
  const runtimeType = runtime.type;
  // A no-op span when tracing is off (bridge-only case) — attribute writes below
  // are then free, and the bridge still fires.
  const span = isTracingEnabled()
    ? startSpan(SPAN.RUNTIME_SEND_MESSAGE, {
        [ATTR.RUNTIME]: runtimeType,
        [ATTR.SESSION_ID]: sessionId,
      })
    : null;
  const startedAt = Date.now();
  // Only token and cost numbers are read off this fold here, so tool kinds
  // (which need the space side's DorkOS-tool test) do not matter to it.
  const fold = createTurnUsageFold({
    runtime: runtimeType,
    isDorkosTool: () => false,
    costIsRunningTotal: reportsRunningCost(runtime),
  });
  // Tool calls feed only the bridge's sampled trace, so the span-only path skips them.
  const toolCalls = bridge ? createToolCallFold(runtimeType, Date.now) : null;
  let count = 0;
  let end: StreamEnd = 'abandoned';
  try {
    for await (const item of source) {
      count++;
      fold.see(item);
      toolCalls?.see(item);
      yield item;
    }
    end = 'finished';
  } catch (err) {
    end = 'threw';
    span?.markError();
    throw err;
  } finally {
    const latencyMs = Date.now() - startedAt;
    // The cost follows the fold's rule: for a runtime whose `costUsd` is a
    // session RUNNING total there is no fallback, so a turn whose share could
    // not be derived reports no cost rather than the whole session's.
    const harvest = fold.harvest(end, latencyMs, false);
    if (span) {
      span.setAttr(ATTR.EVENT_COUNT, count);
      // The thinking and cache counts go only to the OPERATOR's own trace
      // (plane 2, which leaves nothing with DorkOS), never to the consent-gated
      // bridge below: `docs/self-hosting/telemetry.mdx` lists what that bridge
      // sends, and widening it is a consent decision with a docs edit attached.
      for (const [key, value] of Object.entries(genAiSpanAttributes(harvest, sessionId))) {
        span.setAttr(key, value);
      }
      span.end();
    }
    if (bridge) {
      bridge({
        runtime: runtimeType,
        ...(harvest.model !== undefined ? { model: harvest.model } : {}),
        ...(harvest.inputTokens !== undefined ? { inputTokens: harvest.inputTokens } : {}),
        ...(harvest.outputTokens !== undefined ? { outputTokens: harvest.outputTokens } : {}),
        ...(harvest.costUsd !== undefined ? { costUsd: harvest.costUsd } : {}),
        latencyMs,
        failed: harvest.ending === 'failed' || harvest.ending === 'limited',
        toolCalls: toolCalls?.calls() ?? [],
      });
    }
  }
}
