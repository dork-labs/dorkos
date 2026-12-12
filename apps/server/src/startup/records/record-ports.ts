/**
 * The space services a computer's notice, mark, seat, beat and config records
 * reach (steps C13-3 and C13-5), registered as the run record's writer ports.
 *
 * Each port is the function the producer called before it reported a record,
 * so a record leaves exactly the rows the direct call did (R1). A carried
 * level from another computer is decided from the space's own data, as a
 * re-key is (`conversations/chat-origin/carried-level.ts`).
 *
 * @module startup/records/record-ports
 */
import type { Db } from '@dorkos/db';
import type { MeshCore } from '@dorkos/mesh';
import { chatAgentStateOf } from '../../services/core/agent-identity/session-agent.js';
import { logConfigWrite } from '../../services/core/operator/config-write.js';
import { noteRoomTurnWords } from '../../services/core/turn-power/outside-words.js';
import {
  carryTurnLevel,
  markRunningTurnOutsider,
} from '../../services/core/turn-power/turn-levels.js';
import { createCarriedLevel } from '../../services/conversations/chat-origin/carried-level.js';
import { noteNonBeatMessage } from '../../services/heartbeats/beat-turns.js';
import { writeComputerNotice } from '../../services/notifications/computer-records/notice-port.js';
import { markChatTurnOutsideText } from '../../services/record/audit/outside-text-stream.js';
import { recordFailedSeatTurn } from '../../services/rooms/reseat/failed-seat-record.js';
import { setRecordPorts } from '../../services/runs/records/index.js';
import { requireRecordSink } from '../../services/session/turn-port/index.js';
import { chatRekeyDeps } from '../space-views.js';

/**
 * Whether a chat's own session record names an agent (Security S-A on C13-3),
 * as `session-agent` resolves it: the recorded agent, or an agent's home its
 * folder resolves to, is an agent; a known folder that is no agent's is none;
 * no known folder, a refused folder or a failed read is unknown.
 *
 * @param db - The DorkOS database.
 * @param chatId - The chat.
 * @internal Exported for testing.
 */
export function chatAgentOf(db: Db, chatId: string): 'agent' | 'none' | 'unknown' {
  try {
    const state = chatAgentStateOf(db, chatId);
    if (state.kind === 'agent') return 'agent';
    return state.kind === 'nobody' ? 'none' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Register the record writers' agent directory, notice, mark, seat, beat and
 * config ports, then check that every record
 * kind a producer reports has a sink (R4). Called once by each boot, after
 * the audit trail and Activity are wired and before any runtime registers, so
 * no producer reports before its writer can write (the shell guard's first
 * notice included).
 *
 * @param db - The DorkOS database, for the space's rows on a carried level's new id.
 * @param meshCore - Mesh, read when a record names an agent; absent until it is built.
 */
export function wireRecordPorts(db: Db, meshCore: () => MeshCore | undefined): void {
  setRecordPorts({
    agentOf: (agentId) => {
      const mesh = meshCore();
      const name = mesh?.get(agentId)?.name;
      const path = mesh?.getProjectPath(agentId);
      return name !== undefined && path !== undefined ? { name, path } : undefined;
    },
    chatAgent: (chatId) => chatAgentOf(db, chatId),
    notice: writeComputerNotice,
    configWrite: logConfigWrite,
    outsider: markRunningTurnOutsider,
    outsideText: markChatTurnOutsideText,
    roomWords: (chatId) => noteRoomTurnWords(chatId, true),
    carryLevel: createCarriedLevel(db, chatRekeyDeps(), carryTurnLevel),
    seatFailed: recordFailedSeatTurn,
    beatNoted: noteNonBeatMessage,
  });
  requireRecordSink();
}
