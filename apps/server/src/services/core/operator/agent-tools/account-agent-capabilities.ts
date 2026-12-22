/**
 * The account and agent-creation tools as capabilities (spec
 * `computer-side-starts-alone` §5.1, C9b): `accounts_usage`, `accounts_probe`
 * and `create_agent` left the hand gate and Claude Code's folder, and the
 * registry now gates them on both MCP servers. `accounts_usage_breakdown`
 * (DOR-3590) was born a capability, with no old gate id, in its own domain
 * beside them (`./usage-breakdown-capability.ts`).
 *
 * What a person or an agent sees does not change:
 *
 * - **Names, words and inputs.** Each keeps its MCP tool name, description and
 *   input; an unknown argument is still dropped, and the search hint still
 *   comes from the description. `accounts_usage` still lists its result on
 *   `/mcp` and answers it as structured content.
 * - **The gate.** Each is gated by its old tool name (`gateActionId`), so a
 *   stored setting, the card, `HUB_OWNED_ACTIONS` (`create_agent`), the Claude
 *   session's own allow lists and the audit name keep that id. Tiers, areas
 *   and card fields are the hand table's rows.
 * - **The local token.** `accounts_usage` needs it on the login-off `/mcp`
 *   server (`GUARDED_READ_ONLY_TOOL_NAMES`); the other two change things.
 * - **A turn that read outside words.** The account tools still refuse it,
 *   unless its chat is set to Full, read from the session the registry verified.
 * - **Who is offered them.** Claude Code's in-session server and the external
 *   `/mcp` server; the loopback listener hides them from Codex, OpenCode and
 *   Doe ({@link ACCOUNT_AGENT_TOOL_NAMES}) until C12b and C12j.
 *
 * @module services/core/operator/agent-tools/account-agent-capabilities
 */
