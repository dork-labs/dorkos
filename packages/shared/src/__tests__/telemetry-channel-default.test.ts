import { describe, it, expect } from 'vitest';
import {
  CHANNEL_DEFAULTS_ACTIVE,
  CHANNEL_VALUES_SINCE,
  TIER1_CHANNELS,
  channelDefaultStandsIn,
  channelValuesAreOldDefaults,
  effectiveTier1Telemetry,
  readChannelNotice,
  resolveAccountLinkConsent,
  resolveChannelDefault,
  resolveTier1ChannelConsent,
  tier1ChannelsSettledByFirstAnswer,
  localeNeedsChoice,
  regionNeedsChoice,
  timeZoneNeedsChoice,
  type ChannelDefaultFacts,
  type Tier1ConsentConfig,
} from '../telemetry-consent.js';

/** An official npm install outside the gated regions. */
function facts(overrides: Partial<ChannelDefaultFacts> = {}): ChannelDefaultFacts {
  return { installKind: 'npm', stamps: ['npm'], serverNeedsChoice: false, ...overrides };
}

/** The per-build default for those facts with the switch turned on, as only a test may. */
function on(overrides: Partial<ChannelDefaultFacts> = {}) {
  return resolveChannelDefault(facts(overrides), true);
}

const INFORMED = { version: '0.169.0', informed: true, cardShown: false, valuesStored: true };
/** The values that notice stores in the same write. */
const STORED_ON = { install: true, heartbeat: true, usage: true };
const CHOICE_SHOWN = { version: '0.150.0', informed: false, cardShown: true };

describe('the switch', () => {
  it('is on since Security accepted the ADR (DOR-4999)', () => {
    expect(CHANNEL_DEFAULTS_ACTIVE).toBe(true);
    // Production never passes the switch, so it is always the shipped constant.
    expect(resolveChannelDefault(facts())).toBe(resolveChannelDefault(facts(), true));
  });

  it('leaves every build off when it is off, stamped or not', () => {
    expect(resolveChannelDefault(facts(), false)).toBe('off');
    const never = { userHasDecided: false, ...STORED_ON, channelNotice: INFORMED };
    for (const channel of TIER1_CHANNELS) {
      expect(
        resolveTier1ChannelConsent(never, channel, {}, resolveChannelDefault(facts(), false))
      ).toBe(false);
    }
  });
});

describe('resolveChannelDefault: the stamp must agree with the install kind', () => {
  it.each([
    ['npm', ['npm'], 'inform'],
    ['homebrew', ['npm'], 'inform'],
    ['docker', ['docker', 'npm'], 'inform'],
    ['desktop-mac', ['desktop'], 'inform'],
    ['desktop-windows', ['desktop'], 'inform'],
    // The official image is an npm install too; that stamp does not count there.
    ['docker', ['npm'], 'off'],
    ['npm', ['docker'], 'off'],
    ['desktop-mac', ['npm'], 'off'],
    ['homebrew', ['desktop'], 'off'],
    // Source builds, local packs and images, forks: no stamp.
    ['npm', [], 'off'],
    ['docker', [], 'off'],
    ['desktop-mac', [], 'off'],
    // A checkout or an unknown kind is off whatever it carries.
    ['dev', ['npm', 'desktop', 'docker'], 'off'],
    ['unknown', ['npm', 'desktop', 'docker'], 'off'],
    ['toString', ['npm'], 'off'],
  ] as const)('%s with %j stamps is %s', (installKind, stamps, expected) => {
    expect(resolveChannelDefault(facts({ installKind, stamps }), true)).toBe(expected);
  });

  it('is the choice on an official build whose server may be in a gated region', () => {
    expect(resolveChannelDefault(facts({ serverNeedsChoice: true }), true)).toBe('choice');
  });

  it('is off with no facts at all', () => {
    expect(resolveChannelDefault(undefined, true)).toBe('off');
  });

  it('is off on any build whose operator turned the default off', () => {
    expect(on({ operatorDefaultOff: true })).toBe('off');
    expect(on({ operatorDefaultOff: true, serverNeedsChoice: true })).toBe('off');
    expect(on({ operatorDefaultOff: false })).toBe('inform');
  });
});

