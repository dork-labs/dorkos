/**
 * How an agent is told it may take back an approval card it raised. Kept here because the
 * marketplace tools and the marketplace's HTTP doors both say it, and neither owns the other.
 *
 * @module lib/approvals/withdraw-hint
 */

/**
 * The line every `requires_confirmation` answer ends with, so an agent knows
 * it can take back the card it raised once it no longer needs it (DOR-4965).
 */
export const WITHDRAW_PENDING_HINT =
  'If you no longer need it, take the card down with withdraw_approval_request and this approvalId.';
