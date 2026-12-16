/**
 * The owner's Test button (DOR-5000): one synthetic event to one destination,
 * through the real encoder, answering with whether it arrived and never with
 * what the destination said. The edges are fakes: `fetch`, the clock, the
 * credential store and config.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TelemetryDestinationsConfigSchema,
  type TelemetryDestinationsConfig,
} from '@dorkos/shared/telemetry-destinations';

import type { CredentialStore } from '../../../core/credential-provider.js';
import { TelemetryDestinationStore } from '../destination-store.js';
import {
  DESTINATION_TEST_TIMEOUT_MS,
  DestinationTestLimiter,
  sendDestinationTest,
} from '../destination-test.js';

const ID = '2f0b7d4e-5a61-4c3b-9e8f-1d2c3b4a5e6f';

/** A store with one PostHog destination, and a test runner over a fake `fetch`. */
async function fixture(response: () => Promise<Response>) {
  let config: TelemetryDestinationsConfig = { alsoSendToDorkos: true, list: [] };
  const held = new Map<string, string>();
  const secrets: CredentialStore = {
    put: async (name, secret) => (held.set(name, secret), `file:${name}`),
    get: async (name) => held.get(name) ?? null,
    delete: async (name) => void held.delete(name),
  };
  const store = new TelemetryDestinationStore({
    read: () => config,
    write: (value) => void (config = TelemetryDestinationsConfigSchema.parse(value)),
    secrets,
    hub: () => false,
  });
  const { id } = await store.add({
    format: 'posthog',
    host: 'https://posthog.example.test',
    projectKey: 'phc_made_up_project_key',
  });
  const fetchMock = vi.fn((_url: string, _init: RequestInit) => response());
  const run = () =>
    sendDestinationTest(
      {
        store,
        instanceId: async () => ID,
        dorkosVersion: '1.2.3',
        hub: () => false,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
      id
    );
  return { store, id, held, fetchMock, run };
}

afterEach(() => vi.useRealTimers());

describe('a test send', () => {
  it('sends one empty test event to that destination only, and reports status and time', async () => {
    const { fetchMock, run } = await fixture(async () => new Response('ok', { status: 200 }));
    const result = await run();
    expect(result).toEqual({ ok: true, status: 200, latencyMs: expect.any(Number) });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://posthog.example.test/batch/');
    expect(init.redirect).toBe('manual');
    const body = JSON.parse(init.body as string);
    expect(body.batch).toEqual([
      expect.objectContaining({
        event: 'telemetry_destination_test',
        distinct_id: ID,
        properties: expect.not.objectContaining({ runtime: expect.anything() }),
      }),
    ]);
  });

  it('never echoes what the destination answered', async () => {
    const echo = 'secret-from-the-destination';
    const { run } = await fixture(
      async () => new Response(echo, { status: 500, headers: { 'x-leak': echo } })
    );
    const result = await run();
    expect(result).toMatchObject({ ok: false, status: 500, reason: 'http-status' });
    expect(JSON.stringify(result)).not.toContain(echo);
  });

  it('reports a redirect, and never follows it', async () => {
    const { fetchMock, run } = await fixture(
      async () =>
        new Response(null, { status: 302, headers: { location: 'https://elsewhere.test' } })
    );
    expect(await run()).toMatchObject({ ok: false, status: 302, reason: 'redirect' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![1].redirect).toBe('manual');
  });

  it('gives up after 5 seconds', async () => {
    vi.useFakeTimers();
    const { fetchMock, run } = await fixture(() => new Promise<Response>(() => undefined));
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        )
    );
    const pending = run();
    await vi.advanceTimersByTimeAsync(DESTINATION_TEST_TIMEOUT_MS);
    expect(await pending).toMatchObject({ ok: false, reason: 'timeout' });
  });

  it('says so, and sends nothing, when the key cannot be read', async () => {
    const { held, fetchMock, run } = await fixture(async () => new Response(null));
    held.clear();
    expect(await run()).toEqual({ ok: false, latencyMs: 0, reason: 'secret' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the test rate', () => {
  it('allows one test per destination every 5 seconds, and ten a minute in all', () => {
    const limiter = new DestinationTestLimiter();
    expect(limiter.allow('td_a', 0)).toBe(true);
    expect(limiter.allow('td_a', 4_999)).toBe(false);
    expect(limiter.allow('td_a', 5_000)).toBe(true);
    for (let i = 0; i < 8; i += 1) expect(limiter.allow(`td_${i}`, 6_000)).toBe(true);
    expect(limiter.allow('td_z', 6_000)).toBe(false);
    expect(limiter.allow('td_z', 61_000)).toBe(true);
  });
});
