/**
 * `accounts_usage_breakdown` as a capability (DOR-3590): who used a Claude
 * account's window, by agent and by chat. A read at the observe tier, on the
 * in-session and external MCP servers, beside `accounts_usage` and gated like
 * it: no permission area switches it off, it needs the local token on the
 * login-off `/mcp` server (`GUARDED_READ_ONLY_TOOL_NAMES`), and the loopback
 * listener hides it from Codex, OpenCode and Doe with the other account tools
 * until C12b. Its own domain, because `./account-agent-capabilities.ts` holds
 * only the tools that moved off the hand gate.
 *
 * @module services/core/operator/agent-tools/usage-breakdown-capability
 */
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import { provenanceOf } from './account-agent-capabilities.js';
import {
  runAccountsUsageBreakdown,
  USAGE_BREAKDOWN_DESCRIPTION,
  USAGE_BREAKDOWN_INPUT,
  USAGE_BREAKDOWN_OUTPUT,
} from './usage-breakdown-tool.js';

/** The tool's MCP name, which the loopback listener hides until C12b. */
export const USAGE_BREAKDOWN_TOOL_NAMES = ['accounts_usage_breakdown'] as const;

/** Who used a Claude account's window, on the in-session and external MCP servers. */
export const runtimesUsageBreakdownDomain: CapabilityDomain = {
  name: 'runtimes',
  capabilities: [
    defineCapability({
      id: 'runtimes.read_account_usage_breakdown',
      title: "Read who used a Claude account's window",
      description: USAGE_BREAKDOWN_DESCRIPTION,
      // Reads the account's transcripts and the chats' records; writes nothing.
      tier: 'observe',
      area: null,
      areaNote: 'always on',
      auditAction: 'mcp.accounts_usage_breakdown',
      input: USAGE_BREAKDOWN_INPUT,
      output: USAGE_BREAKDOWN_OUTPUT,
      surfaces: {
        mcp: {
          toolName: USAGE_BREAKDOWN_TOOL_NAMES[0],
          servers: ['in-session', 'external'],
          searchHintFrom: 'description',
          annotations: { idempotentHint: true },
          structuredOutput: true,
        },
      },
      invoke: (deps, input, context) => {
        if (!deps.operatorDeps) {
          throw new CapabilityToolError({
            error: 'The DorkOS tools are still starting on this server.',
          });
        }
        return runAccountsUsageBreakdown(deps.operatorDeps, input, context, provenanceOf(context));
      },
    }),
  ],
};
