import { randomUUID } from 'node:crypto';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { RuntimeRegistry } from '../../services/core/runtime-registry.js';

interface ComputerSessionOwner {
  ensureAgent(): Promise<string>;
  anchor: string;
  registry: Pick<
    RuntimeRegistry,
    | 'computerRuntimeForAgentPath'
    | 'resolveForAgent'
    | 'persistSessionRuntime'
    | 'getSessionSettings'
    | 'forgetUnstartedSession'
  >;
  runtime: AgentRuntime;
  mintSessionId?: () => string;
}

/** Bind a new chat to this computer's retained placement before handing it to the registered runtime. */
export async function createComputerSession({
  anchor,
  registry,
  runtime,
  ensureAgent,
  mintSessionId,
}: ComputerSessionOwner) {
  const agentId = await ensureAgent();
  const placementIsCurrent = () =>
    runtime.type === 'computer-local' &&
    registry.computerRuntimeForAgentPath(anchor) === 'computer-local' &&
    registry.resolveForAgent(agentId) === runtime;
  if (!placementIsCurrent()) throw new Error('COMPUTER_SESSION_BINDING_REFUSED');

  const id = mintSessionId?.() ?? randomUUID();
  const bound = await registry.persistSessionRuntime(
    id,
    'computer-local',
    { kind: 'interactive' },
    anchor,
    {
      kind: 'computer-mint',
      sessionId: id,
      agentId,
      anchor,
      placementIsCurrent,
      allocationCreatedAt: new Date().toISOString(),
    }
  );
  if (!bound) throw new Error('COMPUTER_SESSION_BINDING_REFUSED');
  const settings = await registry.getSessionSettings(id);
  if (!placementIsCurrent()) {
    // The fresh ID still belongs to this request. The runtime and caller have not received it.
    await registry.forgetUnstartedSession(id);
    throw new Error('COMPUTER_SESSION_BINDING_REFUSED');
  }
  runtime.ensureSession(id, {
    ...settings,
    cwd: anchor,
    permissionMode:
      settings?.permissionMode ?? runtime.getCapabilities().permissionModes.default ?? 'default',
  });
  return { id, cwd: anchor, runtime: 'computer-local' } as const;
}
