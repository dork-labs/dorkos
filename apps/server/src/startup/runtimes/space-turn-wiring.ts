/**
 * How this server fills the space side's half of a turn (spec
 * `computer-side-starts-alone` §5.2, C23b part 4): the turn-power store's own
 * functions, unchanged, behind the port the computer side reads
 * (`core/runtime-seam/space-turn-port.ts`).
 *
 * One function, called before any runtime registers, so the full server, the
 * in-process test server and the server's test setup fill it the same way.
 *
 * @module startup/runtimes/space-turn-wiring
 */
import { resolvePermission } from '@dorkos/shared/permissions';
import {
  agentInheritsLevel,
  readAgentExecutionDefaults,
} from '../../services/core/agent-defaults/agent-execution-defaults.js';
import { permissionGateSources } from '../../services/core/capabilities/permission-enforcement.js';
import {
  setSpaceTurns,
  type SpaceTurns,
} from '../../services/core/runtime-seam/space-turn-port.js';
import { boundToAgentLevel } from '../../services/core/turn-power/agent-level-bound.js';
import {
  ceilingForAutomaticMove,
  ceilingForCarryOn,
} from '../../services/core/turn-power/carry-on-ceiling.js';
import { choseFullAutonomy } from '../../services/core/turn-power/full-autonomy.js';
import {
  forgetOwnersCleanSend,
  noteOwnersCleanSend,
} from '../../services/core/turn-power/held-chat-mark.js';
import { noteRoomTurnWords } from '../../services/core/turn-power/outside-words.js';
import { carryAccountMoveMarks } from '../../services/core/turn-power/seat-marks.js';
import { meterTeammateTurns } from '../../services/core/turn-power/teammate-turn-cost.js';
import {
  lastTurnLevelOf,
  markRunningTurnOutsider,
  recordTurnLevels,
} from '../../services/core/turn-power/turn-levels.js';
import { SESSION_COMPACT_CAPABILITY_ID } from '../../services/session/agent-compaction/compaction-capabilities.js';

/**
 * Whether the agent's owner blocked it from asking for a summary, by the gate's
 * own sources and resolver. A setting that cannot be read is Blocked.
 */
async function compactionBlocked(agentHome: string | undefined): Promise<boolean> {
  const sources = permissionGateSources();
  try {
    const agent = agentHome ? await sources.readAgentPermissions(agentHome) : undefined;
    const resolved = resolvePermission({
      area: 'own_chat',
      actionId: SESSION_COMPACT_CAPABILITY_ID,
      tier: 'act',
      config: sources.readConfig(),
      ...(agent ? { agent } : {}),
    });
    return resolved.state === 'blocked';
  } catch {
    return true;
  }
}

const onThisServer: SpaceTurns = {
  recordLevels: recordTurnLevels,
  boundToAgentLevel,
  meterTeammates: meterTeammateTurns,
  // The three decorators above already bound the turn from the live store.
  withinRules: (_sessionId, opts) => opts,
  lastTurnLevel: lastTurnLevelOf,
  chatRunsAtFull: choseFullAutonomy,
  noteTurnWords: noteRoomTurnWords,
  ownersCleanSend: { note: noteOwnersCleanSend, forget: forgetOwnersCleanSend },
  ceilingForCarryOn,
  ceilingForAutomaticMove,
  carryAccountMoveMarks,
  compactionBlocked,
  executionDefaults: (agentHome) => readAgentExecutionDefaults(agentHome),
  inheritsLevel: (agentHome) => agentInheritsLevel(agentHome),
  markOutsideText: (sessionId, agentHome, source, options) =>
    markRunningTurnOutsider(sessionId, agentHome, source, options),
};

/** Fill the port, before any runtime registers. Calling it again fills the same one. */
export function wireSpaceTurns(): void {
  setSpaceTurns(onThisServer);
}
