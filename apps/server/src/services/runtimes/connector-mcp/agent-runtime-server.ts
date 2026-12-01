/** Agent-safe DorkOS capabilities projected onto the authenticated runtime listener. */
import { MCP_SERVER_OPTIONS } from '../../core/capabilities/mcp-input/limits.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AgentIdentity } from '../../core/agent-identity/index.js';
import type { CapabilityRegistry } from '../../core/capabilities/index.js';
import { registerCapabilitiesAsMcpTools } from '../../core/external-mcp/capability-mcp-tools.js';
import type { ServerPrincipalProof } from '../../core/connections-lease/index.js';
import { SERVER_VERSION } from '../../../lib/version.js';

/**
 * The caller facts every call on the runtime listener's agent route carries, and
 * the one its tool list is built for (spec `member-checks` §7.4): the verified
 * agent, its token, and its chat. Codex, OpenCode and Doe all call this route, so a
 * list and a call on it cannot be built from two different sets of facts.
 *
 * @param principal - Turn-bound principal resolved by the loopback listener.
 * @param identity - Active agent identity resolved from the principal's path.
 * @throws When the principal is not a runtime's.
 */
export function agentRuntimeCallerFacts(
  principal: ServerPrincipalProof,
  identity: AgentIdentity
): { identity: AgentIdentity; agentIdentityPresented: true; sessionId: string } {
  if (principal.claims.kind !== 'runtime') {
    throw new Error('Agent runtime tools require a runtime principal.');
  }
  return {
    identity,
    agentIdentityPresented: true,
    sessionId: principal.claims.canonicalSessionId,
  };
}

/**
 * Build the DorkOS capability server for one authenticated runtime turn.
 *
 * Only capabilities explicitly marked for the existing `in-session` audience
 * are registered. Hand-written external MCP tools and external-only
 * capabilities never reach this boundary. The verified turn supplies every
 * caller fact; no header or tool argument can select another agent, session, or
 * directory.
 *
 * @param registry - Fully composed server capability registry.
 * @param principal - Turn-bound principal resolved by the loopback listener.
 * @param identity - Active agent identity resolved from the principal's path.
 * @param hiddenToolNames - Tools this agent is not shown because their permission
 *   resolves to Blocked (spec `agent-permissions` D15).
 * @returns MCP server whose handlers retain the authenticated turn context.
 */
export function createAgentRuntimeMcpServer(
  registry: CapabilityRegistry,
  principal: ServerPrincipalProof,
  identity: AgentIdentity,
  hiddenToolNames: ReadonlySet<string> = new Set()
): McpServer {
  if (principal.claims.kind !== 'runtime') {
    throw new Error('Agent runtime tools require a runtime principal.');
  }

  const server = new McpServer({ name: 'dorkos', version: SERVER_VERSION }, MCP_SERVER_OPTIONS);
  registerCapabilitiesAsMcpTools(
    server,
    registry,
    'in-session',
    {
      ...agentRuntimeCallerFacts(principal, identity),
      cwd: principal.claims.agentPath,
      serverPrincipal: principal,
    },
    hiddenToolNames
  );
  return server;
}
