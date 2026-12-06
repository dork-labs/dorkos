import { describe, expect, it } from 'vitest';
import { regionNeedsChoice } from '@dorkos/shared/telemetry-consent';

import { effectiveTelemetryHere, serverRegionSignals } from '../channel-default.js';

const NONE = {
  LC_ALL: undefined,
  LC_MESSAGES: undefined,
  LANG: undefined,
  DORKOS_SYSTEM_LOCALE: undefined,
};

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

  it('falls back to the system locale the desktop shell hands down, after LANG', () => {
    const finder = { ...NONE, DORKOS_SYSTEM_LOCALE: 'en-US' };
    expect(serverRegionSignals(finder, 'America/Chicago').locale).toBe('en-US');
    expect(regionNeedsChoice(serverRegionSignals(finder, 'America/Chicago'))).toBe(false);
    expect(serverRegionSignals({ ...finder, LANG: 'de_DE.UTF-8' }, 'UTC').locale).toBe(
      'de_DE.UTF-8'
    );
  });

  it('needs no choice only when both signals name a country outside the gated regions', () => {
    const signals = serverRegionSignals({ ...NONE, LANG: 'en_US.UTF-8' }, 'America/Chicago');
    expect(regionNeedsChoice(signals)).toBe(false);
  });
});

describe('effectiveTelemetryHere', () => {
  const unanswered = { userHasDecided: false, install: false, heartbeat: false, usage: false };

  it('reports the build default when nothing turns telemetry off', () => {
    const shown = effectiveTelemetryHere(unanswered, { channelDefault: 'inform', env: {} });
    expect(shown.channelDefault).toBe('inform');
  });

  it('reports the default as off under a kill switch, so the card never says DorkOS shares', () => {
    for (const env of [{ DO_NOT_TRACK: '1' }, { DORKOS_TELEMETRY_DISABLED: 'true' }]) {
      const shown = effectiveTelemetryHere(unanswered, { channelDefault: 'inform', env });
      expect(shown.channelDefault, JSON.stringify(env)).toBe('off');
    }
  });
});
