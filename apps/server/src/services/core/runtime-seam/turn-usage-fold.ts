/**
 * Folds one turn's events into what `agent_turn_completed` needs (DOR-5004),
 * the same way for every runtime.
 *
 * Each event is reduced the moment it passes: a status event to its numbers, a
 * tool call to its kind, an error to a few flags. No prompt, no output, no
 * error message and no tool name is kept; the model id is the one string, and
 * it becomes a family when the record is built.
 *
 * How a turn ended follows the settlement rule in `@dorkos/shared/run-outcome`
 * (the last window decides; a stop is not a failure; a recovered error is not
 * a failure), read from the reason and the error's code alone.
 *
 * @module services/core/runtime-seam/turn-usage-fold
 */
import {
  isAbsolvingTerminalReason,
  isNonFatalErrorCode,
  isUnrequestedAbortFailure,
  readStopWasRequested,
} from '@dorkos/shared/run-outcome';
import { isInterruptedTerminalReason } from '@dorkos/shared/schemas';
import {
  telemetryToolKind,
  type TelemetryToolKind,
  type TelemetryTurnEnding,
  type TurnUsageHarvest,
} from '@dorkos/shared/telemetry-product-events';
import type { StreamEvent } from '@dorkos/shared/types';

/** The error codes that mean the account ran into a usage limit. */
const LIMIT_ERROR_CODES: ReadonlySet<string> = new Set(['rate_limit', 'credits_unavailable']);

/** The error categories that mean the turn ran into a spending limit. */
const LIMIT_ERROR_CATEGORIES: ReadonlySet<string> = new Set(['budget_exceeded']);

/** Events that open a new window after a `done`, as `run-outcome` counts them. */
const REOPENING: ReadonlySet<StreamEvent['type']> = new Set([
  'text_delta',
  'thinking_delta',
  'tool_call_start',
]);

/** How the stream itself ended, as the seam saw it. */
export type StreamEnd = 'finished' | 'threw' | 'abandoned';

/** The fold's inputs: who ran the turn, and how to tell DorkOS's own tools. */
export interface TurnUsageFoldOptions {
  /** The runtime's type. */
  runtime: string;
  /** Whether a tool name is one of DorkOS's own, as this runtime spells it. */
  isDorkosTool: (name: string) => boolean;
  /** Whether the runtime's status `costUsd` is the session's running total, never one turn's. */
  costIsRunningTotal: boolean;
}

/** A running fold over one turn. */
export interface TurnUsageFold {
  /** Fold one event. Never throws. */
  see(event: StreamEvent): void;
  /** The harvest, once the stream has ended. */
  harvest(end: StreamEnd, durationMs: number, stopRequested: boolean): TurnUsageHarvest;
}

/** A finite, non-negative number, or `undefined`. */
function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Start a fold for one turn.
 *
 * @param options - The runtime, and how to tell its DorkOS tools.
 */
