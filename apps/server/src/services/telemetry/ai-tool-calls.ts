/**
 * Folds one turn's tool calls into what a PostHog AI span may carry (DOR-5005):
 * each call's tool KIND from the fixed list `agent_turn_completed` uses, how
 * long it ran, and whether it failed. Nothing else is read off a tool event: no
 * tool name past the kind lookup, no input, no result, no path.
 *
 * @module services/telemetry/ai-tool-calls
 */
import { telemetryToolKind, type TelemetryToolKind } from '@dorkos/shared/telemetry-product-events';
import type { StreamEvent } from '@dorkos/shared/types';

/**
 * The most tool calls one turn keeps. A turn past it still sends its trace;
 * the calls after the cap are left out, so one long turn cannot flood a batch.
 */
const AI_TURN_TOOL_CALLS_MAX = 100;

/** One tool call, reduced to what a span carries. */
export interface AiToolCall {
  /** The tool's kind, never its name. */
  kind: TelemetryToolKind;
  /** From the call starting to its result, when the runtime reported a result. */
  latencyMs?: number;
  /** Whether the runtime said the call failed. */
  isError: boolean;
}

/** A running fold over one turn's tool calls. */
export interface ToolCallFold {
  /** Fold one event. Never throws. */
  see(event: StreamEvent): void;
  /** The calls so far, in the order they started. */
  calls(): AiToolCall[];
}

/** A call while the turn runs: its kind, when it started, and what it became. */
interface OpenCall extends AiToolCall {
  startedAt: number;
}

/**
 * Start a fold for one turn's tool calls.
 *
 * @param runtime - The runtime's type, for its tool-kind table.
 * @param now - The clock, in milliseconds.
 */
export function createToolCallFold(runtime: string, now: () => number): ToolCallFold {
  const ordered: OpenCall[] = [];
  const byId = new Map<string, OpenCall>();

  const start = (data: Record<string, unknown>): void => {
    const id = typeof data.toolCallId === 'string' ? data.toolCallId : undefined;
    // A call announced twice is one call.
    if (id !== undefined && byId.has(id)) return;
    if (ordered.length >= AI_TURN_TOOL_CALLS_MAX) return;
    const name = typeof data.toolName === 'string' ? data.toolName : '';
    // DorkOS's own tools read as `mcp` here, as in the run-level fold this seam uses.
    const call: OpenCall = {
      kind: telemetryToolKind(runtime, name, false),
      isError: false,
      startedAt: now(),
    };
    ordered.push(call);
    if (id !== undefined) byId.set(id, call);
  };

  const settle = (data: Record<string, unknown>, isResult: boolean): void => {
    const call = typeof data.toolCallId === 'string' ? byId.get(data.toolCallId) : undefined;
    if (!call) return;
    if (data.status === 'error') call.isError = true;
    if (isResult && call.latencyMs === undefined) {
      call.latencyMs = Math.max(0, now() - call.startedAt);
    }
  };

  return {
    see(event) {
      try {
        const data = (event.data ?? {}) as Record<string, unknown>;
        if (event.type === 'tool_call_start') start(data);
        else if (event.type === 'tool_call_end') settle(data, false);
        else if (event.type === 'tool_result') settle(data, true);
      } catch {
        // A fold that cannot read an event skips it; the turn never sees it.
      }
    },
    calls() {
      return ordered.map(({ kind, latencyMs, isError }) => ({
        kind,
        ...(latencyMs !== undefined ? { latencyMs } : {}),
        isError,
      }));
    },
  };
}
