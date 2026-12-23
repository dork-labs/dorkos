/**
 * The computer tools kit on a Mac (spec `computer-side-starts-alone` §5.9,
 * step C15): this process runs both sides, so the home calls kit tools through
 * an in-process runner over this computer's own services, and names a caller
 * by id from the agent registry.
 *
 * @module startup/steps/capability-wiring/kit-wiring
 */
import type { MeshCore } from '@dorkos/mesh';
import { logger } from '../../../lib/logger.js';
import { createInProcessKitRunner } from '../../../services/core/capability-kit/capability-kit.js';
import type { CapabilityDeps } from '../../../services/core/capabilities/capability-definition.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { AgentCompactionService } from '../../../services/session/agent-compaction/agent-compaction-service.js';
import { compactionKitTool } from '../../../services/session/agent-compaction/compaction-capabilities.js';
import { agentInstructionsKitTool } from '../../../services/runtimes/context-preview/instructions-capability.js';

/**
 * The capability bag's kit entry for this process.
 *
 * @param meshCore - The agent registry, read per call.
 */
export function kitDepsFor(meshCore: () => MeshCore | undefined): Pick<CapabilityDeps, 'kit'> {
  const runner = createInProcessKitRunner([compactionKitTool, agentInstructionsKitTool], {
    logger,
    sessionCompactionDeps: {
      compaction: new AgentCompactionService({
        resolveRuntime: (sessionId: string) => runtimeRegistry.resolveForSession(sessionId),
      }),
    },
  });
  return { kit: { runner, agentIdForPath: (agentPath) => meshCore()?.getByPath(agentPath)?.id } };
}