export function createTurnUsageFold(options: TurnUsageFoldOptions): TurnUsageFold {
  // OpenCode reports one status per assistant message, not per turn, so its
  // per-message output and cost are summed. Every other runtime reports turn
  // totals (`turn*`) on its last status, and the last value wins.
  const sumsMessages = options.runtime === 'opencode';
  let model: string | undefined;
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let turnCostUsd: number | undefined;
  let statusCostUsd: number | undefined;
  let summedOutput: number | undefined;
  let summedCost: number | undefined;
  /** OpenCode may announce one finished message twice; each is summed once. */
  const summedMessages = new Set<string>();
  let cacheUsed = false;
  const toolCallIds = new Set<string>();
  let unnamedToolCalls = 0;
  const toolKinds = new Set<TelemetryToolKind>();
  // The open window's ending, reset when a window reopens.
  let open = true;
  let terminalReason: string | undefined;
  let stopWasRequested: boolean | undefined;
  let fatalError = false;
  let limitSignal = false;

  const seeStatus = (data: Record<string, unknown>): void => {
    if (typeof data.model === 'string') model = data.model;
    inputTokens = count(data.turnInputTokens) ?? inputTokens;
    outputTokens = count(data.turnOutputTokens) ?? outputTokens;
    turnCostUsd = count(data.turnCostUsd) ?? turnCostUsd;
    statusCostUsd = count(data.costUsd) ?? statusCostUsd;
    if ((count(data.cacheReadTokens) ?? 0) > 0 || (count(data.cacheCreationTokens) ?? 0) > 0) {
      cacheUsed = true;
    }
    if (data.limit !== null && typeof data.limit === 'object') limitSignal = true;
    if (sumsMessages) {
      const output = count(data.outputTokens);
      const cost = count(data.costUsd);
      // Numbers only: the same finished message announced again has the same ones.
      const message = [output, cost, data.contextTokens, data.cacheReadTokens].join('|');
      if ((output !== undefined || cost !== undefined) && !summedMessages.has(message)) {
        summedMessages.add(message);
        if (output !== undefined) summedOutput = (summedOutput ?? 0) + output;
        if (cost !== undefined) summedCost = (summedCost ?? 0) + cost;
      }
    }
  };

  const seeToolCall = (data: Record<string, unknown>): void => {
    if (typeof data.toolCallId === 'string') toolCallIds.add(data.toolCallId);
    else unnamedToolCalls += 1;
    const name = typeof data.toolName === 'string' ? data.toolName : '';
    toolKinds.add(
      telemetryToolKind(options.runtime, name, name !== '' && options.isDorkosTool(name))
    );
  };

  const seeError = (data: Record<string, unknown>): void => {
    const code = typeof data.code === 'string' ? data.code : undefined;
    if (code !== undefined && LIMIT_ERROR_CODES.has(code)) limitSignal = true;
    if (typeof data.category === 'string' && LIMIT_ERROR_CATEGORIES.has(data.category)) {
      limitSignal = true;
    }
    if (!isNonFatalErrorCode(code)) fatalError = true;
  };

  const see = (event: StreamEvent): void => {
    if (!open && REOPENING.has(event.type)) {
      open = true;
      terminalReason = undefined;
      fatalError = false;
      limitSignal = false;
    }
    const data = (event.data ?? {}) as Record<string, unknown>;
    if (typeof data.terminalReason === 'string') {
      terminalReason = data.terminalReason;
      stopWasRequested = readStopWasRequested(event);
    }
    if (event.type === 'session_status') seeStatus(data);
    else if (event.type === 'tool_call_start') seeToolCall(data);
    else if (event.type === 'error') seeError(data);
    else if (event.type === 'done') open = false;
  };

  const ending = (end: StreamEnd, stopRequested: boolean): TelemetryTurnEnding => {
    const failure: TelemetryTurnEnding = limitSignal ? 'limited' : 'failed';
    if (end === 'threw') return failure;
    if (isInterruptedTerminalReason(terminalReason)) {
      return isUnrequestedAbortFailure(stopWasRequested, fatalError) ? failure : 'stopped';
    }
    if (end === 'abandoned' || stopRequested) return 'stopped';
    if (terminalReason === 'error') return failure;
    if (isAbsolvingTerminalReason(terminalReason)) return 'completed';
    return fatalError ? failure : 'completed';
  };

  return {
    see(event) {
      try {
        see(event);
      } catch {
        // A fold that cannot read an event skips it; the turn never sees it.
      }
    },
    harvest(end, durationMs, stopRequested) {
      // A running session total is never one turn's cost (as in `ai-metadata.ts`).
      const costUsd = sumsMessages
        ? (turnCostUsd ?? summedCost)
        : options.costIsRunningTotal
          ? turnCostUsd
          : (turnCostUsd ?? statusCostUsd);
      const output = sumsMessages ? (outputTokens ?? summedOutput) : outputTokens;
      return {
        runtime: options.runtime,
        ending: ending(end, stopRequested),
        durationMs,
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(output !== undefined ? { outputTokens: output } : {}),
        cacheUsed,
        ...(costUsd !== undefined ? { costUsd } : {}),
        ...(model !== undefined ? { model } : {}),
        toolCalls: toolCallIds.size + unnamedToolCalls,
        toolKinds,
      };
    },
  };
}
