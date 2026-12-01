/** Neutral cutover ordering; no active action IDs are registered here. */
import type { ApprovalService } from '../approval-service.js';

/** Retirement failure prevents admission; the caller supplies exact IDs only at atomic cutover. */
export function retireRenamedApprovalsBeforeAdmission<T>(
  approvals: Pick<ApprovalService, 'retireRenamedActions'>,
  exactOldActionIds: readonly string[],
  admit: () => T
): T {
  approvals.retireRenamedActions(exactOldActionIds);
  return admit();
}
