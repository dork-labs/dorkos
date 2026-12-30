/**
 * What an approval card says and does, read off the approval it draws.
 *
 * @module features/approvals/lib/card-rules
 */
import type { PendingApproval } from '@dorkos/shared/approval-schemas';
import {
  missingRequestLine,
  redactSecretsInText,
  tooLongRequestLine,
} from '@dorkos/shared/approval-request';
import type { ApprovalDecision } from '../model/settling-approvals';
import type { RequestText } from '../model/use-request-text';

/** Why a card can only be declined, in the words of its own refusing button. */
export function cannotAllowLine(approval: PendingApproval, refuse: "Don't allow" | 'Deny'): string {
  if (approval.requestText === 'too-long') return tooLongRequestLine(refuse);
  if (approval.requestText === 'missing') return missingRequestLine(refuse);
  if (approval.requestText !== undefined) {
    return "This request can't be shown in full, so it can't be allowed yet.";
  }
  // A package card is raised by DorkOS, so there is no agent to ask.
  if (approval.packageLabel !== undefined) {
    return 'This request can’t be shown in full. Decline it. DorkOS asks again in a new request.';
  }
  return refuse === 'Deny'
    ? 'This request can’t be shown in full. Deny it and ask the agent to try again.'
    : 'This request can’t be shown in full. Don’t allow it. Ask the agent to try again.';
}

/** Whether the recipient list already says why this send can't be allowed (DOR-4592). */
export function saysWhyBesideRecipients({ serviceAction, requestText }: PendingApproval): boolean {
  if (requestText === 'too-long' || requestText === 'missing') return false;
  return (
    serviceAction?.recipientsCut !== undefined || serviceAction?.recipientsShortened !== undefined
  );
}

/** Whether everything a detail shows is in one of the request's own values. */
export function repeatsDetail(text: RequestText, detail: string): boolean {
  const shown = detail.replace(/…$/, '');
  // The detail hides a long hex run the box shows.
  return (
    text.state === 'ready' &&
    text.fields.some(({ value }) => redactSecretsInText(value).startsWith(shown))
  );
}

/** The permission-change capability; allowing one lasts, so the desk confirms it too. */
const CHANGE_PERMISSION_CAPABILITY = 'permissions.change';

/**
 * Whether the card must wait for the server before drawing its receipt.
 *
 * `answerNeedsStepUp` describes the card, not each answer: at this computer it
 * is false for an ordinary card, yet once an owner exists the server still holds
 * Always allow, and any allow on a permission change, for a password. A receipt
 * drawn at the click would sit behind that sheet and claim a change that may
 * never happen. Waiting costs the owner-less desk one round trip: its 200 comes
 * straight back and the receipt is drawn then.
 */
export function waitsForServer(approval: PendingApproval, kind: ApprovalDecision): boolean {
  if (kind === 'denied') return false;
  return (
    approval.answerNeedsStepUp !== false ||
    kind === 'granted-always' ||
    approval.capabilityId === CHANGE_PERMISSION_CAPABILITY
  );
}
