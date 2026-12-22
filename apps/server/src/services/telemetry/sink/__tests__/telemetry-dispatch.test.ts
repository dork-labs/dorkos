/**
 * The telemetry dispatcher (DOR-5000): what it lets out, where it sends it,
 * and how it refuses. The edges are the only fakes: `fetch`, the clock, the
 * environment and the warning and debug sinks, all handed to
 * `createTelemetryDispatch`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { siteUrl } from '@dorkos/shared/links';
import type { TelemetryChannel } from '@dorkos/shared/telemetry-registry';

import {
  checkTelemetrySinkAtBoot,
  createTelemetryDispatch,
  TELEMETRY_SEND_TIMEOUT_MS,
  telemetryConsentReader,
  type TelemetryDispatchDeps,
} from '../telemetry-dispatch.js';

const INSTANCE_ID = '2f0b7d4e-5a61-4c3b-9e8f-1d2c3b4a5e6f';
const VERSION = '9.9.9-dispatch-test';
const NOW = new Date('2026-12-06T10:00:00.000Z');
const POSTHOG_ENV = {
  DORKOS_TELEMETRY_SINK: 'posthog',
  DORKOS_POSTHOG_HOST: 'https://posthog.example.test',
  DORKOS_POSTHOG_KEY: 'phc_made_up_project_key',
};

const usageEvent = {
  event: 'session_created',
  properties: { runtime: 'codex', $process_person_profile: false },
  distinctId: INSTANCE_ID,
  timestamp: NOW.toISOString(),
  dorkosVersion: VERSION,
};

const heartbeat = {
  instanceId: INSTANCE_ID,
  dorkosVersion: VERSION,
  os: 'linux-x64',
  runtimesConfigured: ['claude-code'],
  tunnelEnabled: false,
  cloudLinked: false,
  counts: { agents: '1', tasks: '0', relayAdapters: '0' },
};

let fetchMock = vi.fn();

/** A dispatcher over fake edges; every channel consents unless `deps` says otherwise. */
function dispatch(environment: Record<string, string> = {}, deps: TelemetryDispatchDeps = {}) {
  fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
  const warn = vi.fn();
  const writeDebug = vi.fn();
  const deliver = createTelemetryDispatch({
    readEnv: () => environment,
    readConsent: () => true,
    fetchImpl: fetchMock as unknown as typeof fetch,
    now: () => NOW,
    warn,
    writeDebug,
    ...deps,
  });
  return { deliver, warn, writeDebug };
}

/** The URL and parsed body of each request sent. */
function sent(): Array<{ url: string; init: RequestInit; body: unknown }> {
  return (fetchMock.mock.calls as Array<[string, RequestInit]>).map(([url, init]) => ({
    url,
    init,
    body: JSON.parse(init.body as string),
  }));
}

afterEach(() => {
  vi.useRealTimers();
});

