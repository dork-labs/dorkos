/**
 * The loopback DorkOS tool server as tests build it: over a registry, through
 * the real tools port and shapes, with the turn's binding linked to a live run
 * of the principal's agent and chat unless a test hands its own run reads.
 * Tests that are not about the run rule get exactly the server a running turn
 * gets.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AgentIdentity } from '../../../core/agent-identity/index.js';
import type { CapabilityRegistry } from '../../../core/capabilities/index.js';
import type { ServerPrincipalProof } from '../../../core/connections-lease/index.js';
import type { TurnRun } from '../../../runs/run-types.js';
import { createToolsPort } from '../../../tools-port/index.js';
import type { RunReads } from '../../../tools-port/types.js';
import {
  registryToolShapes,
  registryToolSource,
} from '../../../../startup/agent-tool-reach/registry-tool-source.js';
import type { LoopbackHoldOf } from '../../../../startup/agent-tool-reach/loopback-hold.js';
import { createAgentRuntimeMcpServer } from '../agent-runtime-server.js';

/** Run reads where the principal's binding is linked to its chat's live run. */
export function liveRunReads(principal: ServerPrincipalProof): RunReads {
  const claims = principal.claims;
  if (claims.kind !== 'runtime') throw new Error('A runtime principal is required.');
  const run = {
    id: '01HZY8X3K7Q4M2N6P9R5T1V0WR',
    sessionId: claims.canonicalSessionId,
    agentId: claims.agentId,
    status: 'running',
    endingDetail: {},
    seat: null,
  } as unknown as TurnRun;
  return {
    runOfBinding: (bindingId) => (bindingId === claims.bindingId ? run : undefined),
    liveRunOf: (chatId) => (chatId === claims.canonicalSessionId ? run : undefined),
    agentPaused: () => false,
  };
}

/**
 * Build the loopback tool server for a test.
 *
 * @param registry - The registry behind the port.
 * @param principal - The turn-bound principal.
 * @param identity - The agent identity.
 * @param hidden - Tools the caller is not shown.
 * @param runs - The run reads; a live linked run by default.
 * @param runtimeHidden - The part of `hidden` the runtime is not shown yet; all of it by default.
 * @param holdOf - The loopback hold, for rows that hold; none polls, as before C10-5b.
 */
export function agentToolsTestServer(
  registry: CapabilityRegistry,
  principal: ServerPrincipalProof,
  identity: AgentIdentity,
  hidden: ReadonlySet<string> = new Set(),
  runs: RunReads = liveRunReads(principal),
  runtimeHidden: ReadonlySet<string> = hidden,
  holdOf?: LoopbackHoldOf
): Promise<McpServer> {
  const port = createToolsPort({
    source: registryToolSource(registry, holdOf),
    runs,
    tellLeftOut: () => {},
  });
  return createAgentRuntimeMcpServer(port, registryToolShapes(registry), principal, identity, {
    hidden,
    runtimeHidden,
  });
}
