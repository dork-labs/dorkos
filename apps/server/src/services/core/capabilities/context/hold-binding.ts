/**
 * A "Confirm it's you" hold bound to what the ask worked out: the stored request, grant or
 * settings the server read as it built the sheet.
 *
 * A step-up statement (`CapabilityStepUpHold.statement`) may say `boundTo`. When the person
 * confirms, the server reads the same thing again, and a hold whose answer changed while the sheet
 * was up runs nothing: the person is told the request changed (`routes/step-up.ts`), as the hand
 * routes that held through `binding` did. The registry's own confirmation still covers the
 * capability and its input; this adds the state they act on.
 *
 * Only a hash of what was worked out is kept. Nothing of it reaches the sheet, the `428` or a
 * log, but do keep secrets out of it: `current` stays in memory until the hold ends.
 *
 * @module services/core/capabilities/context/hold-binding
 */
import type { StepUpActionInput } from '../../auth/step-up/step-up-holds.js';
import { hashApprovalInput } from '../../approvals/approval-input-hash.js';

/** What one hold is bound to. */
export interface HoldBinding {
  /** What the ask worked out, as plain JSON. */
  readonly worked: unknown;
  /** Work it out again from the server's own state, on the confirm. Never from a request. */
  readonly current: () => unknown;
  /**
   * The SHA-256 the sheet's request code shows, when the hand route showed another than the hash
   * of `worked`.
   */
  readonly shownHash?: string;
}

declare module '../declarations/step-up-hold.js' {
  interface StepUpStatement {
    /** What the ask worked out, which must read the same on the confirm. See {@link HoldBinding}. */
    readonly boundTo?: HoldBinding;
  }
}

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
