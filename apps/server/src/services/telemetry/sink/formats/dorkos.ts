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
 * The requests that carry `items` to dorkos.ai, or to an owner's own
 * DorkOS-format ingest at the same paths under its base address.
 *
 * @param kind - Which ingest they go to.
 * @param items - Payloads that passed their registry check and consent.
 * @param baseUrl - An owner's ingest (no trailing slash); dorkos.ai when absent.
 */
export function encodeDorkosRequests(
  kind: TelemetryKind,
  items: readonly CheckedTelemetry[],
  baseUrl?: string
): EncodedTelemetryRequest[] {
  const path = DORKOS_INGEST_PATHS[kind];
  const url = baseUrl === undefined ? siteUrl(path) : `${baseUrl}${path}`;
  const request = (value: unknown): EncodedTelemetryRequest => {
    const body = JSON.stringify(value);
    return { url, headers: JSON_HEADERS, body, printable: JSON.stringify(value, null, 2) };
  };
  if (kind === 'events') return [request({ events: items.map((item) => item.payload) })];
  return items.map((item) => request(item.payload));
}
