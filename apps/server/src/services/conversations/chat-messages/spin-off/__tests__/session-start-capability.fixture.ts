/**
 * `session_start` driven as the capability (C9b), for `session-tools.test.ts`: on the external
 * server for a named identity, and on Claude Code's in-session server over a live session.
 *
 * @module services/conversations/chat-messages/spin-off/__tests__/session-start-capability.fixture
 */
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentToolDeps } from '../../../../core/agent-tool-kit/agent-tool-kit.js';
import type { AgentIdentity } from '../../../../core/agent-identity/index.js';
import { initAgentIdentityService } from '../../../../core/agent-identity/agent-identity-service.js';
import { composeRegistry } from '../../../../core/capabilities/index.js';
import { invokeCapabilityAsMcpResult } from '../../../../core/capabilities/mcp-projection.js';
import { chatStartSpinOffToolsDomain } from '../../../../core/operator/agent-tools/start-spin-off-capability.js';
import { createCoreToolReach } from '../../../../../startup/agent-tool-reach/core-tool-reach.js';
import { composeDorkOsToolServer } from '../../../../../startup/agent-tool-reach/in-session-tools.js';

/** A call's MCP answer, as the tests read it. */
type Answer = Promise<{ isError?: boolean; content: { type: 'text'; text: string }[] }>;

/**
 * The tool deps with the start handed in, as boot wires them.
 *
 * @param deps - The tool deps.
 */
export function startToolDeps(deps: AgentToolDeps): AgentToolDeps {
  return { ...deps, coreReach: createCoreToolReach() };
}

/** The registry over `deps` with the start handed in, as boot wires it. */
function spinOffRegistry(deps: AgentToolDeps) {
  const operatorDeps = startToolDeps(deps);
  return {
    operatorDeps,
    registry: composeRegistry([chatStartSpinOffToolsDomain], { logger: noopLogger, operatorDeps }),
  };
}

/**
 * Call `session_start` as the external server does, for `identity`.
 *
 * @param deps - The tool deps.
 * @param identity - The agent the request's token names, if any.
 */
export function externalStart(deps: AgentToolDeps, identity?: AgentIdentity) {
  const { registry } = spinOffRegistry(deps);
  return (args: object): Answer =>
    invokeCapabilityAsMcpResult(registry, 'chat.start_spin_off', args, {
      ...(identity ? { identity } : {}),
      mcpServer: 'external',
    }) as Answer;
}

/**
 * `session_start` as the live in-session server calls it, over `session`, for the agent at
 * `agentPath`, whose token the launch minted.
 *
 * @param deps - The tool deps.
 * @param agentPath - The session's agent.
 * @param session - The live session.
 */
export async function inSessionStart(
  deps: AgentToolDeps,
  agentPath: string,
  session: Record<string, unknown> & { sdkSessionId?: string }
) {
  await initAgentIdentityService(createTestDb()).mint({ agentPath, displayName: 'Scout' });
  const { operatorDeps, registry } = spinOffRegistry(deps);
  (operatorDeps.meshCore as unknown as { getSubjectByPath: () => undefined }).getSubjectByPath =
    () => undefined;
  const server = composeDorkOsToolServer(
    operatorDeps,
    session as never,
    session.sdkSessionId,
    undefined,
    registry
  );
  return (
    server.instance as unknown as {
      _registeredTools: Record<string, { handler: (a: unknown, e: unknown) => Answer }>;
    }
  )._registeredTools.session_start!.handler;
}

/**
 * The permission mode the approval card of a start from `sessionId` shows, as the registry asks for
 * it: what is settled before the gate, then the card's view of the same parsed input.
 *
 * @param deps - The tool deps.
 * @param agentPath - The calling agent.
 * @param sessionId - The calling chat.
 * @param args - The call's arguments.
 */
export async function startCardMode(
  deps: AgentToolDeps,
  agentPath: string,
  sessionId: string,
  args: object
): Promise<unknown> {
  const { operatorDeps, registry } = spinOffRegistry(deps);
  const start = registry.get('chat.start_spin_off')!;
  const input = start.input.parse(args);
  const context = {
    identity: { agentPath, displayName: 'Scout' },
    mcpServer: 'in-session',
    sessionId,
    sessionTurnFacts: { runtime: 'claude-code', runningMode: 'bypassPermissions' },
  };
  await start.refuseEarly!({ operatorDeps } as never, input as never, context as never);
  return start.approvalView!(input).permissionMode;
}
