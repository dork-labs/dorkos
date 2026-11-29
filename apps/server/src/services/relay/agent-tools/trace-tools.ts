/**
 * The two trace tools' handlers and words (`relay_get_trace`,
 * `relay_get_metrics`), as plain definitions the capabilities in
 * `./trace-capabilities.ts` run (spec `computer-side-starts-alone` §5.1, C9b).
 * They left Claude Code's folder: no Claude SDK `tool()` here, and they read
 * nothing in another domain, so they need no reach.
 *
 * @module services/relay/agent-tools/trace-tools
 */
import { z } from 'zod';
import type { AgentToolDeps } from '../../core/agent-tool-kit/agent-tool-kit.js';
import { jsonContent } from '../../core/agent-tool-kit/agent-tool-kit.js';

/** `relay_get_trace`'s description, which the model reads. */
export const GET_TRACE_DESCRIPTION =
  'Get the full delivery trace for a message. Returns all spans in the trace chain.';
/** `relay_get_metrics`' description, which the model reads. */
export const GET_METRICS_DESCRIPTION =
  'Get aggregate delivery metrics for message delivery. Includes counts, delivery-latency stats ' +
  '(avg, p50, p95, p99, all in ms — null when no deliveries are in the window), and budget rejections.';

/** `relay_get_trace`'s input. */
export const GET_TRACE_INPUT = {
  messageId: z.string().describe('Message ID to look up the trace for'),
};

/** What a trace handler answers: JSON text, flagged on failure. */
type TraceToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

/**
 * The trace handlers, by MCP name. Each answers that tracing is off when the
 * trace store is not there, as the hand tools did on `/mcp`.
 *
 * @param deps - Shared MCP tool dependencies.
 */
export function traceToolHandlers(deps: AgentToolDeps): {
  relay_get_trace: (args: { messageId: string }) => Promise<TraceToolResult>;
  relay_get_metrics: () => Promise<TraceToolResult>;
} {
  const off = () =>
    jsonContent({ error: 'Message tracing is off', code: 'TRACING_DISABLED' }, true);
  return {
    relay_get_trace: async (args) => {
      const store = deps.traceStore;
      if (!store) return off();
      const span = store.getSpanByMessageId(args.messageId);
      if (!span) return jsonContent({ error: 'Trace not found', messageId: args.messageId }, true);
      return jsonContent({ traceId: span.traceId, spans: store.getTrace(span.traceId) });
    },
    relay_get_metrics: async () => {
      if (!deps.traceStore) return off();
      return jsonContent(deps.traceStore.getMetrics());
    },
  };
}
