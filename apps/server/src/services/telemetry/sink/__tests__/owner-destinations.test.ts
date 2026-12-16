/**
 * The dispatcher with an owner's own destinations (DOR-5000): dorkos.ai as the
 * built-in one only while the owner keeps it and no env sink decides, every
 * owner destination in its own format, OTLP stopped by `OTEL_SDK_DISABLED`,
 * and a store that cannot be read failing closed. Plus the OTLP logs body.
 * The edges are fakes: `fetch`, the clock and the env.
 */
import { describe, expect, it, vi } from 'vitest';
import { siteUrl } from '@dorkos/shared/links';

import type { ConfiguredDestinations, OtlpDestination } from '../destinations.js';
import { encodeOtlpRequests } from '../formats/otlp.js';
import { createTelemetryDispatch } from '../telemetry-dispatch.js';

const ID = '2f0b7d4e-5a61-4c3b-9e8f-1d2c3b4a5e6f';
const NOW = new Date('2026-12-06T10:00:00.000Z');
const EVENT = {
  event: 'session_created' as const,
  properties: { runtime: 'codex' as const, $process_person_profile: false as const },
  distinctId: ID,
  timestamp: '2026-12-06T09:59:00.000Z',
  dorkosVersion: '1.2.3',
};
const OTLP: OtlpDestination = {
  id: 'td_00000002',
  format: 'otlp',
  endpoint: 'https://otel.example.test/i',
  headers: { Authorization: 'Bearer made-up-token' },
};

/** Deliver one usage event (or `sends` of them) with these destinations; the URLs fetched. */
async function urlsFor(
  configured: ConfiguredDestinations | (() => Promise<ConfiguredDestinations>),
  environment: Record<string, string> = {},
  { now = NOW, warnings = [], sends = 1 }: { now?: Date; warnings?: string[]; sends?: number } = {}
): Promise<string[]> {
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
  const deliver = createTelemetryDispatch({
    readEnv: () => environment,
    readConsent: () => true,
    readDestinations: typeof configured === 'function' ? configured : async () => configured,
    fetchImpl: fetchMock as unknown as typeof fetch,
    now: () => now,
    warn: (message) => warnings.push(message),
  });
  for (let sent = 0; sent < sends; sent += 1) await deliver('events', [EVENT]);
  return fetchMock.mock.calls.map(([url]) => url as string);
}

describe('where telemetry goes with owner destinations', () => {
  it('sends to dorkos.ai only while the owner keeps it, and to each owner destination', async () => {
    const own = {
      id: 'td_00000001',
      format: 'dorkos',
      baseUrl: 'https://ingest.example.test',
    } as const;
    expect(await urlsFor({ alsoSendToDorkos: true, list: [own, OTLP] })).toEqual([
      siteUrl('/api/telemetry/events'),
      'https://ingest.example.test/api/telemetry/events',
      'https://otel.example.test/i/v1/logs',
    ]);
    expect(await urlsFor({ alsoSendToDorkos: false, list: [own] })).toEqual([
      'https://ingest.example.test/api/telemetry/events',
    ]);
  });

  it('lets the env sink decide the built-in destination, whatever the owner chose', async () => {
    expect(
      await urlsFor({ alsoSendToDorkos: false, list: [] }, { DORKOS_TELEMETRY_SINK: 'dorkos' })
    ).toEqual([siteUrl('/api/telemetry/events')]);
    // `none` removes only the built-in destination: the owner's own still receive.
    expect(
      await urlsFor({ alsoSendToDorkos: true, list: [OTLP] }, { DORKOS_TELEMETRY_SINK: 'none' })
    ).toEqual(['https://otel.example.test/i/v1/logs']);
  });

  it('stops OTLP destinations under OTEL_SDK_DISABLED, and everything under the kill switch', async () => {
    expect(
      await urlsFor({ alsoSendToDorkos: false, list: [OTLP] }, { OTEL_SDK_DISABLED: 'true' })
    ).toEqual([]);
    expect(await urlsFor({ alsoSendToDorkos: true, list: [OTLP] }, { DO_NOT_TRACK: '1' })).toEqual(
      []
    );
  });

  it('drops only the destination that cannot encode a send', async () => {
    const own = { id: 'td_00000001', format: 'dorkos', baseUrl: 'https://a.test' } as const;
    // An unreadable clock breaks the OTLP body, which needs the send time; the others go.
    const warnings: string[] = [];
    const sent = await urlsFor(
      { alsoSendToDorkos: true, list: [OTLP, own] },
      {},
      { now: new Date(Number.NaN), warnings, sends: 2 }
    );
    expect(sent).toEqual([
      siteUrl('/api/telemetry/events'),
      'https://a.test/api/telemetry/events',
      siteUrl('/api/telemetry/events'),
      'https://a.test/api/telemetry/events',
    ]);
    // Said once for two sends, naming the destination by id only.
    expect(warnings).toEqual([expect.stringContaining(OTLP.id)]);
  });

  it('fails closed when the owner’s destinations cannot be read', async () => {
    const unreadable = async (): Promise<ConfiguredDestinations> => {
      throw new Error('config not ready');
    };
    expect(await urlsFor(unreadable)).toEqual([]);
  });
});

describe('the OTLP logs body', () => {
  it('carries one log record per event, attributes flattened, and the key only in headers', () => {
    const [request] = encodeOtlpRequests(OTLP, [{ name: 'session_created', payload: EVENT }], NOW);
    expect(request!.url).toBe('https://otel.example.test/i/v1/logs');
    expect(request!.headers).toMatchObject({
      Authorization: 'Bearer made-up-token',
      'content-type': 'application/json',
    });
    expect(JSON.parse(request!.body)).toEqual({
      resourceLogs: [
        {
          resource: {
            attributes: [{ key: 'service.name', value: { stringValue: 'dorkos-server' } }],
          },
          scopeLogs: [
            {
              scope: { name: 'dorkos.telemetry' },
              logRecords: [
                {
                  timeUnixNano: `${Date.parse(EVENT.timestamp)}000000`,
                  observedTimeUnixNano: `${NOW.getTime()}000000`,
                  severityNumber: 9,
                  severityText: 'INFO',
                  body: { stringValue: 'session_created' },
                  attributes: [
                    { key: 'event.name', value: { stringValue: 'session_created' } },
                    { key: 'distinct_id', value: { stringValue: ID } },
                    { key: 'dorkos.version', value: { stringValue: '1.2.3' } },
                    { key: 'runtime', value: { stringValue: 'codex' } },
                    { key: '$process_person_profile', value: { boolValue: false } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    expect(request!.body).not.toContain('made-up-token');
    expect(request!.printable).not.toContain('made-up-token');
  });
});
