import { beforeEach, describe, expect, it } from 'vitest';
import { TELEMETRY_REGISTRY, isTelemetryIngestEventName } from '@dorkos/shared/telemetry-registry';

import { resetEventsTelemetryRateLimit } from '@/lib/telemetry/events-rate-limit';

import { POST } from '../route';
import { envelope, EXAMPLES } from './ingest-examples';

function post(events: unknown[]): Promise<Response> {
  return POST(
    new Request('https://dorkos.ai/api/telemetry/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events }),
    })
  );
}

beforeEach(() => {
  resetEventsTelemetryRateLimit();
});

describe('POST /api/telemetry/events takes exactly what the telemetry registry lists', () => {
  it('has an example for every registered event that rides this ingest', () => {
    const ingestNames = TELEMETRY_REGISTRY.filter((entry) =>
      isTelemetryIngestEventName(entry.name)
    ).map((entry) => entry.name);
    expect(Object.keys(EXAMPLES).sort()).toEqual([...ingestNames].sort());
  });

  it('drops the owner’s test event: only its Test button sends it, never to this ingest', async () => {
    const test = {
      ...EXAMPLES.instance_active,
      event: 'telemetry_destination_test',
      properties: {},
    };
    expect(await (await post([test])).json()).toEqual({ ok: true, accepted: 0 });
  });

  it.each(Object.entries(EXAMPLES))('accepts a valid %s', async (_name, example) => {
    const res = await post([example]);
    expect(await res.json()).toEqual({ ok: true, accepted: 1 });
  });

  it('refuses a registered event that carries a content key', async () => {
    const leaky = {
      ...EXAMPLES.session_created,
      properties: { runtime: 'codex', prompt: 'Draft the Q3 plan' },
    };
    expect(await (await post([leaky])).json()).toEqual({ ok: true, accepted: 0 });
  });

  // DOR-5005: a trace or span names a tool by kind only, and carries no PostHog content field.
  it.each([
    ['$ai_span', { $ai_span_name: 'Bash' }],
    ['$ai_span', { $ai_input_state: 'ls ~' }],
    ['$ai_span', { $ai_output_state: 'notes.txt' }],
    ['$ai_trace', { $ai_error: 'Connection timeout' }],
    ['$ai_trace', { $ai_trace_id: 'Fix the login page' }],
    ['$ai_trace', { $set: { plan: 'x' } }],
  ] as const)('refuses a %s carrying %o', async (name, extra) => {
    const example = EXAMPLES[name];
    const leaky = { ...example, properties: { ...example.properties, ...extra } };
    expect(await (await post([leaky])).json()).toEqual({ ok: true, accepted: 0 });
  });

  it('refuses the heartbeat and install payloads, which have their own routes', async () => {
    const res = await post([{ event: 'heartbeat_sent', properties: {}, ...envelope }]);
    expect(await res.json()).toEqual({ ok: true, accepted: 0 });
  });
});