import { z } from 'zod';
import { AccountUsageSchema } from '@dorkos/shared/account-usage';
import {
  CapabilityToolError,
  defineCapability,
  unwrapMcpEnvelope,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/registry.js';
import type { TaskProvenanceResolver } from '../../agent-tool-kit/agent-tool-kit.js';
import {
  ACCOUNTS_PROBE_DESCRIPTION,
  ACCOUNTS_PROBE_INPUT,
  ACCOUNTS_USAGE_DESCRIPTION,
  runAccountsProbe,
  runAccountsUsage,
} from './account-tools.js';
import {
  CREATE_AGENT_DESCRIPTION,
  CREATE_AGENT_INPUT,
  createCreateAgentHandler,
} from './create-agent-tool.js';

/** The account tools' MCP names, which the loopback listener hides until C12b. */
export const ACCOUNT_TOOL_NAMES = ['accounts_usage', 'accounts_probe'] as const;

/** `create_agent`'s MCP name, which the loopback listener hides until C12j. */
export const CREATE_AGENT_TOOL_NAMES = ['create_agent'] as const;

/**
 * Every tool this file converts.
 *
 * @internal Exported for testing.
 */
export const ACCOUNT_AGENT_TOOL_NAMES = [
  ...ACCOUNT_TOOL_NAMES,
  ...CREATE_AGENT_TOOL_NAMES,
] as const;

/** What a call answers when the registry was composed without the tool deps. */
const NOTHING_WIRED = 'The DorkOS tools are still starting on this server.';

/** Why the account tools have no area a person can switch off, as their hand rows said. */
const ALWAYS_ON = 'always on';

type McpTool = (typeof ACCOUNT_AGENT_TOOL_NAMES)[number];

/**
 * The calling session and its agent, on the in-session server, as the registry
 * verified them; none on any other surface, which has no turn to be marked.
 * Every in-session call is asked about its mark, with whatever the context
 * carries: a call with no session id is still asked by its agent, and one whose
 * agent did not verify by its session.
 *
 * @param context - What the registry verified about this call.
 */
export function provenanceOf(
  context: CapabilityHandlerContext
): TaskProvenanceResolver | undefined {
  if (context.mcpServer !== 'in-session') return undefined;
  const { sessionId, identity } = context;
  return () => ({
    ...(sessionId ? { sessionId } : {}),
    ...(identity ? { agentPath: identity.agentPath } : {}),
  });
}

/**
 * Run one tool's handler for one call and hand back its plain payload, or throw
 * its refusal as a {@link CapabilityToolError} so the wire envelope is the same.
 *
 * @param deps - The registry's dependency bag.
 * @param name - The tool's MCP name.
 * @param input - The parsed input.
 * @param context - Who the registry verified is calling.
 */
async function runTool(
  deps: CapabilityDeps,
  name: McpTool,
  input: unknown,
  context: CapabilityHandlerContext
): Promise<unknown> {
  const tools = deps.operatorDeps;
  if (!tools) throw new CapabilityToolError({ error: NOTHING_WIRED });
  const provenance = provenanceOf(context);
  const envelope =
    name === 'accounts_usage'
      ? await runAccountsUsage(tools, provenance)
      : name === 'accounts_probe'
        ? await runAccountsProbe(tools, input as { account: string }, provenance)
        : await createCreateAgentHandler(tools)(input as never, {
            ...(context.sessionId ? { sessionId: context.sessionId } : {}),
            ...(context.identity ? { agentPath: context.identity.agentPath } : {}),
          });
  return unwrapMcpEnvelope(envelope);
}

/** The MCP surface every moved tool shares: its old name, both servers, its old input rules. */
function surfaceOf(
  toolName: McpTool,
  annotations: { idempotentHint: boolean },
  extra: { structuredOutput?: true } = {}
) {
  return {
    toolName,
    servers: ['in-session' as const, 'external' as const],
    unknownArguments: 'drop' as const,
    searchHintFrom: 'description' as const,
    annotations,
    ...extra,
  };
}

/** `accounts_usage`'s listed result, as its hand form listed it on `/mcp`. */
const ACCOUNTS_USAGE_OUTPUT = z.object({ accounts: z.array(AccountUsageSchema) });

/** The account tools agents call, on the in-session and external MCP servers. */
export const runtimesAccountToolsDomain: CapabilityDomain = {
  name: 'runtimes',
  capabilities: [
    defineCapability({
      id: 'runtimes.read_account_usage',
      gateActionId: 'accounts_usage',
      title: 'Read how much of each Claude account is used',
      description: ACCOUNTS_USAGE_DESCRIPTION,
      tier: 'observe',
      area: null,
      areaNote: ALWAYS_ON,
      auditAction: 'mcp.accounts_usage',
      input: z.object({}),
      output: ACCOUNTS_USAGE_OUTPUT,
      // Needs the local token on the login-off `/mcp` server (`GUARDED_READ_ONLY_TOOL_NAMES`).
      surfaces: {
        mcp: surfaceOf('accounts_usage', { idempotentHint: true }, { structuredOutput: true }),
      },
      invoke: (deps, input, context) =>
        runTool(deps, 'accounts_usage', input, context) as Promise<
          z.infer<typeof ACCOUNTS_USAGE_OUTPUT>
        >,
    }),
    defineCapability({
      id: 'runtimes.probe_account_usage',
      gateActionId: 'accounts_probe',
      title: "Check a Claude account's usage without running a turn",
      description: ACCOUNTS_PROBE_DESCRIPTION,
      // Starts Claude Code on an idle prompt: no turn, no spend, no transcript, at most once a
      // minute per account. It changes nothing a person owns, so no area switches it off.
      tier: 'act',
      area: null,
      areaNote: 'reads usage only: no turn runs, nothing is spent, nothing a person owns changes',
      auditAction: 'mcp.accounts_probe',
      input: z.object(ACCOUNTS_PROBE_INPUT),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf('accounts_probe', { idempotentHint: true }) },
      invoke: (deps, input, context) => runTool(deps, 'accounts_probe', input, context),
    }),
  ],
};

/** `create_agent`, on the in-session and external MCP servers. */
export const agentsCreateAgentToolsDomain: CapabilityDomain = {
  name: 'agents',
  capabilities: [
    defineCapability({
      id: 'agents.create_agent',
      gateActionId: 'create_agent',
      title: 'Create a new agent workspace',
      description: CREATE_AGENT_DESCRIPTION,
      tier: 'act',
      area: 'agents',
      approvalDisplayFields: ['name', 'directory'],
      auditAction: 'mcp.create_agent',
      input: z.object(CREATE_AGENT_INPUT),
      output: z.unknown(),
      surfaces: { mcp: surfaceOf('create_agent', { idempotentHint: false }) },
      invoke: (deps, input, context) => runTool(deps, 'create_agent', input, context),
    }),
  ],
};
