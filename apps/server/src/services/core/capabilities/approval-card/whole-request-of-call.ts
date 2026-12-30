/**
 * The whole request behind a gated call's card, for the one decision about
 * where its text is kept (`approvals/request-text/whole-request.ts`).
 *
 * The arguments are the call's own. Anything the card shows that is in no
 * argument and got shortened on the way there (a detail, a view's value, a
 * subject's or an account's name) is handed over whole beside them.
 *
 * @module services/core/capabilities/approval-card/whole-request-of-call
 */
import { requestFields, type RequestField } from '@dorkos/shared/approval-request';
import type { ApprovalServiceAction, ApprovalSubject } from '@dorkos/shared/approval-schemas';
import { stableStringify } from '@dorkos/shared/capabilities';
import {
  argumentsOf,
  readApprovalInputPath,
  subjectDisplayFields,
  writtenWhole,
  type WholeRequest,
} from '../../approvals/index.js';
// Type-only: the gate imports this module, never the reverse at runtime.
import type { GatedAction } from '../tier-enforcement.js';
import { detailFor } from './gated-attempt-sentence.js';

/** What the gate knows about a call when it raises its card. */
interface CallOnCard {
  /** The named target, when the caller could resolve one. */
  subject?: ApprovalSubject & NamesOnCard;
  /** The connected-app action in words, when this is one. */
  serviceAction?: ApprovalServiceAction & NamesOnCard;
  /** What the call would change, when the surface described it. */
  change?: string;
  /** The calling chat. */
  sessionId?: string;
}

/** Names a card's builder shortened, whole. Server-side only; never stored with the card. */
interface NamesOnCard {
  wholeNames?: readonly RequestField[];
}

/** The parts of an action's own view that the sentence can't write whole and no argument holds. */
function viewValues(action: GatedAction, input: unknown, sessionId?: string): RequestField[] {
  if (!action.approvalView) return [];
  const view = action.approvalView(input, sessionId);
  const fields = action.approvalDisplayFields ?? Object.keys(view);
  return fields.flatMap((field) => {
    const shown = readApprovalInputPath(view, field);
    if (shown === undefined || writtenWhole(shown)) return [];
    if (stableStringify(shown) === stableStringify(readApprovalInputPath(input, field))) return [];
    return requestFields({ [`${field} (on the card)`]: shown });
  });
}

/**
 * The detail a call's card shows, and the whole request behind the card.
 *
 * @param action - The action the call is decided and carded as.
 * @param input - The parsed input the approval is bound to.
 * @param call - What else the gate knows about the call.
 */
export function cardTextsOfCall(
  action: GatedAction,
  input: unknown,
  { subject, serviceAction, change, sessionId }: CallOnCard
): { detail: string | undefined; wholeRequest: WholeRequest } {
  const own = change ?? detailFor(action, input);
  const shortened = typeof own === 'object' ? own : undefined;
  const besides = [
    ...(shortened ? [{ name: 'Full details', value: shortened.whole }] : []),
    ...(action.approvalBesides ?? []),
    ...viewValues(action, input, sessionId),
    ...(subject?.wholeNames ?? []),
    ...(serviceAction?.wholeNames ?? []),
  ];
  // Only the standard sentence is known to list arguments by name. An action's own sentence, its
  // own view, or a connected app's lines claim nothing.
  const standard = !serviceAction && !action.approvalView && !action.approvalSentence;
  const { fields, subjectField } = subjectDisplayFields(action, input, subject !== undefined);
  return {
    detail: shortened ? shortened.text : (own as string | undefined),
    wholeRequest: {
      arguments: argumentsOf(input),
      ...(serviceAction ? { rules: 'connected-app' as const } : {}),
      ...(besides.length > 0 ? { besides } : {}),
      ...(standard
        ? {
            sentence: {
              ...(fields ? { fields } : {}),
              ...(subject && subjectField ? { subjectField } : {}),
            },
          }
        : {}),
    },
  };
}
