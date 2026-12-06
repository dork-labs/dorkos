/**
 * The DorkOS wire format: what dorkos.ai's own ingest accepts (DOR-5000).
 *
 * Unchanged from before the sink existed. The heartbeat and each install event
 * are posted one per request; enveloped events go as one `{ events: [...] }`
 * batch. The ingest paths live here and nowhere else in the server, so the
 * outbound census can follow them from the one file that sends.
 *
 * @module services/telemetry/sink/formats/dorkos
 */
import { siteUrl } from '@dorkos/shared/links';

import {
  JSON_HEADERS,
  type CheckedTelemetry,
  type EncodedTelemetryRequest,
  type TelemetryKind,
} from '../telemetry-kinds.js';

/** Where each kind goes on dorkos.ai. */
const DORKOS_INGEST_PATHS: Readonly<Record<TelemetryKind, string>> = {
  heartbeat: '/api/telemetry/heartbeat',
  install: '/api/telemetry/install',
  events: '/api/telemetry/events',
};

/**
 * The requests that carry `items` to dorkos.ai.
 *
 * @param kind - Which ingest they go to.
 * @param items - Payloads that passed their registry check and consent.
 */
export function encodeDorkosRequests(
  kind: TelemetryKind,
  items: readonly CheckedTelemetry[]
): EncodedTelemetryRequest[] {
  const url = siteUrl(DORKOS_INGEST_PATHS[kind]);
  const request = (value: unknown): EncodedTelemetryRequest => {
    const body = JSON.stringify(value);
    return { url, headers: JSON_HEADERS, body, printable: JSON.stringify(value, null, 2) };
  };
  if (kind === 'events') return [request({ events: items.map((item) => item.payload) })];
  return items.map((item) => request(item.payload));
}
