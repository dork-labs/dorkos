import { describe, expect, it } from 'vitest';

import {
  accountLinkTurnedOff,
  telemetryCardOwed,
  telemetryCardVariant,
} from '../model/card-variant';

const OUTSIDE = { timeZone: 'America/Chicago', locale: 'en-US' };
const GATED = { timeZone: 'Europe/Paris', locale: 'fr-FR' };
const UNKNOWN = { timeZone: 'UTC', locale: 'en-US' };

describe('telemetryCardVariant', () => {
  it('is today’s card whenever the per-build default is off, wherever it is viewed', () => {
    for (const browser of [OUTSIDE, GATED, UNKNOWN]) {
      expect(telemetryCardVariant(undefined, browser)).toBe('opt-in');
      expect(telemetryCardVariant({ channelDefault: 'off' }, browser)).toBe('opt-in');
    }
  });

  it('informs on an inform build viewed from outside the gated regions', () => {
    expect(telemetryCardVariant({ channelDefault: 'inform' }, OUTSIDE)).toBe('inform');
  });

  it('asks when the browser is in, or may be in, a gated region, or the server is', () => {
    expect(telemetryCardVariant({ channelDefault: 'inform' }, GATED)).toBe('choice');
    expect(telemetryCardVariant({ channelDefault: 'inform' }, UNKNOWN)).toBe('choice');
    expect(telemetryCardVariant({ channelDefault: 'choice' }, OUTSIDE)).toBe('choice');
  });
});

describe('telemetryCardOwed', () => {
  const shown = { version: '0.147.0', informed: true, cardShown: true };

  it('owes today’s card and the choice until an answer', () => {
    expect(telemetryCardOwed({ channelNotice: shown }, 'opt-in')).toBe(true);
    expect(telemetryCardOwed({ channelNotice: shown }, 'choice')).toBe(true);
    expect(telemetryCardOwed({ userHasDecided: true }, 'choice')).toBe(false);
  });

  it('owes the informing card only until its render is recorded', () => {
    expect(telemetryCardOwed({ channelNotice: null }, 'inform')).toBe(true);
    const stored = { ...shown, valuesStored: true };
    expect(telemetryCardOwed({ channelNotice: stored }, 'inform')).toBe(false);
    // A record from a version that stored no channel values is owed once more.
    expect(telemetryCardOwed({ channelNotice: shown }, 'inform')).toBe(true);
  });

  it('never says DorkOS shares while the file turns all three channels off', () => {
    const channelNotice = { ...shown, cardShown: false, valuesStored: true };
    const owed = (keptOff: ('install' | 'heartbeat' | 'usage')[]) =>
      telemetryCardOwed({ channelNotice, sharingCard: { repeated: false, keptOff } }, 'inform');
    expect(owed(['install', 'heartbeat', 'usage'])).toBe(false);
    expect(owed(['usage'])).toBe(true);
  });
});

describe('accountLinkTurnedOff', () => {
  it('is only a stored no', () => {
    expect(accountLinkTurnedOff({ linkAnalyticsToAccount: false })).toBe(true);
    expect(accountLinkTurnedOff({ linkAnalyticsToAccount: true })).toBe(false);
    expect(accountLinkTurnedOff({})).toBe(false);
  });
});
