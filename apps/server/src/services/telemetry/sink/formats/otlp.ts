/**
 * The OTLP wire format: OpenTelemetry logs over HTTP, as JSON (DOR-5000).
 *
 * Hand-encoded on purpose, with no OpenTelemetry SDK: the server's tracing
 * (`services/telemetry/otel.ts`) is a different thing with its own switch, and
 * usage data must not ride its exporter. One request carries every payload,
 * one log record each, to `<endpoint>/v1/logs` as an OTLP/HTTP JSON
 * `ExportLogsServiceRequest`:
 *
 * - the resource names `service.name: dorkos-server`;
 * - each record's body is the event name, its time the event's own timestamp
 *   (the send time for the heartbeat and installs, which carry none), and its
 *   attributes the event's properties, flattened one level per key, with
 *   `event.name`, `distinct_id` and `dorkos.version` beside them.
 *
 * Header values (an API key, usually) travel in headers only. Debug output
 * names the headers and replaces every value.
 *
 * @module services/telemetry/sink/formats/otlp
 */
import type { OtlpDestination } from '../destinations.js';
import { toPosthogEvent } from './posthog.js';
import {
  JSON_HEADERS,
  type CheckedTelemetry,
  type EncodedTelemetryRequest,
} from '../telemetry-kinds.js';

/** One OTLP `AnyValue`. */
type AnyValue =
  | { stringValue: string }
  | { boolValue: boolean }
  | { intValue: string }
  | { doubleValue: number }
  | { arrayValue: { values: AnyValue[] } }
  | { kvlistValue: { values: KeyValue[] } };

/** One OTLP attribute. */
interface KeyValue {
  key: string;
  value: AnyValue;
}

/** A JSON value as an OTLP `AnyValue`; `null` and anything else become an empty string. */
function anyValue(value: unknown): AnyValue {
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(anyValue) } };
  if (value !== null && typeof value === 'object') {
    return { kvlistValue: { values: attributes(value as Record<string, unknown>) } };
  }
  return { stringValue: '' };
}

/** An object's keys as OTLP attributes. */
function attributes(record: Readonly<Record<string, unknown>>): KeyValue[] {
  return Object.entries(record).map(([key, value]) => ({ key, value: anyValue(value) }));
}

/** An ISO time as OTLP's nanoseconds since the epoch, a decimal string. */
function unixNano(iso: string): string {
  return `${BigInt(Date.parse(iso)) * 1_000_000n}`;
}

/**
 * The one request that carries `items` to an owner's OTLP logs endpoint.
 *
 * @param destination - The endpoint and its resolved headers.
 * @param items - Payloads that passed their registry check and consent.
 * @param now - The send time.
 */
export function encodeOtlpRequests(
  destination: OtlpDestination,
  items: readonly CheckedTelemetry[],
  now: Date
): EncodedTelemetryRequest[] {
  const observed = unixNano(now.toISOString());
  const logRecords = items.map((item) => {
    // The PostHog mapping already names each event, its id and its time the same way.
    const event = toPosthogEvent(item, now);
    const { $lib: _lib, $geoip_disable: _geo, dorkos_version, ...properties } = event.properties;
    return {
      timeUnixNano: unixNano(event.timestamp),
      observedTimeUnixNano: observed,
      severityNumber: 9,
      severityText: 'INFO',
      body: { stringValue: event.event },
      attributes: attributes({
        'event.name': event.event,
        distinct_id: event.distinct_id,
        'dorkos.version': dorkos_version,
        ...properties,
      }),
    };
  });
  const body = {
    resourceLogs: [
      {
        resource: { attributes: attributes({ 'service.name': 'dorkos-server' }) },
        scopeLogs: [{ scope: { name: 'dorkos.telemetry' }, logRecords }],
      },
    ],
  };
  const printableHeaders = Object.fromEntries(
    Object.keys(destination.headers).map((name) => [name, '[redacted]'])
  );
  return [
    {
      url: `${destination.endpoint}/v1/logs`,
      headers: { ...destination.headers, ...JSON_HEADERS },
      body: JSON.stringify(body),
      printable: JSON.stringify({ headers: printableHeaders, ...body }, null, 2),
    },
  ];
}
