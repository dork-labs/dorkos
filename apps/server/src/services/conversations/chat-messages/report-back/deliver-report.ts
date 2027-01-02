/**
 * One try at delivering a report (spec `spin-off-chats` §5): into a room's
 * seat as a turn of its own when the parent is one, else as a `report` chat
 * message. Kept apart from `chat-report-back.ts`, which stays under the size rule.
 *
 * @module services/conversations/chat-messages/report-back/deliver-report
 */
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { logger, logError } from '../../../../lib/logger.js';
import type { TurnMarks } from '../../../core/turn-power/turn-marks.js';
import type { ChatCaller } from '../chat-message-service.js';
import type { ChatReportBackDeps } from '../chat-report-back.js';
import { SUMMARY, type ReportNotice } from './report-words.js';

/** One report, as it goes out. */
export interface OutgoingReport {
  /** The chat the report speaks for. */
  sessionId: string;
  /** The chat it goes to. */
  parent: string;
  reason: ReportNotice;
  /** The marks of the turn it speaks for. */
  marks: TurnMarks;
  message: string;
  /** Its words count as outside words (a capture that could not be saved). */
  outsideWords: boolean;
  /** The API key's limit on the turn it speaks for, when there is one. */
  keyLimit?: TurnPermissionCeiling;
}

/**
 * Where a report's parent stays for good, or `undefined` when it doesn't, or
 * when that can't be read: such a report keeps its usual tries and its card.
 *
 * @param staysOn - Where a chat stays, when something can say.
 * @param parent - The chat the report goes to.
 */
export function parentStaysOn<T extends object>(
  staysOn: ((sessionId: string) => T | undefined) | undefined,
  parent: string
): T | undefined {
  try {
    return staysOn?.(parent);
  } catch (error) {
    logger.warn('[chat report-back] could not read where a report’s parent stays', {
      parent,
      ...logError(error),
    });
    return undefined;
  }
}

/**
 * Refuse a report to a chat that stays on a computer its agent has left (spec
 * `space-computer-contract` §9): it takes no turn, so the report would wait
 * there unseen.
 *
 * @param deps - Where a chat stays.
 * @param parent - The chat the report goes to.
 * @throws When the chat stays behind, or where it stays can't be read: this try did not land.
 */
export function assertParentTakesTurns(
  deps: Pick<ChatReportBackDeps, 'staysOn'>,
  parent: string
): void {
  if (deps.staysOn?.(parent)) throw new Error('The parent chat stays on another computer.');
}

/**
 * One try at a report. Throws when it did not land.
 *
 * @param deps - Report-back's dependencies: the agent home, the seat route and the sender.
 * @param report - The report.
 */
export async function deliverReport(
  deps: Pick<ChatReportBackDeps, 'agentPathOf' | 'toRoomSeat' | 'service' | 'staysOn'>,
  report: OutgoingReport
): Promise<void> {
  const { sessionId, parent, reason, marks, message, outsideWords, keyLimit } = report;
  assertParentTakesTurns(deps, parent);
  const agentPath = await deps.agentPathOf(sessionId).catch(() => null);
  if (!agentPath) throw new Error('The chat has no agent home to report as.');
  // A room's seat gets the report as a turn of its own, never through chat_send's seat path,
  // which leaves a note in the room and is refused in a bridged room (DOR-4472).
  const toSeat = deps.toRoomSeat;
  if (
    toSeat &&
    (await toSeat(parent, {
      fromSessionId: sessionId,
      fromAgentPath: agentPath,
      text: message,
      marks,
      ...(outsideWords ? { outsideWords: true } : {}),
      ...(keyLimit ? { keyLimit } : {}),
    }))
  ) {
    return;
  }
  const caller: ChatCaller = {
    sessionId,
    agentPath,
    marksAtTurnEnd: marks,
    ...(outsideWords ? { outsideWordsAtTurnEnd: true } : {}),
    ...(keyLimit ? { keyLimitAtTurnEnd: keyLimit } : {}),
  };
  await deps.service.send(caller, { to: parent, message, summary: SUMMARY[reason] }, 'report');
}
