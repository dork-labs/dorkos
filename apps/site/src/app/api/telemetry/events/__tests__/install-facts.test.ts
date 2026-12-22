import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetEventsTelemetryRateLimit } from '@/lib/telemetry/events-rate-limit';

import { EXAMPLES } from './ingest-examples';

// `@/env` reads the PostHog key when it is first imported, so set it first
// and import the route after.
let POST: (request: Request) => Promise<Response>;
beforeAll(async () => {
  vi.stubEnv('POSTHOG_PROJECT_KEY', 'phc_test_key');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://us.i.posthog.com');
  ({ POST } = await import('../route'));
});

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
  resetEventsTelemetryRateLimit();
});

afterEach(() => {
  fetchSpy.mockRestore();
});

/** POST one event; return how many the ingest accepted. */
async function accepted(event: unknown): Promise<number> {
  const res = await POST(
    new Request('https://dorkos.ai/api/telemetry/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events: [event] }),
    })
  );
  return ((await res.json()) as { accepted: number }).accepted;
}

/** The properties of the one event forwarded to PostHog. */
function forwardedProperties(): Record<string, unknown> {
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  const body = JSON.parse(String((fetchSpy.mock.calls[0][1] as RequestInit).body)) as {
    batch: Array<{ properties: Record<string, unknown> }>;
  };
  return body.batch[0].properties;
}

const FACTS = { installOs: 'linux', installChannel: 'docker' } as const;

/** Values no install fact may take: casing, padding, arrays, numbers, unknowns, null. */
const BAD_OS = ['Darwin', ' linux', 'linux ', ['darwin'], 1, 'freebsd', '', null];
const BAD_CHANNEL = ['NPM', ' npm', ['npm'], 0, 'brew', '', null];

describe('every app event may say which OS and kind of install sent it (DOR-5730)', () => {
  it.each(Object.entries(EXAMPLES))(
    'forwards %s with install_os and install_channel',
    async (_name, example) => {
      expect(await accepted({ ...example, ...FACTS })).toBe(1);
      const properties = forwardedProperties();
      expect(properties.install_os).toBe('linux');
      expect(properties.install_channel).toBe('docker');
    }
  );

  it.each(Object.entries(EXAMPLES))(
    'still accepts %s from an older install that sends neither',
    async (_name, example) => {
      expect(await accepted(example)).toBe(1);
      const properties = forwardedProperties();
      expect(properties).not.toHaveProperty('install_os');
      expect(properties).not.toHaveProperty('install_channel');
    }
  );

  it.each(Object.entries(EXAMPLES))(
    'refuses %s with an OS off the list',
    async (_name, example) => {
      for (const installOs of BAD_OS) {
        expect(await accepted({ ...example, ...FACTS, installOs })).toBe(0);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    }
  );

  it.each(Object.entries(EXAMPLES))(
    'refuses %s with an install kind off the list',
    async (_name, example) => {
      for (const installChannel of BAD_CHANNEL) {
        expect(await accepted({ ...example, ...FACTS, installChannel })).toBe(0);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    }
  );

  it.each(Object.entries(EXAMPLES))(
    'still refuses %s with an unknown envelope key',
    async (_name, example) => {
      expect(await accepted({ ...example, ...FACTS, installArch: 'arm64' })).toBe(0);
    }
  );

  it("keeps an event's own channel and os apart from the install facts", async () => {
    // app_updated names its own `channel`; $exception its own `os` (os-arch).
    expect(await accepted({ ...EXAMPLES.app_updated, installChannel: 'npm' })).toBe(1);
    const updated = forwardedProperties();
    expect(updated.channel).toBe('desktop');
    expect(updated.install_channel).toBe('npm');

    fetchSpy.mockClear();
    expect(await accepted({ ...EXAMPLES.$exception, installOs: 'win32' })).toBe(1);
    const crash = forwardedProperties();
    expect(crash.os).toBe(EXAMPLES.$exception.properties.os);
    expect(crash.install_os).toBe('win32');
  });

  it('never forwards the envelope field names themselves', async () => {
    expect(await accepted({ ...EXAMPLES.message_sent, ...FACTS })).toBe(1);
    const properties = forwardedProperties();
    expect(properties).not.toHaveProperty('installOs');
    expect(properties).not.toHaveProperty('installChannel');
  });
});
