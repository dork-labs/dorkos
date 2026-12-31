/**
 * What a card says about its answers: the nudge towards Always allow, what else a yes covers, and
 * the receipt after one. And its summary, without what the card already says in a line of its own.
 *
 * @module features/approvals/lib/answer-words
 */
import {
  OUTSIDE_WORDS_SUMMARY_NOTE,
  WHOLE_TURN_YES_NOTE,
  type PendingApproval,
} from '@dorkos/shared/approval-schemas';
import type { useRecordedApprovalDecision } from '../model/settling-approvals';

/**
 * The line a card suggesting Always allow shows: the true count, from the
 * server.
 *
 * @param count - One-time Allows for this agent and action in the last week.
 */
export function suggestionLine(count: number): string {
  return `You’ve allowed this ${count} ${count === 1 ? 'time' : 'times'} this week.`;
}

/**
 * The line under the answers when Allow covers the rest of the agent's turn.
 *
 * @param agentLabel - Who asked, as the card names them.
 */
export function wholeTurnLine(agentLabel: string): string {
  return `Allow covers all ${agentLabel}’s issue and comment changes until it finishes or gets a message.`;
}

/**
 * The summary a card shows. A card that says why it asks, or that a yes covers the turn, says it
 * once: the note its summary carries for surfaces with no card goes.
 *
 * @param approval - The approval, as the card draws it.
 */
export function cardSummary(approval: PendingApproval): string {
  let { summary } = approval;
  if (approval.markReason && summary.startsWith(OUTSIDE_WORDS_SUMMARY_NOTE)) {
    summary = summary.slice(OUTSIDE_WORDS_SUMMARY_NOTE.length);
  }
  if (approval.coversTurn && summary.endsWith(WHOLE_TURN_YES_NOTE)) {
    summary = summary.slice(0, -WHOLE_TURN_YES_NOTE.length).trimEnd();
  }
  return summary;
}

/**
 * The receipt line after an answer.
 *
 * @param decision - What the person answered.
 * @param agentLabel - Who asked, as the card names them.
 * @param title - The action, as the card names it.
 * @param coversTurn - Whether a yes covered the rest of the agent's turn.
 */
export function receiptFor(
  decision: NonNullable<ReturnType<typeof useRecordedApprovalDecision>>,
  agentLabel: string,
  title: string,
  coversTurn: boolean
): string {
  if (decision === 'granted-always') return `Always allowed for ${agentLabel}: ${title}`;
  if (decision !== 'granted') return 'Not allowed';
  return coversTurn ? `Allowed until ${agentLabel} finishes` : 'Allowed once';
}
