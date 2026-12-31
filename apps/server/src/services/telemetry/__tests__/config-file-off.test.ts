/**
 * A `false` in `config.json` stops that channel, with nobody having answered,
 * on a build that shares by default once its notice was shown (ADR
 * 261122-133041). Real settings files, opened by the real store with the whole
 * migration chain, through the same boot decision and card rule the server uses.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DORKOS_VERSION_OVERRIDE = '0.169.0';
});

import {
  CHANNEL_VALUES_SINCE,
  TIER1_CHANNELS,
  resolveTier1ChannelConsent,
  type ChannelDefault,
} from '@dorkos/shared/telemetry-consent';
import { ConfigManager } from '../../core/config-manager.js';
import { effectiveTelemetryHere } from '../../../lib/distribution/channel-default.js';
import { channelNoticeAfterCard } from '../channel-notice.js';
import {
  decideTier1Boot,
  noticeReachesPerson,
  telemetryAfterNotice,
} from '../reporters/telemetry-first-run.js';

type Json = Record<string, unknown>;

const OLD_NOTICE = { version: '0.154.0', informed: true, cardShown: true };
/** What every version before stored values left in a file nobody answered in. */
const OLD_DEFAULTS = {
  userHasDecided: false,
  install: false,
  heartbeat: false,
  usage: false,
  lastPromptedVersion: '0.120.0',
  channelNotice: OLD_NOTICE,
};
const STAMPED = { __internal__: { migrations: { version: '0.167.0' } } };

