/**
 * The two trace tools as capabilities (spec `computer-side-starts-alone` §5.1,
 * C9b): `relay_get_trace` and `relay_get_metrics` left the hand gate and Claude
 * Code's folder, and the registry now gates them on both MCP servers.
 *
 * What a person or an agent sees does not change:
 *
 * - **Names, words and inputs.** Each keeps its MCP tool name, description and
 *   input; an unknown argument is still dropped, and the search hint still
 *   comes from the description. `relay_get_metrics` still lists its exact
 *   result (`DeliveryMetricsSchema`) and answers it as structured content.
 * - **The gate.** Each is gated by its old tool name (`gateActionId`), so a
 *   stored setting, the audit name and the outside-words read keep that id.
 *   Tiers and area are the hand table's rows.
 * - **Tokenless access.** `relay_get_metrics` still answers without the local
 *   token on the login-off `/mcp` server (`readOnlyCarveOut`); `relay_get_trace`
 *   needs the local token (`GUARDED_READ_ONLY_TOOL_NAMES`).
 * - **Where they run.** Only while Relay runs (`requires: ['relay']`): off,
 *   they are listed nowhere and a call answers one named refusal, as Claude
 *   Code's session left them out before.
 * - **Who is offered them.** Claude Code's in-session server and the external
 *   `/mcp` server; the loopback listener hides them from Codex, OpenCode and
 *   Doe ({@link TRACE_TOOL_NAMES}) until C12g.
 *
 * @module services/relay/agent-tools/trace-capabilities
 */
import { z } from 'zod';
import { DeliveryMetricsSchema } from '@dorkos/shared/relay-schemas';
import {
  CapabilityToolError,
  defineCapability,
  unwrapMcpEnvelope,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import {
  GET_METRICS_DESCRIPTION,
  GET_TRACE_DESCRIPTION,
  GET_TRACE_INPUT,
  traceToolHandlers,
} from './trace-tools.js';

/** The two tools' MCP names, which the loopback listener hides until C12g. */
export const TRACE_TOOL_NAMES = ['relay_get_trace', 'relay_get_metrics'] as const;

/** What a call answers when the registry was composed without the tool deps. */
const NOTHING_WIRED = 'The DorkOS tools are still starting on this server.';

/**
 * Run one tool's handler for one call and hand back its plain payload, or throw
 * its refusal as a {@link CapabilityToolError} so the wire envelope is the same.
 *
 * @param deps - The registry's dependency bag.
 * @param name - The tool's MCP name.
 * @param input - The parsed input.
 */
async function runTool(
  deps: CapabilityDeps,
  name: (typeof TRACE_TOOL_NAMES)[number],
  input: unknown
): Promise<unknown> {
  const tools = deps.operatorDeps;
  if (!tools) throw new CapabilityToolError({ error: NOTHING_WIRED });
  const handlers = traceToolHandlers(tools);
  const envelope =
    name === 'relay_get_trace'
      ? await handlers.relay_get_trace(input as { messageId: string })
      : await handlers.relay_get_metrics();
  return unwrapMcpEnvelope(envelope);
}

/** The MCP surface both share: its old name, both servers, its old input rules. */
function surfaceOf(toolName: (typeof TRACE_TOOL_NAMES)[number]) {
  return {
    toolName,
    servers: ['in-session' as const, 'external' as const],
    unknownArguments: 'drop' as const,
    searchHintFrom: 'description' as const,
    annotations: { idempotentHint: true },
  };
}

/** The service both need: Relay. */
const RELAY = ['relay'] as const;

/** The trace tools agents call, on the in-session and external MCP servers. */
export const relayTraceAgentToolsDomain: CapabilityDomain = {
  name: 'relay',
  capabilities: [
    defineCapability({
      id: 'relay.get_trace',
      gateActionId: 'relay_get_trace',
      title: 'Read a message trace',
      description: GET_TRACE_DESCRIPTION,
      tier: 'observe',
      area: 'messages',
      auditAction: 'mcp.relay_get_trace',
      requires: RELAY,
      input: z.object(GET_TRACE_INPUT),
      output: z.unknown(),
      // Needs the local token on the login-off `/mcp` server (`GUARDED_READ_ONLY_TOOL_NAMES`).
      surfaces: { mcp: surfaceOf('relay_get_trace') },
      invoke: (deps, input) => runTool(deps, 'relay_get_trace', input),
    }),
    defineCapability({
      id: 'relay.get_metrics',
      gateActionId: 'relay_get_metrics',
      title: 'Read messaging counters',
      description: GET_METRICS_DESCRIPTION,
      tier: 'observe',
      area: 'messages',
      auditAction: 'mcp.relay_get_metrics',
      requires: RELAY,
      input: z.object({}),
      output: DeliveryMetricsSchema,
      surfaces: {
        // Tokenless on the login-off `/mcp` server, as the legacy list had it: counts only.
        mcp: { ...surfaceOf('relay_get_metrics'), readOnlyCarveOut: true, structuredOutput: true },
      },
      invoke: (deps, input) =>
        runTool(deps, 'relay_get_metrics', input) as Promise<z.infer<typeof DeliveryMetricsSchema>>,
    }),
  ],
};
