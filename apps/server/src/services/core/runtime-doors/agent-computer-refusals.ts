/**
 * Each agent computer refusal as a problem code and sentence (DOR-4979), one table for the
 * hand routes left under `/api/computers` and the capability doors beside them
 * (`agent-computer-capabilities.ts`, DOR-4978).
 *
 * @module services/core/runtime-doors/agent-computer-refusals
 */
import type { ComputerErrorCode } from '@dorkos/shared/computer-schemas';
import type { ProblemCode } from '@dorkos/shared/problem';

/**
 * Each computer refusal as a problem: total by type, so a new refusal can't reach a response
 * without a row here.
 */
export const COMPUTER_PROBLEMS: Readonly<
  Record<ComputerErrorCode, { readonly code: ProblemCode; readonly detail: string }>
> = {
  unsupported: {
    code: 'computer_unsupported',
    detail: 'This computer can’t run an agent computer.',
  },
  disabled: { code: 'computer_disabled', detail: 'Agent computers are turned off.' },
  'setup-failed': {
    code: 'computer_setup_failed',
    detail: 'The agent computer couldn’t be set up. Restart DorkOS.',
  },
  'not-ready': {
    code: 'temporarily_unavailable',
    detail: 'The agent computer isn’t ready yet. Try again soon.',
  },
  'sign-in-required': {
    code: 'computer_sign_in_required',
    detail: 'Sign in inside the agent computer first.',
  },
  'control-lost': {
    code: 'computer_control_lost',
    detail: 'Another window took control. Take control again.',
  },
  'cleanup-uncertain': {
    code: 'computer_cleanup_uncertain',
    detail: 'DorkOS can’t confirm the agent computer stopped.',
  },
  unavailable: {
    code: 'temporarily_unavailable',
    detail: 'The agent computer isn’t available. Try again.',
  },
};

/** The capability tool code a computer refusal is thrown with: `COMPUTER_NOT_READY`. */
export function computerToolCode(code: ComputerErrorCode): string {
  return `COMPUTER_${code.toUpperCase().replace(/-/g, '_')}`;
}

/** The HTTP status each refusal's problem code answers with (`problem-codes/spaces-and-computers.ts`). */
const STATUS_OF: Readonly<Record<ComputerErrorCode, 400 | 409 | 503>> = {
  unsupported: 400,
  disabled: 400,
  'sign-in-required': 400,
  'control-lost': 409,
  'cleanup-uncertain': 409,
  'setup-failed': 503,
  'not-ready': 503,
  unavailable: 503,
};

/**
 * The declared sentences (`httpErrors[status].says`) for the refusals answered with one status,
 * keyed by tool code, so the doors answer each with the hand routes' own code and sentence.
 *
 * @param status - The status.
 */
export function computerSays(
  status: 400 | 409 | 503
): Record<string, { code: ProblemCode; detail: string }> {
  return Object.fromEntries(
    (Object.keys(COMPUTER_PROBLEMS) as ComputerErrorCode[])
      .filter((code) => STATUS_OF[code] === status)
      .map((code) => [computerToolCode(code), { ...COMPUTER_PROBLEMS[code] }])
  );
}
