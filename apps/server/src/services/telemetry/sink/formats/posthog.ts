/**
 * The PostHog wire format: PostHog's HTTP `/batch/` capture API, spoken
 * directly with no vendor SDK (DOR-5000).
 *
 * Mirrors what dorkos.ai's own ingest forwards to PostHog
 * (`apps/site/src/app/api/telemetry/events/route.ts`), so an operator's own
 * project sees the same events, names and properties DorkOS sees:
 *
 * - an enveloped event keeps its `event` and `properties`; `distinctId`
 *   becomes `distinct_id`, `dorkosVersion` the `dorkos_version` property, and
 *   `installOs`/`installChannel` the `install_os`/`install_channel` ones;
 * - the heartbeat becomes a `heartbeat_sent` event keyed by its anonymous
 *   `instanceId`, and an install a `package_installed` event keyed by its
 *   anonymous `installId`. Both are marked `$process_person_profile: false`,
 *   so PostHog builds no person from them;
 * - every event carries `$geoip_disable: true`, so PostHog never looks up a
 *   location from this server's IP address, which dorkos.ai's own forward
 *   never exposed either.
 *
 * The project key travels in the body, as `/batch/` requires. Debug output
 * replaces it.
 *
 * @module services/telemetry/sink/formats/posthog
 */
import { installEnvelopeProperties } from '@dorkos/shared/telemetry-envelope';

import type { PosthogDestination } from '../destinations.js';
import {
  JSON_HEADERS,
  type CheckedTelemetry,
  type EncodedTelemetryRequest,
} from '../telemetry-kinds.js';

/**
 * The `$lib` every event carries, so the operator can tell server events from others.
 *
 * @internal Exported for testing.
 */
export const POSTHOG_LIB = 'dorkos-server';

/** One event in a `/batch/` request. */
export interface PosthogBatchEvent {
  event: string;
  distinct_id: string;
  timestamp: string;
  properties: Record<string, unknown>;
}

/**
 * The PostHog event for one checked payload.
 *
 * @param item - A payload that passed its registry check.
 * @param now - The send time, the timestamp of payloads that carry none.
 */
export function toPosthogEvent(item: CheckedTelemetry, now: Date): PosthogBatchEvent {
  switch (item.name) {
    case 'heartbeat_sent': {
      const { instanceId, dorkosVersion, ...rest } = item.payload;
      return {
        event: 'heartbeat_sent',
        distinct_id: instanceId,
        timestamp: now.toISOString(),
        properties: {
          ...rest,
          dorkos_version: dorkosVersion,
          $process_person_profile: false,
          $lib: POSTHOG_LIB,
          $geoip_disable: true,
        },
      };
    }
    case 'package_installed': {
      const { installId, dorkosVersion, ...rest } = item.payload;
      return {
        event: 'package_installed',
        distinct_id: installId,
        timestamp: now.toISOString(),
        properties: {
          ...rest,
          dorkos_version: dorkosVersion,
          $process_person_profile: false,
          $lib: POSTHOG_LIB,
          $geoip_disable: true,
        },
      };
    }
    default: {
      const { event, distinctId, timestamp, dorkosVersion, properties } = item.payload;
      return {
        event,
        distinct_id: distinctId,
        timestamp,
        properties: {
          ...properties,
          dorkos_version: dorkosVersion,
          ...installEnvelopeProperties(item.payload),
          $lib: POSTHOG_LIB,
          $geoip_disable: true,
        },
      };
    }
  }
}

/**
 * The one `/batch/` request that carries `items` to an operator's PostHog.
 *
 * @param destination - The PostHog host and project key.
 * @param items - Payloads that passed their registry check and consent.
 * @param now - The send time.
 */
export function encodePosthogRequests(
  destination: PosthogDestination,
  items: readonly CheckedTelemetry[],
  now: Date
): EncodedTelemetryRequest[] {
  const batch = items.map((item) => toPosthogEvent(item, now));
  const body = { api_key: destination.key, historical_migration: false, batch };
  return [
    {
      url: `${destination.host}/batch/`,
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
      printable: JSON.stringify({ ...body, api_key: '[redacted]' }, null, 2),
    },
  ];
}
