/**
 * Admission's first step for an agent's run (DOR-5190): a run sent to a chat
 * whose work already went on in a new chat, because that chat's account was
 * out, follows the move before anything else is decided. Shared by the
 * worker's hand-over and a hand-over now's. A built run (a room's) never
 * follows: it is handed over before this step, and the room re-points its
 * own seat.
 *
 * The computer face answers where the moves lead (`followChat`: bounded,
 * never in a circle, and only to a chat the run may write into). The run then
 * moves there with its start ({@link StartTurns.followTo}), both chats'
 * watchers hear it, and its account is decided in that chat. So a chat that
 * moved is never forked a second time, and the work goes on in one place.
 *
 * Only a run whose account the rule decides, that has no account yet and whose
 * words are not a chat's queue row: a person's own turn never follows, since
 * the old chat stays theirs to write in. A room's turn never follows either:
 * the room re-points its own seat when the seat's chat moves, and its waiting
 * runs move with it (`RoomLine.moveToChat`).
 *
 * @module services/runs/effects/handlers/follow-moved-chat
 */
import { logger } from '../../../../lib/logger.js';
import type { ComputerTurnPort } from '../../../session/turn-port/index.js';
import { accountRuleDecides } from '../../admission.js';
import type { TurnRun } from '../../run-store.js';
import type { StartTurns } from '../start-turns.js';

/**
 * Follow a run's chat's automatic moves.
 *
 * @param deps.computer - The computer face.
 * @param deps.starts - Moves the run, or ends it.
 * @param run - The run, as read.
 * @returns `moved` with the run as it now stands, `refused` once the run was
 *   cancelled as `chat_moved` (the moves lead in a circle, too far, or to a
 *   chat it may not write into), or `stay` when it runs where it was sent.
 */
export async function followMovedChat(
  deps: {
    computer: () => ComputerTurnPort | undefined;
    starts: Pick<StartTurns, 'followTo' | 'cancel'>;
    runs: { get(runId: string): TurnRun | undefined };
  },
  run: TurnRun
): Promise<{ moved: TurnRun } | 'refused' | 'stay'> {
  if (run.origin === null || run.origin.kind === 'room' || !accountRuleDecides(run.origin)) {
    return 'stay';
  }
  if (run.accountRef !== null || run.queueMessageId !== null) return 'stay';
  const face = deps.computer();
  if (!face?.followChat) return 'stay';
  const answer = await face.followChat({ sessionId: run.sessionId, originKind: run.origin.kind });
  if ('refused' in answer) {
    logger.info('[runs] a run sent to a moved chat cannot follow it', {
      runId: run.id,
      refused: answer.refused,
    });
    return deps.starts.cancel(run.id, 'chat_moved') ? 'refused' : 'stay';
  }
  if (answer.sessionId === run.sessionId || !deps.starts.followTo(run.id, answer.sessionId)) {
    return 'stay';
  }
  const moved = deps.runs.get(run.id);
  return moved ? { moved } : 'stay';
}
