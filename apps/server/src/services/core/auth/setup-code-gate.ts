/**
 * The setup-code step of an owner-less sign-up from another device (F5,
 * DOR-2968). `registration-policy.ts` decides the mode; for `setup-code` the
 * sign-up hook in `./index.ts` calls {@link refuseWithoutSetupCode}.
 *
 * @module services/core/auth/setup-code-gate
 */
import { APIError } from 'better-auth/api';
import { checkSetupCode, currentSetupCodeAttempt, type SetupCodeRefusal } from './setup-code.js';

/** Refusal code when an owner-less sign-up from another device needs the setup code. */
export const SETUP_CODE_REQUIRED = 'SETUP_CODE_REQUIRED';

/** Refusal code when the setup code was wrong or has expired. */
export const SETUP_CODE_INVALID = 'SETUP_CODE_INVALID';

/** Refusal code when this address has tried too many wrong setup codes. */
export const SETUP_CODE_TOO_MANY_ATTEMPTS = 'SETUP_CODE_TOO_MANY_ATTEMPTS';

const REFUSALS: Record<SetupCodeRefusal, { code: string; message: string }> = {
  required: {
    code: SETUP_CODE_REQUIRED,
    message:
      'Enter the setup code. It is printed where DorkOS runs, and in the setup-code file in its data folder.',
  },
  invalid: {
    code: SETUP_CODE_INVALID,
    message: 'That setup code is wrong or has expired. Check the latest one where DorkOS runs.',
  },
  'too-many-attempts': {
    code: SETUP_CODE_TOO_MANY_ATTEMPTS,
    message:
      'Too many wrong setup codes. Wait ten minutes, or create the owner on the computer DorkOS runs on.',
  },
};

/**
 * Throw unless this owner-less sign-up from another device carries the current
 * setup code. A browser at a container's published port is another device too
 * (ADR 261015-125850 rule 11): the container prints its code at boot.
 *
 * @throws APIError FORBIDDEN with one of the `SETUP_CODE_*` codes.
 */
export function refuseWithoutSetupCode(): void {
  const refusal = checkSetupCode(currentSetupCodeAttempt());
  if (refusal === null) return;
  throw new APIError('FORBIDDEN', REFUSALS[refusal]);
}
