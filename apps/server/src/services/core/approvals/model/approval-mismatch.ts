import type { ApprovalBinding } from '../approval-service.js';
import type { ApprovalMismatch } from './approval-result-types.js';

/**
 * What a stored approval does not match about the call presenting its token (DOR-5727).
 *
 * @param row - The approval's stored binding.
 * @param binding - The capability, input hash and authority the caller is about to run.
 * @returns What differs, or `undefined` when the call is exactly the one approved.
 */
export function approvalMismatch(
  row: { capabilityId: string; inputHash: string; authorityBindingDigest: string | null },
  binding: ApprovalBinding
): ApprovalMismatch | undefined {
  if (row.capabilityId !== binding.capabilityId) return 'action';
  if (row.inputHash !== binding.inputHash) return 'arguments';
  if ((row.authorityBindingDigest ?? undefined) !== binding.authorityBindingDigest) return 'access';
  return undefined;
}