describe('readChannelNotice', () => {
  it('reads a whole record', () => {
    expect(readChannelNotice(INFORMED)).toEqual(INFORMED);
  });

  it.each([
    null,
    'yes',
    [],
    {},
    { version: '', informed: true, cardShown: false },
    { version: '0.150.0', informed: 'true', cardShown: false },
    { version: '0.150.0', informed: true },
  ])('refuses %j', (raw) => {
    expect(readChannelNotice(raw)).toBeNull();
  });
});

/**
 * The prior-answer shapes the ADR names ("Upgrades"), each as it sits on disk.
 * `settled` is the store after a first answer that named only one channel.
 */
const ANSWERED_ALL_ON = {
  userHasDecided: true,
  install: true,
  heartbeat: true,
  usage: true,
  channelNotice: INFORMED,
};
const ANSWERED_ALL_OFF = {
  userHasDecided: true,
  install: false,
  heartbeat: false,
  usage: false,
  channelNotice: INFORMED,
};
const SETTLED_BY_FIRST_ANSWER: Tier1ConsentConfig = {
  ...{ userHasDecided: false, install: true, heartbeat: true, usage: true },
  ...{ userHasDecided: true, heartbeat: true },
  ...tier1ChannelsSettledByFirstAnswer(
    { userHasDecided: false, install: true, heartbeat: true, usage: true },
    { userHasDecided: true, heartbeat: true }
  ),
  channelNotice: INFORMED,
};
const ANSWERED_KEY_ABSENT = { userHasDecided: true, heartbeat: true, channelNotice: INFORMED };

describe('resolveTier1ChannelConsent: channel × region × prior answer', () => {
  describe('an explicit answer is never overridden', () => {
    it.each([
      ['every channel stored on', ANSWERED_ALL_ON, { install: true, heartbeat: true, usage: true }],
      [
        'every channel stored off',
        ANSWERED_ALL_OFF,
        { install: false, heartbeat: false, usage: false },
      ],
      [
        'channels settled by the first answer',
        SETTLED_BY_FIRST_ANSWER,
        { install: false, heartbeat: true, usage: false },
      ],
      [
        'a channel key absent',
        ANSWERED_KEY_ABSENT,
        { install: false, heartbeat: true, usage: false },
      ],
    ] as const)('%s', (_label, config, expected) => {
      for (const region of [false, true]) {
        for (const channel of TIER1_CHANNELS) {
          expect(
            resolveTier1ChannelConsent(config, channel, {}, on({ serverNeedsChoice: region }))
          ).toBe(expected[channel]);
        }
      }
    });
  });

  describe('never answered', () => {
    it.each([{ userHasDecided: false }, {}])('%j: the informing notice stands in', (base) => {
      const config = { ...base, ...STORED_ON, channelNotice: INFORMED };
      for (const channel of TIER1_CHANNELS) {
        expect(resolveTier1ChannelConsent(config, channel, {}, on())).toBe(true);
      }
    });

    it.each(TIER1_CHANNELS)('a stored false or no value stops %s alone', (channel) => {
      for (const value of [false, undefined, 'true']) {
        const config = { ...STORED_ON, [channel]: value, channelNotice: INFORMED };
        for (const other of TIER1_CHANNELS) {
          expect(resolveTier1ChannelConsent(config, other, {}, on())).toBe(other !== channel);
        }
      }
    });

    it('sends nothing on a record from a version that stored no values', () => {
      const old = { version: '0.167.0', informed: true, cardShown: true };
      const config = { ...STORED_ON, channelNotice: old };
      expect(resolveTier1ChannelConsent(config, 'usage', {}, on())).toBe(false);
    });

    it('sends nothing before the notice or card was shown', () => {
      for (const channel of TIER1_CHANNELS) {
        expect(resolveTier1ChannelConsent({ userHasDecided: false }, channel, {}, on())).toBe(
          false
        );
      }
    });

    it('sends nothing in a gated region, informed or not, until a button', () => {
      const config = { userHasDecided: false, ...STORED_ON, channelNotice: INFORMED };
      const gated = on({ serverNeedsChoice: true });
      expect(resolveTier1ChannelConsent(config, 'usage', {}, gated)).toBe(false);
    });

    it('pauses when a browser that needed the choice saw the card', () => {
      const config = { userHasDecided: false, ...STORED_ON, channelNotice: CHOICE_SHOWN };
      expect(resolveTier1ChannelConsent(config, 'heartbeat', {}, on())).toBe(false);
    });

    it('sends nothing from a source build, whatever the marker says', () => {
      const config = { userHasDecided: false, ...STORED_ON, channelNotice: INFORMED };
      for (const stamps of [[], ['docker']]) {
        expect(resolveTier1ChannelConsent(config, 'usage', {}, on({ stamps }))).toBe(false);
      }
      expect(resolveTier1ChannelConsent(config, 'usage', {}, on({ installKind: 'dev' }))).toBe(
        false
      );
    });

    it('stays off with stored "on" flags nobody answered for and no default', () => {
      const config = { userHasDecided: false, install: true, heartbeat: true, usage: true };
      expect(resolveTier1ChannelConsent(config, 'install', {})).toBe(false);
    });
  });

  it.each(['DO_NOT_TRACK', 'DORKOS_TELEMETRY_DISABLED'])('%s beats the default', (name) => {
    const config = { userHasDecided: false, ...STORED_ON, channelNotice: INFORMED };
    expect(resolveTier1ChannelConsent(config, 'usage', { [name]: '1' }, on())).toBe(false);
    expect(channelDefaultStandsIn(config, on())).toBe(true);
  });
});

