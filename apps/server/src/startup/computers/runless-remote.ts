/**
 * What the home's record writers ask of its own chats when another computer
 * reports a refused call in a chat with no run (step W20 S4a; the Mac's own is
 * `startup/records/runless-marks.ts`): whose chat it is, by the binding this
 * home wrote, and the audit row.
 *
 * @module startup/computers/runless-remote
 */
import type { Db } from '@dorkos/db';
import { auditTrail, recordAudit } from '../../services/record/audit/audit-trail.js';
import type { RecordPorts } from '../../services/runs/records/ports.js';
import { ChatComputerBindings } from '../../services/runs/remote-runs/chat-bindings.js';

/**
 * The ports, over the machine store.
 *
 * @param db - The machine store.
 */
export function remoteRunlessPorts(
  db: Db
): Required<Pick<RecordPorts, 'chatOn' | 'computerMarkRow'>> {
  const bindings = new ChatComputerBindings(db);
  return {
    chatOn: (chatId, hostId) => bindings.get(chatId)?.hostId === hostId,
    computerMarkRow: (row, hostId, { agentPath, sessionId }) => {
      const accounts = auditTrail()?.accounts;
      if (!accounts) return false;
      return (
        recordAudit({
          ...row,
          actor: agentPath !== undefined ? accounts.agentAtHome(agentPath) : accounts.system(),
          source: {
            surface: 'system',
            ...(sessionId !== undefined ? { sessionId } : {}),
            via: 'computer',
            hostId,
          },
        }) !== undefined
      );
    },
  };
}
