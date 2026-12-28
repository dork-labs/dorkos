/**
 * How this server fills the space side's half of a turn (spec
 * `computer-side-starts-alone` §5.2, C23b part 4): the turn-power store's own
 * functions, unchanged, behind the port the computer side reads
 * (`@dorkos/shared/space-turn-port`).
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
import { setSpaceTurns, type SpaceTurns } from '@dorkos/shared/space-turn-port';
import { boundToAgentLevel } from '../../services/core/turn-power/agent-level-bound.js';
import {
  ceilingForAutomaticMove,
  ceilingForCarryOn,
} from '../../services/core/turn-power/carry-on-ceiling.js';
import {
  choseFullAutonomy,
  recordFullAction,
} from '../../services/core/turn-power/full-autonomy.js';
import {
  forgetOwnersCleanSend,
  noteOwnersCleanSend,
} from '../../services/core/turn-power/held-chat-mark.js';
import { carryBridgedSender } from '../../services/core/turn-power/continuation-hold.js';
import {
  noteRoomTurnWords,
  recordMarkRefused,
} from '../../services/core/turn-power/outside-words.js';
import {
  carryAccountMoveMarks,
  movedChatStartsHeld,
} from '../../services/core/turn-power/seat-marks.js';
import { meterTeammateTurns } from '../../services/core/turn-power/teammate-turn-cost.js';
import {
  lastTurnLevelOf,
  markRunningTurnOutsider,
  recordTurnLevels,
} from '../../services/core/turn-power/turn-levels.js';
import { noteNonBeatMessage } from '../../services/heartbeats/beat-turns.js';
import { auditToolCalls } from '../../services/record/audit/tool-call-row.js';
import { SESSION_COMPACT_CAPABILITY_ID } from '../../services/session/agent-compaction/compaction-capabilities.js';
import { linkSessionId } from '../../services/session/resolution/session-key-registry.js';
import { onProjectorRekey } from '../../services/session/session-state-projector.js';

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
  recordFullAction,
  recordBrowserMarkRefusal: (sessionId) =>
    recordMarkRefused({ sessionId }, 'local_browser.ask_person', 'local-browser'),
  noteNonBeatMessage,
  noteTurnWords: noteRoomTurnWords,
  ownersCleanSend: { note: noteOwnersCleanSend, forget: forgetOwnersCleanSend },
  ceilingForCarryOn,
  ceilingForAutomaticMove,
  movedChatStartsHeld,
  carryAccountMoveMarks,
  compactionBlocked,
  executionDefaults: (agentHome) => readAgentExecutionDefaults(agentHome),
  inheritsLevel: (agentHome) => agentInheritsLevel(agentHome),
  markOutsideText: (sessionId, agentHome, source, options) =>
    markRunningTurnOutsider(sessionId, agentHome, source, options),
  toolCalls: auditToolCalls,
};

/**
 * A bridged chat's record of whose words it holds follows its new id as the id
 * is learned (DOR-4593). The link comes first, whichever listener the
 * dispatcher's own runs after, and learning it twice changes nothing.
 */
function carrySenderToNewId(fromId: string, toId: string): void {
  linkSessionId(fromId, toId);
  carryBridgedSender(fromId, toId);
}

/** Fill the port, before any runtime registers. Calling it again fills the same one. */
export function wireSpaceTurns(): void {
  setSpaceTurns(onThisServer);
  onProjectorRekey(carrySenderToNewId);
}
