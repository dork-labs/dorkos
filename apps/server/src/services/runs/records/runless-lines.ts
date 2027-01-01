/**
 * A call another computer refused because of a mark, in a chat with no run it
 * knows (step W20 S4a): `mark_refused` with nothing to check it against. The
 * computer's id for the chat is only a claim, so this home's own binding
 * decides what the row may name: the chat, and its one agent, only when the
 * chat is bound to that computer. Otherwise it is DorkOS's row, naming the
 * computer.
 *
 * @module services/runs/records/runless-lines
 */
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { computerWord } from './clean.js';
import { andMore, lineAllowed, NOTABLE_LINES_PER_HOUR } from './hourly-cap.js';
import { portOf, type RecordPorts } from './ports.js';

/**
 * Another computer's refusal in a chat with no run, as an audit row.
 *
 * @param record - The parsed record.
 * @param ports - The registered ports.
 * @param hostId - The computer that reported it.
 * @param chatAgents - The agent of each run of a chat placed on that computer, `null` for none.
 * @returns Whether it was written; past the cap it is counted, which is `true`.
 */
export function writeRunlessRefusal(
  record: ComputerRecordOf<'runless_refusal'>,
  ports: RecordPorts,
  hostId: string,
  chatAgents: (chatId: string) => readonly (string | null)[]
): boolean {
  const { kind, chatId, gate, toolRef, moreTimes } = record;
  const row = portOf(ports, 'computerMarkRow', kind);
  const theirs = portOf(ports, 'chatOn', kind)(chatId, hostId);
  const agents = new Set(theirs ? chatAgents(chatId) : []);
  const [agentId] = agents.size === 1 ? agents : [];
  const agentPath =
    agentId && portOf(ports, 'placedOn', kind)(agentId, hostId)
      ? portOf(ports, 'agentOf', kind)(agentId)?.path
      : undefined;
  const where = computerWord(ports, hostId);
  const what =
    gate === 'unmarked-read'
      ? `A read was refused on ${where}, since its turn could not be marked: ${toolRef}`
      : `A marked turn was refused on ${where}: ${toolRef}`;
  const again =
    moreTimes === undefined
      ? ''
      : `, ${moreTimes} more ${moreTimes === 1 ? 'time' : 'times'} in an hour`;
  // The rest may be other chats' and other agents', so the row that counts them names neither.
  const named = (more?: number) => theirs && more === undefined;
  const write = (more?: number): boolean =>
    row(
      {
        action: 'turn.mark_refused',
        operation: 'execute',
        outcome: 'refused',
        summary: `${what}${again}${more === undefined ? '' : andMore(more)}.`,
        target: { type: 'turn', id: named(more) ? chatId : 'unknown' },
        change: [
          {
            field: 'markRefusal',
            after: {
              action: toolRef,
              gate,
              outcome: 'refused',
              ...(moreTimes !== undefined ? { moreTimes } : {}),
              ...(more !== undefined ? { more } : {}),
            },
          },
        ],
      },
      hostId,
      named(more) ? { sessionId: chatId, ...(agentPath ? { agentPath } : {}) } : {}
    );
  const count = (more?: number) => {
    // Thrown, so the count is kept and said again.
    if (!write(more)) throw new Error('the audit row was not written');
  };
  return lineAllowed({ hostId, kind }, NOTABLE_LINES_PER_HOUR, count, moreTimes) ? write() : true;
}