describe('where telemetry goes', () => {
  it('sends to dorkos.ai by default, in the ingest’s own wire format', async () => {
    const { deliver } = dispatch();
    await deliver('events', [usageEvent]);
    await deliver('heartbeat', [heartbeat]);
    expect(sent()).toEqual([
      expect.objectContaining({
        url: siteUrl('/api/telemetry/events'),
        body: { events: [usageEvent] },
      }),
      expect.objectContaining({ url: siteUrl('/api/telemetry/heartbeat'), body: heartbeat }),
    ]);
  });

  it('sends only to the operator’s PostHog when the sink is posthog', async () => {
    const { deliver } = dispatch(POSTHOG_ENV);
    await deliver('events', [usageEvent]);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].url).toBe('https://posthog.example.test/batch/');
    expect(sent()[0].body).toMatchObject({ api_key: 'phc_made_up_project_key' });
  });

  it('sends nothing when the sink is none', async () => {
    const { deliver, warn } = dispatch({ DORKOS_TELEMETRY_SINK: 'none' });
    await deliver('events', [usageEvent]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['a missing key', { ...POSTHOG_ENV, DORKOS_POSTHOG_KEY: '' }],
    ['a missing host', { ...POSTHOG_ENV, DORKOS_POSTHOG_HOST: '' }],
    ['a host with a path', { ...POSTHOG_ENV, DORKOS_POSTHOG_HOST: 'https://x.test/capture' }],
    ['a host with credentials', { ...POSTHOG_ENV, DORKOS_POSTHOG_HOST: 'https://u:p@x.test' }],
    ['an unknown sink', { DORKOS_TELEMETRY_SINK: 'posthgo' }],
  ])('fails closed to nowhere, warning once, on %s', async (_label, environment) => {
    const { deliver, warn } = dispatch(environment);
    await deliver('events', [usageEvent]);
    await deliver('events', [usageEvent]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('warnings about where it goes', () => {
  it('sends to a plain http PostHog on another machine, warning once that it is unencrypted', async () => {
    const { deliver, warn } = dispatch({
      ...POSTHOG_ENV,
      DORKOS_POSTHOG_HOST: 'http://posthog.lan:8000',
    });
    await deliver('events', [usageEvent]);
    await deliver('events', [usageEvent]);
    expect(sent().map((request) => request.url)).toEqual([
      'http://posthog.lan:8000/batch/',
      'http://posthog.lan:8000/batch/',
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('unencrypted');
  });

  it('says nothing for plain http on this computer', async () => {
    for (const host of ['http://localhost:8000', 'http://127.0.0.1:8000', 'http://[::1]:8000']) {
      const { deliver, warn } = dispatch({ ...POSTHOG_ENV, DORKOS_POSTHOG_HOST: host });
      await deliver('events', [usageEvent]);
      expect(fetchMock, host).toHaveBeenCalledTimes(1);
      expect(warn, host).not.toHaveBeenCalled();
    }
  });

  it('checks the sink at boot, before any event, and stays quiet under a kill switch', () => {
    const warn = vi.fn();
    checkTelemetrySinkAtBoot(() => ({ DORKOS_TELEMETRY_SINK: 'posthog' }), warn);
    expect(warn).toHaveBeenCalledTimes(1);
    checkTelemetrySinkAtBoot(() => ({ DORKOS_TELEMETRY_SINK: 'posthog', DO_NOT_TRACK: '1' }), warn);
    checkTelemetrySinkAtBoot(() => ({}), warn);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('what is let out', () => {
  it.each(['DO_NOT_TRACK', 'DORKOS_TELEMETRY_DISABLED'])(
    '%s stops every kind, before consent is even read',
    async (killSwitch) => {
      const readConsent = vi.fn(() => true);
      const { deliver } = dispatch({ [killSwitch]: '1' }, { readConsent });
      await deliver('events', [usageEvent]);
      await deliver('heartbeat', [heartbeat]);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(readConsent).not.toHaveBeenCalled();
    }
  );

  it('asks each payload’s own channel, and drops what it says no to', async () => {
    const asked: TelemetryChannel[] = [];
    const { deliver } = dispatch(
      {},
      {
        readConsent: (channel) => {
          asked.push(channel);
          return channel === 'heartbeat';
        },
      }
    );
    await deliver('events', [usageEvent]);
    await deliver('heartbeat', [heartbeat]);
    expect(asked).toEqual(['usage', 'heartbeat']);
    expect(sent().map((request) => request.url)).toEqual([siteUrl('/api/telemetry/heartbeat')]);
  });

  it('sends nothing once a channel is turned off, without a restart', async () => {
    let on = true;
    const { deliver } = dispatch({}, { readConsent: () => on });
    await deliver('events', [usageEvent]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    on = false;
    await deliver('events', [usageEvent]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('answers each channel from its own live reader in the startup wiring', () => {
    const asked: string[] = [];
    const reader = (name: string) => () => {
      asked.push(name);
      return true;
    };
    const read = telemetryConsentReader({
      heartbeatOn: reader('heartbeatOn'),
      installOn: reader('installOn'),
      usageLive: reader('usageLive'),
      errorReportingOn: reader('errorReportingOn'),
      aiMetadataOn: reader('aiMetadataOn'),
    });
    for (const channel of [
      'install',
      'heartbeat',
      'usage',
      'errorReporting',
      'aiMetadata',
    ] as const)
      read(channel);
    expect(asked).toEqual([
      'installOn',
      'heartbeatOn',
      'usageLive',
      'errorReportingOn',
      'aiMetadataOn',
    ]);
  });

  it('counts a consent reader that throws, or none installed, as no', async () => {
    const throwing = dispatch(
      {},
      {
        readConsent: () => {
          throw new Error('config not ready');
        },
      }
    );
    await throwing.deliver('events', [usageEvent]);
    expect(fetchMock).not.toHaveBeenCalled();

    // No `readConsent` and no installed reader: the production default.
    fetchMock = vi.fn();
    const bare = createTelemetryDispatch({
      readEnv: () => ({}),
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await bare('events', [usageEvent]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('drops a payload with an unknown or content key, and sends the rest', async () => {
    const { deliver } = dispatch();
    const withPath = { ...usageEvent, properties: { runtime: 'codex', cwd: '/Users/kai/app' } };
    const withExtra = { ...usageEvent, prompt: 'hello' };
    await deliver('events', [withPath, withExtra, usageEvent]);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].body).toEqual({ events: [usageEvent] });
  });

  it('drops a name the registry does not list, such as feedback', async () => {
    const { deliver } = dispatch();
    const feedback = {
      event: 'feedback_submitted',
      properties: { message: 'the app is great', contact: 'kai@example.test' },
      distinctId: INSTANCE_ID,
      timestamp: NOW.toISOString(),
    };
    await deliver('events', [feedback]);
    // A heartbeat sent as an event belongs to another kind, and is dropped too.
    await deliver('events', [heartbeat]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('how a request goes', () => {
  it('refuses redirects, so a destination cannot pass a payload on', async () => {
    const { deliver } = dispatch(POSTHOG_ENV);
    fetchMock.mockResolvedValue(
      new Response(null, { status: 307, headers: { location: 'https://elsewhere.test/' } })
    );
    await deliver('events', [usageEvent]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sent()[0].init.redirect).toBe('manual');
  });

  it('gives up on a destination that does not answer in time', async () => {
    vi.useFakeTimers();
    const { deliver } = dispatch();
    let aborted = false;
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          })
        )
    );
    const delivery = deliver('events', [usageEvent]);
    await vi.advanceTimersByTimeAsync(TELEMETRY_SEND_TIMEOUT_MS);
    await expect(delivery).resolves.toBeUndefined();
    expect(aborted).toBe(true);
  });

  it('swallows a network failure', async () => {
    const { deliver } = dispatch();
    fetchMock.mockRejectedValue(new Error('network down'));
    await expect(deliver('heartbeat', [heartbeat])).resolves.toBeUndefined();
  });

  it('in debug mode prints each request, with the project key replaced, and sends nothing', async () => {
    const { deliver, writeDebug } = dispatch({ ...POSTHOG_ENV, DORKOS_TELEMETRY_DEBUG: '1' });
    await deliver('events', [usageEvent]);
    expect(fetchMock).not.toHaveBeenCalled();
    const printed = writeDebug.mock.calls.map(([text]) => text).join('');
    expect(printed).toContain('https://posthog.example.test/batch/');
    expect(printed).toContain('[redacted]');
    expect(printed).not.toContain('phc_made_up_project_key');
  });
});

describe('install facts on every enveloped event (DOR-5730)', () => {
  const facts = { installOs: 'linux', installChannel: 'docker' } as const;

  it('stamps this server’s OS and install kind on every enveloped event', async () => {
    const { deliver } = dispatch({}, { readInstallFacts: () => facts });
    await deliver('events', [usageEvent]);
    expect(sent()[0].body).toEqual({ events: [{ ...usageEvent, ...facts }] });
  });

  it('replaces a sender’s own values, so a relayed browser value never leaves', async () => {
    const { deliver } = dispatch({}, { readInstallFacts: () => facts });
    await deliver('events', [{ ...usageEvent, installOs: 'win32', installChannel: 'npm' }]);
    expect(sent()[0].body).toEqual({ events: [{ ...usageEvent, ...facts }] });
  });

  it('drops a sender’s values when no facts are installed', async () => {
    const { deliver } = dispatch({}, { readInstallFacts: () => null });
    await deliver('events', [{ ...usageEvent, installOs: 'win32', installChannel: 'npm' }]);
    expect(sent()[0].body).toEqual({ events: [usageEvent] });
  });

  it('forwards them to an operator’s PostHog as install_os and install_channel', async () => {
    const { deliver } = dispatch(POSTHOG_ENV, { readInstallFacts: () => facts });
    await deliver('events', [usageEvent]);
    const body = sent()[0].body as { batch: Array<{ properties: Record<string, unknown> }> };
    expect(body.batch[0].properties).toMatchObject({
      install_os: 'linux',
      install_channel: 'docker',
    });
    expect(body.batch[0].properties).not.toHaveProperty('installOs');
  });

  it('leaves the heartbeat alone: it has its own fixed shape', async () => {
    const { deliver } = dispatch({}, { readInstallFacts: () => facts });
    await deliver('heartbeat', [heartbeat]);
    expect(sent()[0].body).toEqual(heartbeat);
  });
});