describe('channelValuesAreOldDefaults', () => {
  it.each([
    ['an older start', { lastPromptedVersion: '0.120.0' }, true],
    [
      'an older record',
      { channelNotice: { ...INFORMED, valuesStored: undefined, version: '0.167.0' } },
      true,
    ],
    ['a file prepared before the first start', { usage: false }, false],
    ['a start on this version', { lastPromptedVersion: CHANNEL_VALUES_SINCE }, false],
    ['a later start', { lastPromptedVersion: '1.0.0' }, false],
    ['an unreadable version', { lastPromptedVersion: 'dev' }, false],
    ['values already stored', { lastPromptedVersion: '0.120.0', channelNotice: INFORMED }, false],
    ['an answer', { userHasDecided: true, lastPromptedVersion: '0.120.0' }, false],
  ])('%s', (_label, config, expected) => {
    expect(channelValuesAreOldDefaults(config)).toBe(expected);
  });
});

describe('effectiveTier1Telemetry with the default', () => {
  it('shows each stored value where the default stands in', () => {
    const shown = effectiveTier1Telemetry(
      { userHasDecided: false, install: true, heartbeat: true, channelNotice: INFORMED },
      on()
    );
    expect(shown).toMatchObject({ install: true, heartbeat: true, usage: false });
  });

  it('shows them off without facts, as before', () => {
    const shown = effectiveTier1Telemetry({
      userHasDecided: false,
      ...STORED_ON,
      channelNotice: INFORMED,
    });
    expect(shown).toMatchObject({ install: false, heartbeat: false, usage: false });
  });

  it('passes an answered block through untouched', () => {
    expect(effectiveTier1Telemetry(ANSWERED_ALL_OFF, on())).toEqual(ANSWERED_ALL_OFF);
  });
});

