/**
 * The hand edit the telemetry docs tell people to make: a channel set to
 * `false` together with `userHasDecided: true` in `config.json` stops that
 * channel, while DorkOS runs and after a restart. The answer covers all three
 * channels, so one left at its stored default stops too. The build here is one that
 * shares by default until somebody answers (ADR 261122-133041).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TIER1_CHANNELS, resolveTier1ChannelConsent } from '@dorkos/shared/telemetry-consent';

const NOTICE_SHOWN = { version: '0.148.0', informed: true, cardShown: true };

describe('answering in config.json by hand', () => {
  let dir: string;

  /** Start DorkOS's settings store on this test's folder, as a boot does. */
  async function boot() {
    vi.resetModules();
    const { initConfigManager } = await import('../../core/config-manager.js');
    return initConfigManager(dir);
  }

  /** Whether each channel may send now, read as every sender reads it. */
  function sending(config: Awaited<ReturnType<typeof boot>>) {
    return TIER1_CHANNELS.filter((channel) =>
      resolveTier1ChannelConsent(config.get('telemetry'), channel, {}, 'inform')
    );
  }

  /** Change `telemetry` in the file itself, as a text editor would. */
  function edit(change: Record<string, unknown>) {
    const file = path.join(dir, 'config.json');
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, object>;
    fs.writeFileSync(
      file,
      JSON.stringify({ ...stored, telemetry: { ...stored.telemetry, ...change } }, null, 2)
    );
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-telemetry-file-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    vi.resetModules();
  });

  /** A running DorkOS nobody has answered, whose build shares all three by default. */
  async function bootSharing() {
    const running = await boot();
    running.set('telemetry', { ...running.get('telemetry'), channelNotice: NOTICE_SHOWN });
    expect(sending(running)).toEqual([...TIER1_CHANNELS]);
    return running;
  }

  it.each(TIER1_CHANNELS)(
    'turning %s off stops all three when the other two are left at their stored defaults',
    async (channel) => {
      const running = await bootSharing();
      edit({ [channel]: false, userHasDecided: true });
      expect(sending(running)).toEqual([]);
      expect(sending(await boot())).toEqual([]);
    }
  );

  it.each(TIER1_CHANNELS)(
    'turning %s off keeps another one that is set to true',
    async (channel) => {
      const running = await bootSharing();
      const kept = TIER1_CHANNELS.find((other) => other !== channel)!;
      edit({ [channel]: false, [kept]: true, userHasDecided: true });
      expect(sending(running)).toEqual([kept]);
      expect(sending(await boot())).toEqual([kept]);
    }
  );
});
