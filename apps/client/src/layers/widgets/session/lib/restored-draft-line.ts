/**
 * The line above a restored draft (spec `turns-survive-restarts` §7.4; for a
 * chat on another computer, `space-computer-contract` §5.2).
 *
 * @module widgets/session/lib/restored-draft-line
 */
import type { QueuedMessage } from '@dorkos/shared/schemas';

/** The line a restored draft carries (spec `turns-survive-restarts` §7.4). */
const RESTORED_DRAFT_LINE = 'DorkOS restarted. This message may not have been seen.';

/** The line once the other computer said, too late, that the agent did answer. */
const ANSWERED_LATE_LINE = 'Your agent did answer this. Send it again only if needed.';

/** The line once a message waited a day and no agent came free. */
const COMPUTER_BUSY_LINE = 'Not sent. Every agent on this computer was busy.';

/**
 * What a draft's line says: why its words came back, naming the other computer
 * as the home does (`space-computer-contract` §5.2), or the restart line.
 *
 * @param row - The draft's row, when known.
 */
export function restoredDraftLine(row?: Pick<QueuedMessage, 'restoredFrom' | 'answeredLate'>) {
  if (row?.answeredLate) return ANSWERED_LATE_LINE;
  const from = row?.restoredFrom;
  if (from?.why === 'lost_contact') {
    return `Lost touch with ${from.computerName ?? 'the other computer'}. Your draft is back.`;
  }
  if (from?.why === 'computer_restarted') {
    return `${from.computerName ?? 'The other computer'} restarted. Your draft is back.`;
  }
  if (from?.why === 'start_failed') {
    return `${from.computerName ?? 'The other computer'} couldn’t start this. Its disk may be full. Your draft is back.`;
  }
  if (from?.why === 'computer_busy') return COMPUTER_BUSY_LINE;
  return RESTORED_DRAFT_LINE;
}
