/**
 * The level a run on another computer is signed at, read on its home (spec
 * `space-computer-contract` §5.2, §5.6; steps W15 and W18): the level
 * the same turn would run at on this Mac. Nothing a computer reports is read
 * for it (O7).
 *
 * @module startup/computers/remote-level
 */
import type {
  MessageOpts,
  RuntimeCapabilities,
  TurnPermissionLevel,
} from '@dorkos/shared/agent-runtime';
import { READ_ONLY_LEVEL, levelOfMode, stricterLevel } from '@dorkos/shared/permission-semantics';
import { FORWARDING_RUNTIME_PREFIX } from '@dorkos/shared/wire/reads';
import type { RemoteRunInputs } from '../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { rises } from '../../services/core/turn-power/agent-level-bound.js';
import { resolveAgentLaunchLevel } from '../../services/session/resolution/agent-launch-level.js';

/**
 * Where a run's level is read from, beside the runtime's modes.
 *
 * @internal Exported for testing.
 */
export interface HomeLevelSources {
  /** The agent's home on this home, or `undefined` when Mesh does not know it. */
  agentPath(agentId: string): string | undefined;
  /**
   * The agent's own runtime for a run (`claude-code`, never the forwarding
   * runtime the chat is bound to here): the chat binding's runtime type, else
   * the agent's configured runtime, or `null` when neither names one.
   */
  runtimeOf(sessionId: string, agentId: string): string | null;
  /** The mode on the chat's own row here, or `null` for none. */
  chatMode(sessionId: string): string | null;
  /** A runtime's declared capabilities, or `undefined`; the runtime registry's by default. */
  capabilitiesOf?: (type: string) => RuntimeCapabilities | undefined;
  /** The agent's level on a runtime; the server's own reader by default. */
  readLevel?: typeof resolveAgentLaunchLevel;
}

/**
 * A runtime's capabilities from this home's runtime registry.
 *
 * @param type - The runtime.
 */
export function registeredCapabilities(type: string): RuntimeCapabilities | undefined {
  return runtimeRegistry.has(type) ? runtimeRegistry.get(type).getCapabilities() : undefined;
}

/** What {@link homeLevelOf} reads of a run. */
type LevelInputs = Pick<
  RemoteRunInputs,
  'agentId' | 'sessionId' | 'permissionCeiling' | 'sendMode' | 'unattended'
>;

/**
 * The level that holds one remote run beside its start's own bound, by the
 * rule a turn on this Mac runs at (`agent-level-bound.ts`, `powerForTurn`):
 *
 * - the stricter of the mode on the chat's row and the one the start named (a
 *   schedule's, a chat connection's), held to the agent's level;
 * - or the agent's level alone, for a chat that follows its agent up, and
 *   when neither is set, as a new chat is born here: attended or not. With no
 *   agent level either, the runtime's default.
 *
 * The other computer has no row for a chat started here, so its level reaches
 * the run through the signed rules alone.
 *
 * The agent's level is read from the agent's home here, through the modes of
 * the agent's own runtime as this home registers it. A forwarding runtime
 * declares no modes and no config section, so it is never the one read
 * through.
 *
 * It fails closed: a level that cannot be read holds the run to the strictest
 * level, read only and always asking, never the runtime's default. That is no
 * home, no runtime, a runtime that declares no modes (a forwarding one
 * included), a read that throws, a stop set with no mode for it, and an agent
 * mode the runtime does not declare. A chat's or a start's mode the runtime
 * does not declare counts as the runtime's default.
 *
 * @param sources - The agent's home, its runtime, the chat's row and the level reader.
 * @param inputs - The run's inputs.
 * @internal Exported for testing.
 */
export async function homeLevelOf(
  sources: HomeLevelSources,
  inputs: LevelInputs
): Promise<TurnPermissionLevel> {
  const { sessionId } = inputs;
  const agentPath = sources.agentPath(inputs.agentId);
  const type = sources.runtimeOf(sessionId, inputs.agentId);
  if (type === null || type.startsWith(FORWARDING_RUNTIME_PREFIX)) return READ_ONLY_LEVEL;
  const capabilities = (sources.capabilitiesOf ?? registeredCapabilities)(type);
  if (agentPath === undefined || capabilities === undefined) return READ_ONLY_LEVEL;
  const modes = capabilities.permissionModes;
  if (modes.values.length === 0) return READ_ONLY_LEVEL;
  try {
    const read = sources.readLevel ?? resolveAgentLaunchLevel;
    const { stop, mode } = await read({ agentPath, capabilities });
    if (mode === undefined && stop !== null) return READ_ONLY_LEVEL;
    const agent = mode === undefined ? null : (levelOfMode(modes, mode) ?? READ_ONLY_LEVEL);
    const stored = sources.chatMode(sessionId);
    const runtime = { type, getCapabilities: () => capabilities };
    const send = {
      ...(inputs.sendMode !== undefined ? { permissionMode: inputs.sendMode } : {}),
      ...(inputs.permissionCeiling !== undefined
        ? { permissionCeiling: inputs.permissionCeiling }
        : {}),
      ...(inputs.unattended ? { unattended: true } : {}),
    } as MessageOpts;
    if (agent && mode && rises(runtime, sessionId, agentPath, stored, mode, send)) return agent;
    const fallback = levelOfMode(modes, modes.default) ?? READ_ONLY_LEVEL;
    const named = [stored, inputs.sendMode]
      .filter((id) => id !== null && id !== undefined)
      .map((id) => levelOfMode(modes, id) ?? fallback);
    if (named.length === 0) return agent ?? fallback;
    const own = named.reduce(stricterLevel);
    return agent ? stricterLevel(agent, own) : own;
  } catch {
    return READ_ONLY_LEVEL;
  }
}

/**
 * The agent's own runtime for a remote run, whose modes this home declares:
 * the chat binding's runtime type, else the agent's configured runtime, else
 * `null`. Never the chat's forwarding runtime (`session_metadata.runtime`),
 * which declares no modes.
 *
 * @param bindingOf - The chat's binding to another computer, if any.
 * @param configuredOf - The agent's configured runtime, as Mesh knows it.
 * @internal Exported for testing.
 */
export function agentRuntimeOf(
  bindingOf: (sessionId: string) => { readonly runtimeType: string } | undefined,
  configuredOf: (agentId: string) => string | undefined
): HomeLevelSources['runtimeOf'] {
  return (sessionId, agentId) => bindingOf(sessionId)?.runtimeType ?? configuredOf(agentId) ?? null;
}
