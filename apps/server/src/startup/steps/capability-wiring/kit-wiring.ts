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
import {
  createInProcessKitRunner,
  type KitRunner,
} from '../../../services/core/capability-kit/capability-kit.js';
import type { CapabilityDeps } from '../../../services/core/capabilities/capability-definition.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { AgentCompactionService } from '../../../services/session/agent-compaction/agent-compaction-service.js';
import { compactionKitTool } from '../../../services/session/agent-compaction/compaction-capabilities.js';
import { agentInstructionsKitTool } from '../../../services/runtimes/context-preview/instructions-capability.js';
import { accountProbeKitTool } from '../../../services/runtimes/claude-code/accounts/account-probe-kit-tool.js';
import { chatCountKitTool } from '../../../services/session/running-chats/chat-count-kit-tool.js';
import { chatInventoryOf } from './chat-inventory.js';

/**
 * The kit tools this process's in-process runner runs. Home-only kit tools
 * (the diff review, the workspace reads, the browser seat) are not here: they
 * never leave the home.
 */
export const COMPUTER_KIT_TOOLS = [
  compactionKitTool,
  agentInstructionsKitTool,
  chatCountKitTool,
  accountProbeKitTool,
] as const;

/**
 * The kit tools an agent computer runs when the home calls them back over the
 * wire as `kit.call` (W13). `get_session_count` and `accounts_probe` are not
 * here: their handlers read through the bag's runner with a folder the home
 * resolved, so they stay home-run, as they were over the wire before the kit,
 * until the computer resolves the folder from its own placement. Sending them
 * would put a home folder on the wire, and let a computer write usage readings
 * (Security S8).
 */
const WIRE_KIT_TOOLS = [compactionKitTool, agentInstructionsKitTool] as const;

/** Each wire kit tool's id, by its MCP name. */
const COMPUTER_KIT_TOOL_IDS: ReadonlyMap<string, string> = new Map(
  WIRE_KIT_TOOLS.flatMap((tool) =>
    tool.surfaces.mcp ? [[tool.surfaces.mcp.toolName, tool.id] as const] : []
  )
);

/**
 * Whether a DorkOS tool, by its MCP name, is a computer-side kit tool: one a
 * computer runs when the home calls it back. The wire's tool filter (W13)
 * reads this; a home-only kit tool, and a home-run kit read
 * (`get_session_count`, `accounts_probe`), answers `false`.
 *
 * @param toolName - The tool's MCP name, e.g. `compact_my_session`.
 */
export function isKitTool(toolName: string): boolean {
  return COMPUTER_KIT_TOOL_IDS.has(toolName);
}

/**
 * The computer-side kit tool a DorkOS tool's MCP name stands for, by its id;
 * `undefined` for any other tool, a home-only or home-run one included. The kit
 * server reads it for a `kit.call` from the home (W13).
 *
 * @param toolName - The tool's MCP name, e.g. `compact_my_session`.
 */
export function kitToolIdOf(toolName: string): string | undefined {
  return COMPUTER_KIT_TOOL_IDS.get(toolName);
}

let computerRunner: KitRunner | undefined;

/**
 * This process's kit runner over its own services, made on first use: the
 * one the home's in-process kit calls and the kit server's `kit.call`s share.
 */
export function computerKitRunner(): KitRunner {
  computerRunner ??= createInProcessKitRunner(COMPUTER_KIT_TOOLS, {
    logger,
    chatCountDeps: chatInventoryOf(() => runtimeRegistry),
    sessionCompactionDeps: {
      compaction: new AgentCompactionService({
        resolveRuntime: (sessionId: string) => runtimeRegistry.resolveForSession(sessionId),
      }),
    },
  });
  return computerRunner;
}

/**
 * The capability bag's kit entry for this process.
 *
 * @param meshCore - The agent registry, read per call.
 */
export function kitDepsFor(meshCore: () => MeshCore | undefined): Pick<CapabilityDeps, 'kit'> {
  const runner = computerKitRunner();
  return { kit: { runner, agentIdForPath: (agentPath) => meshCore()?.getByPath(agentPath)?.id } };
}
