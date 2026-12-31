/**
 * The approvals slice of the {@link Transport} port (spec `agent-trust` §3.3):
 * read what is waiting on a person, read the request text behind a card
 * (DOR-3070), and record their decision. Kept in its own module
 * like the other slices, so `transport.ts` does not grow.
 *
 * @module shared/transport-approvals
 */
import type {
  DeclinedHookApprovalsResponse,
  ApprovalAnswer,
  ApprovalDecisionResponse,
  ApprovalFullDetailResponse,
  PendingApprovalsResponse,
} from './approval-schemas.js';

/** Approvals: what waits on a person, and their answer. */
export interface ApprovalTransport {
  /** Individual declined hook cards; kept separate from the pending request count. */
  listDeclinedHookApprovals(): Promise<DeclinedHookApprovalsResponse>;
  /** Ask for one fresh review. This clears no refusal and grants nothing. */
  askAgainHookApproval(approvalId: string): Promise<{ ok: true; approvalId: string }>;

  /**
   * List approvals an agent has requested and nobody has decided yet, oldest
   * first. Expired requests are excluded and no token material is returned.
   */
  listPendingApprovals(): Promise<PendingApprovalsResponse>;

  /**
   * Read the request text behind a pending card (DOR-3070): a Marketplace
   * card's plain text, or any other card's request in parts, as its `kind`
   * says. Rejects with a 404 once the card can no longer be answered, and for
   * a card whose text this caller may not read.
   *
   * @param approvalId - The approval's id, from {@link listPendingApprovals}.
   */
  getApprovalFullDetail(approvalId: string): Promise<ApprovalFullDetailResponse>;

  /**
   * Allow a pending approval, letting the requester spend its token once on
   * exactly the action it was granted for.
   *
   * With `answer: 'always'` it also sets that action to Allowed for the agent
   * that asked (spec `agent-permissions` D7), written through the permission
   * service before the agent is told, so the resumed call and the new setting
   * agree. Refused outright (409 `always_not_offered`) where the card's
   * `alwaysOffered` is false, rather than quietly downgraded to a one-time yes.
   *
   * @param approvalId - The approval's id, from {@link listPendingApprovals}.
   * @param options - `answer`: `'once'` (default) or `'always'`.
   */
  grantApproval(
    approvalId: string,
    options?: { answer?: ApprovalAnswer }
  ): Promise<ApprovalDecisionResponse>;

  /**
   * Refuse a pending approval.
   *
   * @param approvalId - The approval's id, from {@link listPendingApprovals}.
   * @param reason - Optional note the requester sees instead of a bare refusal.
   */
  denyApproval(approvalId: string, reason?: string): Promise<ApprovalDecisionResponse>;

  /**
   * "Not now" on a card that suggests Always allow: the suggestion never comes
   * back for this agent and action. Only a person can call this.
   *
   * @param approvalId - The approval whose card suggested it.
   */
  dismissAlwaysSuggestion(approvalId: string): Promise<{ ok: true; approvalId: string }>;
}
