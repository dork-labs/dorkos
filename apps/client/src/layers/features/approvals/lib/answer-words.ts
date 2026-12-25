/**
 * What a card says about its answers: the nudge towards Always allow, and the receipt after one.
 *
 * @module features/approvals/lib/answer-words
 */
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
 * The receipt line after an answer.
 *
 * @param decision - What the person answered.
 * @param agentLabel - Who asked, as the card names them.
 * @param title - The action, as the card names it.
 */
export function receiptFor(
  decision: NonNullable<ReturnType<typeof useRecordedApprovalDecision>>,
  agentLabel: string,
  title: string
): string {
  if (decision === 'granted-always') return `Always allowed for ${agentLabel}: ${title}`;
  if (decision === 'spend-refused') return 'Not allowed';
  return decision === 'granted' ? 'Allowed once' : 'Not allowed';
}
