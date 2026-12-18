import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveCliLinkTelemetryInstanceId } from '../cloud-dispatcher.js';

const created: string[] = [];

/** A throwaway dorkHome, so the per-install id file is written in isolation. */
function makeDorkHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dork-cli-link-'));
  created.push(dir);
  return dir;
}

afterEach(() => {
  while (created.length) fs.rmSync(created.pop()!, { recursive: true, force: true });
});

/** A person who answered the card and shares usage, with no account-link answer stored. */
const sharingNothingStored = { userHasDecided: true, usage: true };

describe('resolveCliLinkTelemetryInstanceId', () => {
  it('sends the id on an official build when sharing is on and nothing is stored', async () => {
    const id = await resolveCliLinkTelemetryInstanceId({
      telemetry: sharingNothingStored,
      channelDefault: 'inform',
      dorkHome: makeDorkHome(),
      env: {},
    });
    expect(id).toEqual(expect.any(String));
  });

  it('keeps a stored no', async () => {
    const id = await resolveCliLinkTelemetryInstanceId({
      telemetry: { ...sharingNothingStored, linkAnalyticsToAccount: false },
      channelDefault: 'inform',
      dorkHome: makeDorkHome(),
      env: {},
    });
    expect(id).toBeUndefined();
  });

  it('sends nothing on a source build unless an old yes is stored and usage is on', async () => {
    const dorkHome = makeDorkHome();
    const unset = await resolveCliLinkTelemetryInstanceId({
      telemetry: sharingNothingStored,
      channelDefault: 'off',
      dorkHome,
      env: {},
    });
    expect(unset).toBeUndefined();
    const yesUsageOff = await resolveCliLinkTelemetryInstanceId({
      telemetry: { userHasDecided: true, usage: false, linkAnalyticsToAccount: true },
      channelDefault: 'off',
      dorkHome,
      env: {},
    });
    expect(yesUsageOff).toBeUndefined();
    const yes = await resolveCliLinkTelemetryInstanceId({
      telemetry: { ...sharingNothingStored, linkAnalyticsToAccount: true },
      channelDefault: 'off',
      dorkHome,
      env: {},
    });
    expect(yes).toEqual(expect.any(String));
  });

  it('sends nothing under DO_NOT_TRACK, even after a yes', async () => {
    const id = await resolveCliLinkTelemetryInstanceId({
      telemetry: { ...sharingNothingStored, linkAnalyticsToAccount: true },
      channelDefault: 'inform',
      dorkHome: makeDorkHome(),
      env: { DO_NOT_TRACK: '1' },
    });
    expect(id).toBeUndefined();
  });
});
