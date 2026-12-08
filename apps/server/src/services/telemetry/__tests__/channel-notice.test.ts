import { describe, expect, it } from 'vitest';
import { resolveTier1ChannelConsent } from '@dorkos/shared/telemetry-consent';

import { channelNoticeAfterCard, type CardShownFacts } from '../channel-notice.js';

const OUTSIDE = { timeZone: 'America/Chicago', locale: 'en-US' };
const GATED = { timeZone: 'Europe/Berlin', locale: 'de-DE' };

/** A never-answered install on an `inform` build, viewed from outside the gated regions. */
function facts(overrides: Partial<CardShownFacts> = {}): CardShownFacts {
  return {
    stored: { userHasDecided: false, channelNotice: null },
    channelDefault: 'inform',
    browser: OUTSIDE,
    env: {},
    version: '0.147.0',
    ...overrides,
  };
}

describe('channelNoticeAfterCard', () => {
  it('records an informing showing, which stands in for an answer', () => {
    const notice = channelNoticeAfterCard(facts());
    expect(notice).toEqual({ version: '0.147.0', informed: true, cardShown: true });
    const stored = { userHasDecided: false, channelNotice: notice };
    expect(resolveTier1ChannelConsent(stored, 'usage', {}, 'inform')).toBe(true);
  });

  it('counts the viewing browser: a gated or unknown one makes it the choice', () => {
    for (const browser of [
      GATED,
      { timeZone: 'UTC', locale: 'en-US' },
      { timeZone: null, locale: null },
    ]) {
      expect(channelNoticeAfterCard(facts({ browser }))?.informed, JSON.stringify(browser)).toBe(
        false
      );
    }
  });

  it('pauses a server already sending when a gated browser sees the card', () => {
    const sending = {
      userHasDecided: false,
      channelNotice: { version: '0.147.0', informed: true, cardShown: false },
    };
    const notice = channelNoticeAfterCard(facts({ stored: sending, browser: GATED }));
    expect(notice).toMatchObject({ informed: false, cardShown: true });
    expect(
      resolveTier1ChannelConsent({ ...sending, channelNotice: notice }, 'usage', {}, 'inform')
    ).toBe(false);
  });

  it('keeps a showing that needed the choice as one, whatever views it next', () => {
    const chosen = {
      userHasDecided: false,
      channelNotice: { version: '0.147.0', informed: false, cardShown: true },
    };
    expect(channelNoticeAfterCard(facts({ stored: chosen }))?.informed).toBe(false);
  });

  it('is the choice on a choice build, from any browser', () => {
    expect(channelNoticeAfterCard(facts({ channelDefault: 'choice' }))?.informed).toBe(false);
  });

  it('records nothing while the default is off, under a kill switch, or once answered', () => {
    expect(channelNoticeAfterCard(facts({ channelDefault: 'off' }))).toBeNull();
    expect(channelNoticeAfterCard(facts({ env: { DO_NOT_TRACK: '1' } }))).toBeNull();
    expect(channelNoticeAfterCard(facts({ stored: { userHasDecided: true } }))).toBeNull();
  });
});
