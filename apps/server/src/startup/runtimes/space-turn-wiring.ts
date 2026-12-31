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
import { preGateMessage } from '../../services/core/capabilities/pre-gate-refusals.js';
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
import {
  carryBridgedSender,
  movedChatRecord,
} from '../../services/core/turn-power/continuation-hold.js';
import { renameEverOutside } from '../../services/core/turn-power/mark-record/ever-outside.js';
import {
  noteRoomTurnWords,
  recordMarkRefused,
} from '../../services/core/turn-power/outside-words.js';
import { recordPackageHooks } from '../../services/core/turn-power/package-hook-lines.js';
import { carryAccountMoveMarks } from '../../services/core/turn-power/seat-marks.js';
import { meterTeammateTurns } from '../../services/core/turn-power/teammate-turn-cost.js';
import {
  lastTurnLevelOf,
  markRunningTurnOutsider,
  recordTurnLevels,
} from '../../services/core/turn-power/turn-levels.js';
import { canvasSeat } from '../../services/canvas/seat/session-canvas-seat.js';
import {
  noteWriteDone,
  noteWriteFailed,
  noteWriteStarting,
} from '../../services/extensions/pin/path-trust-writers.js';
import { noteNonBeatMessage } from '../../services/heartbeats/beat-turns.js';
import { readDevLinks } from '../../services/marketplace/dev-links/registry.js';
import { notify, unresolvedStanding } from '../../services/notifications/notification-service.js';
import { auditToolCalls } from '../../services/record/audit/tool-call-row.js';
import {
  clearFailedSeatRefusal,
  recordFailedSeatTurn,
  refuseFailedSeat,
} from '../../services/rooms/reseat/failed-seat-record.js';
import { SESSION_COMPACT_CAPABILITY_ID } from '../../services/session/agent-compaction/compaction-capabilities.js';
import { linkSessionId } from '../../services/session/resolution/session-key-registry.js';
import { onProjectorRekey } from '../../services/session/session-state-projector.js';
import { logger } from '../../lib/logger.js';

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

/** Tell the person, once per list, that no card can show an agent's folder allow list (DOR-4455). */
function tellFolderRulesTooLong(notice: {
  agentId: string;
  agentName: string;
  hash: string;
}): void {
  void notify('agent.folder_rules_too_long', notice).catch((err: unknown) => {
    logger.warn('[FolderAllows] Could not tell the person a folder allow list is too long', {
      agentId: notice.agentId,
      error: err instanceof Error ? err.message : String(err),
    });
  });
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
  movedChatRecord,
  carryAccountMoveMarks,
  compactionBlocked,
  executionDefaults: (agentHome) => readAgentExecutionDefaults(agentHome),
  inheritsLevel: (agentHome) => agentInheritsLevel(agentHome),
  markOutsideText: (sessionId, agentHome, source, options) =>
    markRunningTurnOutsider(sessionId, agentHome, source, options),
  toolCalls: auditToolCalls,
  preGateRefusal: preGateMessage,
  canvas: canvasSeat,
  devLinks: async (dorkHome) => {
    const reading = await readDevLinks(dorkHome);
    // A list DorkOS cannot read names no folder: no slot then counts as dev-linked.
    return 'links' in reading ? reading.links : [];
  },
  extensionWrites: {
    starting: noteWriteStarting,
    done: noteWriteDone,
    failed: noteWriteFailed,
  },
  failedSeats: {
    record: recordFailedSeatTurn,
    refuse: refuseFailedSeat,
    clear: clearFailedSeatRefusal,
  },
  shellCheckDownSince: () => unresolvedStanding('shell.check_down')[0]?.createdAt,
  tellFolderRulesTooLong,
  recordPackageHooks,
};

/**
 * A bridged chat's record of whose words it holds follows its new id as the id
 * is learned (DOR-4593). The link comes first, whichever listener the
 * dispatcher's own runs after, and learning it twice changes nothing.
 */
function carrySenderToNewId(fromId: string, toId: string): void {
  linkSessionId(fromId, toId);
  carryBridgedSender(fromId, toId);
  // So does what the chat ever took from outside, which outlives a restart.
  renameEverOutside(fromId, toId);
}

/** Fill the port, before any runtime registers. Calling it again fills the same one. */
export function wireSpaceTurns(): void {
  setSpaceTurns(onThisServer);
  onProjectorRekey(carrySenderToNewId);
}