describe('a false in config.json, with nobody having answered', () => {
  let dir: string;
  const file = () => path.join(dir, 'config.json');

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-file-off-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Write the file as a person or an older version left it. */
  function given(telemetry: Json, rest: Json = {}) {
    fs.writeFileSync(file(), JSON.stringify({ version: 1, telemetry, ...rest }));
  }

  /** Change `telemetry` in the file, as a text editor would. */
  function edit(change: Json) {
    const stored = JSON.parse(fs.readFileSync(file(), 'utf8')) as Record<string, Json>;
    const next = { ...stored, telemetry: { ...stored.telemetry, ...change } };
    fs.writeFileSync(file(), JSON.stringify(next));
  }

  /** Which channels may send now, read as every sender reads them. */
  function live(config: ConfigManager, channelDefault: ChannelDefault = 'inform') {
    const telemetry = config.get('telemetry');
    const sends = TIER1_CHANNELS.filter((c) =>
      resolveTier1ChannelConsent(telemetry, c, {}, channelDefault)
    );
    // Privacy & data must show exactly what is sent.
    const shown = effectiveTelemetryHere(telemetry, { channelDefault, env: {} });
    expect(TIER1_CHANNELS.filter((c) => shown[c])).toEqual(sends);
    return sends;
  }

  /** One start: open the file, decide, record what the notice leaves. */
  function start({ kind = 'npm', tty = true, shell = false } = {}) {
    const config = new ConfigManager(dir);
    const before = config.get('telemetry');
    const decision = decideTier1Boot(before, '0.169.0', {
      channelDefault: 'inform',
      noticeReachesPerson: noticeReachesPerson(kind, tty, shell),
      killSwitch: false,
      docker: kind === 'docker',
    });
    const sends = decision.sendGate ? live(config) : [];
    if (decision.showNotice) {
      config.set('telemetry', telemetryAfterNotice(config.get('telemetry'), decision));
    }
    return { config, decision, sends };
  }

  /** The first-run card rendering in a person's own window. */
  function card(config: ConfigManager) {
    const before = config.get('telemetry');
    const shown = channelNoticeAfterCard({
      stored: before,
      channelDefault: 'inform',
      browser: { timeZone: 'America/Chicago', locale: 'en-US' },
      env: {},
      version: '0.169.0',
    });
    if (shown) {
      const { channelNotice, values } = shown;
      config.set('telemetry', { ...before, ...values, channelNotice });
    }
  }

  it('is keyed to the version whose migration clears the old defaults', async () => {
    const { CONFIG_MIGRATIONS } = await import('../../core/config-migrations/index.js');
    expect(Object.keys(CONFIG_MIGRATIONS)).toContain(CHANNEL_VALUES_SINCE);
  });

  it('a new install is told, then shares all three from the next start', () => {
    expect(start().sends).toEqual([]);
    expect(start().sends).toEqual([...TIER1_CHANNELS]);
  });

  describe.each(TIER1_CHANNELS)('%s', (channel) => {
    const others = TIER1_CHANNELS.filter((c) => c !== channel);

    it('typed as false while DorkOS runs stops at once, and after a restart', () => {
      start();
      const { config } = start();
      edit({ [channel]: false });
      expect(live(config)).toEqual(others);
      expect(start().sends).toEqual(others);
      card(config);
      expect(live(config)).toEqual(others);
    });

    it('set to false through the settings store stops too', () => {
      start();
      const { config } = start();
      config.setDot(`telemetry.${channel}`, false);
      expect(live(config)).toEqual(others);
      expect(start().sends).toEqual(others);
    });

    it('reset to its default is off, and stays off', () => {
      start();
      const { config } = start();
      config.reset(`telemetry.${channel}`);
      expect(live(config)).toEqual(others);
      card(config);
      expect(start().sends).toEqual(others);
    });

    it.each([
      ['with no migration version', {}],
      ['with this version', { __internal__: { migrations: { version: '0.169.0' } } }],
    ])('prepared as false before the first start %s is kept', (_label, rest) => {
      given({ [channel]: false }, rest);
      const first = start();
      expect(first.sends).toEqual([]);
      expect(first.decision.keptOff).toEqual([channel]);
      expect(start().sends).toEqual(others);
    });
  });

  it('prepared with all three off shares nothing, and no notice says it does', () => {
    given({ install: false, heartbeat: false, usage: false });
    const first = start();
    expect(first.decision.notice).toBe('opt-in');
    card(first.config);
    expect(start().sends).toEqual([]);
  });

  describe('an install an older version ran on', () => {
    it.each([
      ['stamped', STAMPED],
      ['with its version lost', {}],
    ])('%s: sends nothing until the notice was repeated and DorkOS restarted', (_label, rest) => {
      given(OLD_DEFAULTS, rest);
      for (let i = 0; i < 2; i += 1) expect(start({ tty: false }).sends).toEqual([]);
      expect(start({ shell: true }).sends).toEqual([]);
      const told = start();
      expect(told.sends).toEqual([]);
      expect(told.decision).toMatchObject({ notice: 'channel-inform', repeated: true });
      expect(start().sends).toEqual([...TIER1_CHANNELS]);
    });

    // 0.168.0 is the last release that stored `false` by default and ignored it.
    it.each([
      ['was told', { version: '0.168.0', informed: true, cardShown: true }],
      ['was never told', null],
    ])('that started on 0.168.0 and %s: its false is cleared once', (_label, channelNotice) => {
      given(
        { ...OLD_DEFAULTS, lastPromptedVersion: '0.168.0', channelNotice },
        { __internal__: { migrations: { version: '0.168.0' } } }
      );
      const told = start();
      expect(told.sends).toEqual([]);
      expect(told.decision).toMatchObject({ notice: 'channel-inform', repeated: true });
      expect(start().sends).toEqual([...TIER1_CHANNELS]);
      edit({ usage: false });
      expect(start().sends).toEqual(['install', 'heartbeat']);
    });

    it('the card repeats it too', () => {
      given(OLD_DEFAULTS, STAMPED);
      const { config } = start({ kind: 'desktop-mac' });
      expect(live(config)).toEqual([]);
      card(config);
      expect(start({ kind: 'desktop-mac' }).sends).toEqual([...TIER1_CHANNELS]);
    });

    it('keeps a false typed after the upgrade and before the notice', () => {
      given(OLD_DEFAULTS, STAMPED);
      start({ tty: false });
      edit({ usage: false });
      start();
      expect(start().sends).toEqual(['install', 'heartbeat']);
    });

    it.each([true, false])('in Docker the log never counts (tty: %s)', (tty) => {
      for (const channelNotice of [OLD_NOTICE, null]) {
        given({ ...OLD_DEFAULTS, channelNotice }, STAMPED);
        for (let i = 0; i < 4; i += 1) {
          const run = start({ kind: 'docker', tty });
          expect(run.sends).toEqual([]);
          expect(run.decision.notice).toBe('docker-paused');
        }
      }
    });

    it('that answered keeps every value and gets no notice', () => {
      const answered = { ...OLD_DEFAULTS, userHasDecided: true, heartbeat: true };
      given(answered, STAMPED);
      const { config, decision, sends } = start();
      expect(sends).toEqual(['heartbeat']);
      expect(decision.showNotice).toBe(false);
      expect(config.get('telemetry')).toMatchObject(answered);
    });
  });

  // Opening a damaged file retries with real delays before it recovers.
  describe.each([
    [
      'a damaged file',
      () => {
        const stored = JSON.parse(fs.readFileSync(file(), 'utf8')) as Json;
        fs.writeFileSync(file(), JSON.stringify({ ...stored, mesh: { scanRoots: 'not a list' } }));
      },
    ],
    ['dorkos config reset', () => new ConfigManager(dir).reset()],
    ['dorkos config reset telemetry', () => new ConfigManager(dir).reset('telemetry')],
  ])('%s', { timeout: 30_000 }, (_label, wipe) => {
    it('keeps a false typed after the values were stored', () => {
      start();
      start();
      edit({ usage: false });
      wipe();
      expect(start().sends).toEqual([]);
      expect(start().sends).toEqual(['install', 'heartbeat']);
    });

    it('keeps a false typed after an upgrade, before the repeated notice', () => {
      given(OLD_DEFAULTS, STAMPED);
      start({ tty: false });
      edit({ usage: false });
      wipe();
      expect(start().decision.repeated).toBe(true);
      expect(start().sends).toEqual(['install', 'heartbeat']);
    });

    it('never makes an upgraded Docker install count as a new one', () => {
      given(OLD_DEFAULTS, STAMPED);
      start({ kind: 'docker' });
      wipe();
      for (let i = 0; i < 3; i += 1) {
        const run = start({ kind: 'docker' });
        expect(run.sends).toEqual([]);
        expect(run.decision.notice).toBe('docker-paused');
      }
    });
  });

  it('a value that is not true or false reads as off, and costs no other setting', () => {
    given(
      { ...OLD_DEFAULTS, usage: 'false', heartbeat: null },
      { ...STAMPED, ui: { theme: 'dark' } }
    );
    start();
    const { config, sends } = start();
    expect(sends).toEqual(['install']);
    expect(config.get('ui').theme).toBe('dark');
  });

  it('a file that is not JSON leaves all three off and asks again', { timeout: 30_000 }, () => {
    start();
    start();
    fs.writeFileSync(file(), '{ "telemetry": { "usage": false, } }');
    for (let i = 0; i < 3; i += 1) expect(start().sends).toEqual([]);
    expect(start().decision.notice).toBe('opt-in');
  });

  it('a true DorkOS stored is not an answer: nothing sends on a choice or source build', () => {
    start();
    const { config } = start();
    expect(config.get('telemetry')).toMatchObject({ userHasDecided: false, usage: true });
    expect(live(config, 'choice')).toEqual([]);
    expect(live(config, 'off')).toEqual([]);
  });
});
