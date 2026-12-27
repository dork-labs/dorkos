/**
 * Turns what a hold is bound to (`services/core/capabilities/context/hold-binding.ts`) into the
 * hashes the step-up store keeps.
 *
 * @module routes/capability-hold-binding
 */
import { hashApprovalInput } from '../services/core/approvals/approval-input-hash.js';
import type { StepUpActionInput } from '../services/core/auth/step-up/step-up-holds.js';
import type { HoldBinding } from '../services/core/capabilities/context/hold-binding.js';

/**
 * A statement's binding as the step-up store keeps it, or `undefined` for a statement bound to its
 * input alone.
 *
 * @param boundTo - What the statement named.
 */
export function stepUpBindingOf(
  boundTo: HoldBinding | undefined
): StepUpActionInput['binding'] | undefined {
  if (!boundTo) return undefined;
  const { current, shownHash } = boundTo;
  const worked = hashApprovalInput(boundTo.worked);
  const hash = shownHash ?? worked;
  return {
    hash,
    currentHash: () => (hashApprovalInput(current()) === worked ? hash : undefined),
  };
}
