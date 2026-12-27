/**
 * The live helpers the core tools reach in other domains, built where the tool
 * deps are built (`AgentToolDeps.coreReach`, C9b). Boot code may import every
 * domain; `services/core/operator/agent-tools/` does not, so it is handed these.
 *
 * Each helper is read from its module at call time, as the tools' own imports
 * were, so a test that spies on one still sees the tools call it.
 *
 * @module startup/agent-tool-reach/core-tool-reach
 */
import * as agentHome from '../../services/core/agent-identity/agent-home.js';
import * as agentCurrent from '../../services/mesh/doors/agent-current-capability.js';
import * as meshReads from '../../services/mesh/doors/mesh-read-capabilities.js';
import * as accountProbe from '../../services/runtimes/claude-code/accounts/account-probe.js';
import * as usageStore from '../../services/core/usage/current-usage-store.js';
import * as outsiderTurn from '../../services/core/turn-power/outsider-turn.js';
import * as fullAutonomy from '../../services/core/turn-power/full-autonomy.js';
import * as agentCreator from '../../services/core/agent-creator.js';
import { registerSessionStartPreGate } from '../../services/session/launch/session-start-pre-gate.js';
import { createUsageBreakdownReach } from './usage-breakdown-reach.js';
import type { CoreToolReach } from '../../services/core/operator/agent-tools/core-tool-reach.js';
import { keptGateHolds } from '../../services/core/turn-power/outsider-turn.js';

/** The core tools' reach, over this process's live services. */
export function createCoreToolReach(): CoreToolReach {
  // `session_start`'s early check on a protected folder, registered at boot (C9b): before the
  // gate, so no level, card or saved "Always allow" starts a chat there.
  registerSessionStartPreGate();
  return {
    resolveAgentHome: (...args) => agentHome.resolveAgentHome(...args),
    // `get_agent` reads another agent's file as `agent.current` does: one list, one rule.
    anotherAgentAsks: (...args) => agentCurrent.anotherAgentAsks(...args),
    withoutPrivateToTheAgent: (manifest) => agentCurrent.withoutPrivateToTheAgent(manifest),
    // The `mesh_*` tools read the registry by the same rule as its HTTP reads.
    forReader: (...args) => meshReads.forReader(...args),
    // Loaded on first call, as the tool did: the running read reaches the runtime
    // registry, which must not become a load-time import of the tool deps.
    countBackgroundWorkIn: async (folder) =>
      (
        await import('../../services/session/running-chats/background-work.js')
      ).countBackgroundWorkIn(folder),
    // The account tools: Claude's probe, handed in from its runtime, and the usage store.
    probeAccount: (...args) => accountProbe.probeAccount(...args),
    accountProbeRefusal: (err) =>
      err instanceof accountProbe.UnknownAccountError ||
      err instanceof accountProbe.AccountUsageUnavailableError
        ? err.message
        : undefined,
    accountUsageStore: () => usageStore.getAccountUsageStore(),
    // `accounts_usage_breakdown`: the account's transcripts and the chats' records (DOR-3590).
    usageBreakdown: createUsageBreakdownReach(),
    // Only account changes ask it: config, a gate the Outside text switch never lifts (D9).
    turnReadOutsideWords: (...args) => keptGateHolds(...args),
    recordMarkRefused: (...args) => outsiderTurn.recordMarkRefused(...args),
    markedTurnRunsAtFull: (action) => fullAutonomy.markedTurnRunsAtFull(action),
    // `create_agent`.
    createAgentWorkspace: (...args) => agentCreator.createAgentWorkspace(...args),
    agentCreationRefusal: (err) =>
      err instanceof agentCreator.AgentCreationError
        ? { message: err.message, code: err.code }
        : undefined,
    // `session_start`: loaded on first call, as the running read is, so the tool deps never
    // load the launch path at boot.
    startSpinOff: async (deps, args, resolveCaller) =>
      (await import('./session-start.js')).createSessionStartHandler(deps, resolveCaller)(args),
    chatlessStartRefusal: async (...args) =>
      (await import('./session-start.js')).chatlessStartRefusal(...args),
  };
}
