/** What a wipe carries of the anonymous channels a settings file turned off. */
import { describe, expect, it } from 'vitest';
import { USER_CONFIG_DEFAULTS } from '@dorkos/shared/config-schema';
import { salvageProtectedState } from '../protected-state.js';

const fresh = USER_CONFIG_DEFAULTS;

describe('salvageProtectedState: anonymous channels turned off', () => {
  // The notice stores `true` where there is no value, so a wipe that dropped a
  // person's `false` would let that channel come on.
  const NOTICE = { version: '0.169.0', informed: true, cardShown: true, valuesStored: true };
  it.each([
    ['a false nobody answered beside', { usage: false }, ['usage']],
    [
      'a value removed after the notice',
      { install: true, usage: true, channelNotice: NOTICE },
      ['heartbeat'],
    ],
    [
      'a mixed answer that had to be dropped',
      { userHasDecided: true, heartbeat: true, usage: false },
      ['install', 'usage'],
    ],
    ['a false typed as a word', { usage: 'false' }, ['usage']],
    ['an old version’s defaults', { usage: false, lastPromptedVersion: '0.167.0' }, []],
  ])('carries what the file turns off: %s', (_label, telemetry, off) => {
    const salvaged = salvageProtectedState({ telemetry }, fresh);
    expect(salvaged.telemetry).toBeUndefined();
    const carried = Object.keys(salvaged.leaves).filter(
      (path) => !/linkAnalytics|lastPrompted/.test(path)
    );
    expect(carried.sort()).toEqual(off.map((channel) => `telemetry.${channel}`));
    for (const path of carried) expect(salvaged.leaves[path]).toBe(false);
  });
});
