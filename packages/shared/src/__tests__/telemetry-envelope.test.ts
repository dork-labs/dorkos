import { describe, expect, it } from 'vitest';

import { installEnvelopeProperties, telemetryInstallOs } from '../telemetry-envelope.js';

describe('install facts (DOR-5730)', () => {
  it.each([
    ['darwin', 'darwin'],
    ['linux', 'linux'],
    ['win32', 'win32'],
    ['freebsd', 'other'],
    ['Darwin', 'other'],
  ])('names platform %s as %s', (platform, os) => {
    expect(telemetryInstallOs(platform)).toBe(os);
  });

  it('builds the PostHog names from the two facts and copies nothing else', () => {
    const envelope = {
      distinctId: '7c6d2b9a-9f44-4f3a-bf67-3f3aa6bbf7c4',
      installOs: 'linux',
      installChannel: 'homebrew',
    } as const;
    expect(installEnvelopeProperties(envelope)).toEqual({
      install_os: 'linux',
      install_channel: 'homebrew',
    });
    expect(installEnvelopeProperties({})).toEqual({});
  });
});
