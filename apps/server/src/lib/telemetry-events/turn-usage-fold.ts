/**
 * Folds one run's turn into what it used, the same way for every runtime: the
 * one harvest the `usage` run fact (the turn usage ledger, DOR-5015),
 * `agent_turn_completed` (DOR-5004) and the operator's own `gen_ai.*` trace
 * span (DOR-5006) are all built from, so the three agree on every number.
 *
 * Each event is reduced the moment it passes: a status event to its numbers, a
 * tool call to its kind, an error to a few flags. No prompt, no output, no
 * error message and no tool name is kept; the model id is the one string. The
 * ledger keeps it as it is; the telemetry event sends only its family.
 *
 * How a turn ended follows the settlement rule in `@dorkos/shared/run-outcome`
 * (the last window decides; a stop is not a failure; a recovered error is not
 * a failure), read from the reason and the error's code alone.
 *
 * In `lib/` because two server domains fold turns, the session side (the run
 * meter) and telemetry (the trace span), and neither may import the other.
 *
 * @module lib/telemetry-events/turn-usage-fold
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
import type { TurnToolKindCounts } from '@dorkos/shared/turn-port';
import type { StreamEvent } from '@dorkos/shared/types';

/**
 * What one turn used: the telemetry harvest, plus what only the local ledger
 * and the operator's trace keep. The extra fields never reach
 * `buildTurnUsageRecord`'s output.
 */
export interface RunUsageHarvest extends TurnUsageHarvest {
  /** Turn-total tokens read from a prompt cache, when the runtime reported them. */
  cacheReadTokens?: number;
  /** Turn-total tokens written to a prompt cache, when the runtime reported them. */
  cacheCreationTokens?: number;
  /**
   * Turn-total thinking tokens, when the runtime reported them: a SHARE of
   * `outputTokens`, never an addition to it. Absent means "not reported",
   * which is not zero. Only the operator's trace carries it.
   */
  thinkingTokens?: number;
  /** How many calls of each tool kind the turn started. */
  toolCallsByKind: TurnToolKindCounts;
}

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
  /** Whether the turn's window is open: no `done` yet, or something reopened it since. */
  readonly open: boolean;
  /** The harvest, once the stream has ended. */
  harvest(end: StreamEnd, durationMs: number, stopRequested: boolean): RunUsageHarvest;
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
  let thinkingTokens: number | undefined;
  let turnCostUsd: number | undefined;
  let statusCostUsd: number | undefined;
  let cacheReadTokens: number | undefined;
  let cacheCreationTokens: number | undefined;
  let summedOutput: number | undefined;
  let summedCost: number | undefined;
  let summedCacheRead: number | undefined;
  let summedCacheCreation: number | undefined;
  /** OpenCode may announce one finished message twice; each is summed once. */
  const summedMessages = new Set<string>();
  let cacheUsed = false;
  const toolCallIds = new Set<string>();
  let unnamedToolCalls = 0;
  const toolCallsByKind = new Map<TelemetryToolKind, number>();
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
    thinkingTokens = count(data.turnThinkingTokens) ?? thinkingTokens;
    turnCostUsd = count(data.turnCostUsd) ?? turnCostUsd;
    statusCostUsd = count(data.costUsd) ?? statusCostUsd;
    // Turn totals; a status's own cache figures describe one request's window.
    cacheReadTokens = count(data.turnCacheReadTokens) ?? cacheReadTokens;
    cacheCreationTokens = count(data.turnCacheCreationTokens) ?? cacheCreationTokens;
    if ((count(data.cacheReadTokens) ?? 0) > 0 || (count(data.cacheCreationTokens) ?? 0) > 0) {
      cacheUsed = true;
    }
    if (data.limit !== null && typeof data.limit === 'object') limitSignal = true;
    if (sumsMessages) {
      const output = count(data.outputTokens);
      const cost = count(data.costUsd);
      const cacheRead = count(data.cacheReadTokens);
      const cacheCreation = count(data.cacheCreationTokens);
      // Numbers only: the same finished message announced again has the same ones.
      const message = [output, cost, data.contextTokens, cacheRead, cacheCreation].join('|');
      if ((output !== undefined || cost !== undefined) && !summedMessages.has(message)) {
        summedMessages.add(message);
        if (output !== undefined) summedOutput = (summedOutput ?? 0) + output;
        if (cost !== undefined) summedCost = (summedCost ?? 0) + cost;
        if (cacheRead !== undefined) summedCacheRead = (summedCacheRead ?? 0) + cacheRead;
        if (cacheCreation !== undefined) {
          summedCacheCreation = (summedCacheCreation ?? 0) + cacheCreation;
        }
      }
    }
  };

  const seeToolCall = (data: Record<string, unknown>): void => {
    if (typeof data.toolCallId === 'string') {
      // A call announced twice is one call, of one kind.
      if (toolCallIds.has(data.toolCallId)) return;
      toolCallIds.add(data.toolCallId);
    } else unnamedToolCalls += 1;
    const name = typeof data.toolName === 'string' ? data.toolName : '';
    const kind = telemetryToolKind(
      options.runtime,
      name,
      name !== '' && options.isDorkosTool(name)
    );
    toolCallsByKind.set(kind, (toolCallsByKind.get(kind) ?? 0) + 1);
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
    get open() {
      return open;
    },
    harvest(end, durationMs, stopRequested) {
      // A running session total is never one turn's cost (as in `ai-metadata.ts`).
      const costUsd = sumsMessages
        ? (turnCostUsd ?? summedCost)
        : options.costIsRunningTotal
          ? turnCostUsd
          : (turnCostUsd ?? statusCostUsd);
      const output = sumsMessages ? (outputTokens ?? summedOutput) : outputTokens;
      const cacheRead = sumsMessages ? (cacheReadTokens ?? summedCacheRead) : cacheReadTokens;
      const cacheCreation = sumsMessages
        ? (cacheCreationTokens ?? summedCacheCreation)
        : cacheCreationTokens;
      return {
        runtime: options.runtime,
        ending: ending(end, stopRequested),
        durationMs,
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(output !== undefined ? { outputTokens: output } : {}),
        ...(thinkingTokens !== undefined ? { thinkingTokens } : {}),
        ...(cacheRead !== undefined ? { cacheReadTokens: cacheRead } : {}),
        ...(cacheCreation !== undefined ? { cacheCreationTokens: cacheCreation } : {}),
        cacheUsed,
        ...(costUsd !== undefined ? { costUsd } : {}),
        ...(model !== undefined ? { model } : {}),
        toolCalls: toolCallIds.size + unnamedToolCalls,
        toolKinds: new Set(toolCallsByKind.keys()),
        toolCallsByKind: Object.fromEntries(toolCallsByKind),
      };
    },
  };
}
