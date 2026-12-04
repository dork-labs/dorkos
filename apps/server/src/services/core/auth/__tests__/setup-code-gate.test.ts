/**
 * @vitest-environment node
 *
 * The setup-code step of an owner-less sign-up from another device (F5,
 * DOR-2968). A browser at a container's published port is another device too
 * (ADR 261015-125850 rule 11), so it never decides anything here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const posture = vi.hoisted(() => ({ refusal: 'required' as string | null }));
vi.mock('../setup-code.js', () => ({
  checkSetupCode: () => posture.refusal,
  currentSetupCodeAttempt: () => ({ code: undefined, address: '10.0.0.2' }),
}));

import { refuseWithoutSetupCode } from '../setup-code-gate.js';

describe('refuseWithoutSetupCode', () => {
  beforeEach(() => {
    posture.refusal = 'required';
  });

  it.each([
    ['required', 'SETUP_CODE_REQUIRED'],
    ['invalid', 'SETUP_CODE_INVALID'],
    ['too-many-attempts', 'SETUP_CODE_TOO_MANY_ATTEMPTS'],
  ])('answers a %s code with %s', (refusal, code) => {
    posture.refusal = refusal;
    expect(() => refuseWithoutSetupCode()).toThrow(
      expect.objectContaining({ body: expect.objectContaining({ code }) })
    );
  });

  it('lets the request through when the code is good', () => {
    posture.refusal = null;
    expect(() => refuseWithoutSetupCode()).not.toThrow();
  });
});
