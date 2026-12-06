import { describe, expect, it } from 'vitest';
import { regionNeedsChoice } from '@dorkos/shared/telemetry-consent';

import { serverRegionSignals } from '../channel-default.js';

const NONE = { LC_ALL: undefined, LC_MESSAGES: undefined, LANG: undefined };

describe('serverRegionSignals', () => {
  it('reads a missing locale as unknown, never as the en-US Node formats with', () => {
    // `env -i dorkos start`, or a Mac app opened from Finder: no locale at all.
    const signals = serverRegionSignals(NONE, 'America/New_York');
    expect(signals.locale).toBeNull();
    expect(regionNeedsChoice(signals)).toBe(true);
  });

  it('reads LC_ALL, then LC_MESSAGES, then LANG, skipping empty ones', () => {
    expect(serverRegionSignals({ ...NONE, LANG: 'en_US.UTF-8' }, 'UTC').locale).toBe('en_US.UTF-8');
    expect(
      serverRegionSignals({ LC_ALL: ' ', LC_MESSAGES: 'C', LANG: 'en_US.UTF-8' }, 'UTC').locale
    ).toBe('C');
    expect(
      serverRegionSignals({ LC_ALL: 'de_DE', LC_MESSAGES: 'C', LANG: 'en_US' }, 'UTC').locale
    ).toBe('de_DE');
  });

  it('needs no choice only when both signals name a country outside the gated regions', () => {
    const signals = serverRegionSignals({ ...NONE, LANG: 'en_US.UTF-8' }, 'America/Chicago');
    expect(regionNeedsChoice(signals)).toBe(false);
  });
});
