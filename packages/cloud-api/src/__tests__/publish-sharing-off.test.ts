/**
 * `sharing_off`: the refusal a share call answers while sharing pages is
 * switched off. The code, status and title are wire facts the service and the
 * app both read, and narrowing (unshare, take down) must never be refused.
 */
import { describe, expect, it } from 'vitest';

import * as api from '../index.js';

describe('sharing_off', () => {
  it('is a 501 titled "Sharing pages is off."', () => {
    expect(api.PUBLISH_SHARING_OFF).toEqual({
      code: 'sharing_off',
      status: 501,
      title: 'Sharing pages is off.',
    });
    expect(api.ProblemCodeSchema.options).toContain('sharing_off');
    expect(api.isProblem({ ...api.PUBLISH_SHARING_OFF })).toBe(true);
  });

  it('is listed on setting a password, a new password and adding to the list', () => {
    const listed = Object.entries(api.PUBLISH_SHARING_OFF_CALLS)
      .filter(([, answers]) => answers)
      .map(([call]) => call);
    expect(listed.sort()).toEqual(['listAdd', 'newPassword', 'setPassword']);
  });

  it('is never listed on unshare or take down', () => {
    expect(api.PUBLISH_SHARING_OFF_CALLS.unshare).toBe(false);
    expect(api.PUBLISH_SHARING_OFF_CALLS.takeDown).toBe(false);
  });
});