describe('resolveAccountLinkConsent', () => {
  const informed = { userHasDecided: false, ...STORED_ON, channelNotice: INFORMED };

  it('treats a stored false as an explicit no, even where usage sends', () => {
    expect(
      resolveAccountLinkConsent({ ...informed, linkAnalyticsToAccount: false }, {}, on())
    ).toBe(false);
  });

  // A no turned back on in Settings (DOR-5723) still loses to every kill switch and to usage off.
  it('keeps a stored yes off under a kill switch, and while usage is off', () => {
    const yes = { userHasDecided: true, usage: true, linkAnalyticsToAccount: true };
    expect(resolveAccountLinkConsent(yes, {}, on())).toBe(true);
    expect(resolveAccountLinkConsent(yes, { DO_NOT_TRACK: '1' }, on())).toBe(false);
    expect(resolveAccountLinkConsent(yes, { DORKOS_TELEMETRY_DISABLED: '1' }, on())).toBe(false);
    expect(resolveAccountLinkConsent({ ...yes, usage: false }, {}, on())).toBe(false);
  });

  it('follows usage when nothing is stored', () => {
    expect(resolveAccountLinkConsent(informed, {}, on())).toBe(true);
    expect(resolveAccountLinkConsent({ userHasDecided: true, usage: false }, {}, on())).toBe(false);
    expect(resolveAccountLinkConsent({ userHasDecided: true, usage: true }, {}, on())).toBe(true);
  });

  it('stays unlinked where the region needs the choice and nobody answered', () => {
    const choice = on({ serverNeedsChoice: true });
    expect(choice).toBe('choice');
    expect(resolveAccountLinkConsent({ userHasDecided: false }, {}, choice)).toBe(false);
    expect(
      resolveAccountLinkConsent({ userHasDecided: false, channelNotice: CHOICE_SHOWN }, {}, choice)
    ).toBe(false);
  });

  it('never links an unset source build, even with usage on', () => {
    const sharing = { userHasDecided: true, usage: true };
    expect(resolveAccountLinkConsent(sharing, {}, resolveChannelDefault(facts(), false))).toBe(
      false
    );
    expect(resolveAccountLinkConsent(sharing, {})).toBe(false);
    expect(resolveAccountLinkConsent(sharing, {}, on({ installKind: 'dev', stamps: [] }))).toBe(
      false
    );
  });

  it('needs usage on for an old stored true, so turning usage off stops the link (DOR-5008)', () => {
    const ticked = { userHasDecided: true, linkAnalyticsToAccount: true };
    expect(resolveAccountLinkConsent({ ...ticked, usage: true }, {})).toBe(true);
    expect(resolveAccountLinkConsent({ ...ticked, usage: true }, {}, on())).toBe(true);
    expect(resolveAccountLinkConsent({ ...ticked, usage: false }, {})).toBe(false);
    expect(resolveAccountLinkConsent({ ...ticked, usage: false }, {}, on())).toBe(false);
  });

  it('is off under a kill switch', () => {
    const ticked = { userHasDecided: true, usage: true, linkAnalyticsToAccount: true };
    expect(resolveAccountLinkConsent(ticked, { DO_NOT_TRACK: '1' })).toBe(false);
  });
});

describe('region signals', () => {
  it.each([
    ['America/New_York', 'en_US.UTF-8', false],
    ['America/Los_Angeles', 'en-US', false],
    ['Asia/Tokyo', 'ja-JP', false],
    ['Europe/Berlin', 'en-US', true],
    ['America/New_York', 'de-DE', true],
    ['America/New_York', 'fr_CH.UTF-8', true],
    ['America/New_York', 'en_GB.UTF-8@euro', true],
    ['Atlantic/Canary', 'en-US', true],
    ['Asia/Nicosia', 'en-US', true],
    ['UTC', 'en-US', true],
    ['Etc/UTC', 'en-US', true],
    ['America/New_York', 'C', true],
    ['America/New_York', 'C.UTF-8', true],
    ['America/New_York', 'POSIX', true],
    ['America/New_York', 'en', true],
    ['America/New_York', '', true],
    [null, 'en-US', true],
    ['America/New_York', 'zh-Hant-TW', false],
    // A numeric UN M49 area names no country, so it is unknown.
    ['America/Mexico_City', 'es-419', true],
    ['America/New_York', 'en-150', true],
    ['America/New_York', 'en-151', true],
    ['America/New_York', 'en-154', true],
    ['America/New_York', 'en-155', true],
    ['America/New_York', 'it-039', true],
  ] as const)('%s / %j needs the choice: %s', (timeZone, locale, expected) => {
    expect(regionNeedsChoice({ timeZone, locale })).toBe(expected);
  });

  it('reads each signal alone', () => {
    expect(timeZoneNeedsChoice('Europe/London')).toBe(true);
    expect(timeZoneNeedsChoice('America/Chicago')).toBe(false);
    expect(localeNeedsChoice('nb_NO')).toBe(true);
    expect(localeNeedsChoice('en_CA')).toBe(false);
  });
});
