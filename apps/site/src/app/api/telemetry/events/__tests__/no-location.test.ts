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

const FEEDBACK = {
  event: 'feedback_submitted',
  properties: { kind: 'bug', message: 'The sidebar flickers.', surface: 'site' },
  distinctId: 'ph_visitor_abc123',
  timestamp: '2026-12-15T12:00:00.000Z',
};

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
  resetEventsTelemetryRateLimit();
});

afterEach(() => {
  fetchSpy.mockRestore();
});

/** POST one event; return the properties of the one event forwarded to PostHog. */
async function forwardedProperties(event: unknown): Promise<Record<string, unknown>> {
  await POST(
    new Request('https://dorkos.ai/api/telemetry/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7' },
      body: JSON.stringify({ events: [event] }),
    })
  );
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  const raw = String((fetchSpy.mock.calls[0][1] as RequestInit).body);
  expect(raw).not.toContain('203.0.113.7');
  const body = JSON.parse(raw) as {
    batch: Array<{ properties: Record<string, unknown> }>;
  };
  return body.batch[0].properties;
}

describe('the ingest forwards no location', () => {
  it('sends a usage event with no address and the location lookup off', async () => {
    const properties = await forwardedProperties(EXAMPLES.message_sent);
    expect(properties.$ip).toBeNull();
    expect(properties.$geoip_disable).toBe(true);
  });

  it('sends feedback with no address and the location lookup off', async () => {
    const properties = await forwardedProperties(FEEDBACK);
    expect(properties.$ip).toBeNull();
    expect(properties.$geoip_disable).toBe(true);
  });
});
