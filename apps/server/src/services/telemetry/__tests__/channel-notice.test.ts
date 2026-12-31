import { describe, expect, it } from 'vitest';
import { resolveTier1ChannelConsent } from '@dorkos/shared/telemetry-consent';

import { channelNoticeAfterCard, type CardShownFacts } from '../channel-notice.js';

const OUTSIDE = { timeZone: 'America/Chicago', locale: 'en-US' };
const GATED = { timeZone: 'Europe/Berlin', locale: 'de-DE' };

/** An informing record that stored the channel values. */
const STORED = { version: '0.169.0', informed: true, cardShown: false, valuesStored: true };

/** A never-answered install on an `inform` build, viewed from outside the gated regions. */
function facts(overrides: Partial<CardShownFacts> = {}): CardShownFacts {
  return {
    stored: { userHasDecided: false, channelNotice: null },
    channelDefault: 'inform',
    browser: OUTSIDE,
    env: {},
    version: '0.169.0',
    ...overrides,
  };
}

describe('channelNoticeAfterCard', () => {
  it('records an informing showing, which stands in for an answer', () => {
    const write = channelNoticeAfterCard(facts())!;
    expect(write.channelNotice).toEqual({ ...STORED, cardShown: true });
    const stored = { userHasDecided: false, ...write.values, channelNotice: write.channelNotice };
    expect(resolveTier1ChannelConsent(stored, 'usage', {}, 'inform')).toBe(true);
  });

  it('counts the viewing browser: a gated or unknown one makes it the choice', () => {
    for (const browser of [
      GATED,
      { timeZone: 'UTC', locale: 'en-US' },
      { timeZone: null, locale: null },
    ]) {
      expect(channelNoticeAfterCard(facts({ browser })), JSON.stringify(browser)).toMatchObject({
        channelNotice: { informed: false },
        values: {},
      });
    }
  });

  it('pauses a server already sending when a gated browser sees the card', () => {
    const sending = {
      userHasDecided: false,
      usage: true,
      channelNotice: STORED,
    };
    const notice = channelNoticeAfterCard(
      facts({ stored: sending, browser: GATED })
    )?.channelNotice;
    expect(notice).toMatchObject({ informed: false, cardShown: true });
    expect(
      resolveTier1ChannelConsent({ ...sending, channelNotice: notice }, 'usage', {}, 'inform')
    ).toBe(false);
  });

  it('keeps a showing that needed the choice as one, whatever views it next', () => {
    const chosen = {
      userHasDecided: false,
      channelNotice: { version: '0.169.0', informed: false, cardShown: true },
    };
    expect(channelNoticeAfterCard(facts({ stored: chosen }))?.channelNotice.informed).toBe(false);
  });

  it('is the choice on a choice build, from any browser', () => {
    expect(
      channelNoticeAfterCard(facts({ channelDefault: 'choice' }))?.channelNotice.informed
    ).toBe(false);
  });

  it('records nothing while the default is off, under a kill switch, or once answered', () => {
    expect(channelNoticeAfterCard(facts({ channelDefault: 'off' }))).toBeNull();
    expect(channelNoticeAfterCard(facts({ env: { DO_NOT_TRACK: '1' } }))).toBeNull();
    expect(channelNoticeAfterCard(facts({ stored: { userHasDecided: true } }))).toBeNull();
  });

  it('stores values once, only where there is none, and never again', () => {
    const prepared = { userHasDecided: false, usage: false, channelNotice: null };
    const first = channelNoticeAfterCard(facts({ stored: prepared }))!;
    expect(first.values).toEqual({ install: true, heartbeat: true });
    // A person then removes one and turns another off; a later launch leaves both.
    const later = { userHasDecided: false, heartbeat: false, channelNotice: first.channelNotice };
    expect(channelNoticeAfterCard(facts({ stored: later }))?.values).toEqual({});
  });

  it('treats an informing record that stored no values as never shown', () => {
    const old = { version: '0.167.0', informed: true, cardShown: true };
    const write = channelNoticeAfterCard(facts({ stored: { channelNotice: old } }))!;
    expect(write.channelNotice.valuesStored).toBe(true);
    expect(write.values).toEqual({ install: true, heartbeat: true, usage: true });
  });

  it('records nothing while the file turns all three off', () => {
    const allOff = { install: false, heartbeat: false, usage: false };
    expect(channelNoticeAfterCard(facts({ stored: allOff }))).toBeNull();
  });
});
