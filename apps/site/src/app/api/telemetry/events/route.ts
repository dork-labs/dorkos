/**
 * `POST /api/telemetry/events` — the owned ingest for anonymous, curated app
 * usage events (DOR-315, ADR 260713-143958 Phase 3 — "one owned ingest,
 * event-stream-first").
 *
 * Runs as a Vercel Edge Function, mirroring the install/heartbeat telemetry
 * routes. Unlike those, there is **no Neon table**: Neon stays system-of-record
 * only for install + heartbeat sinks. Usage events fan out server-side to
 * PostHog's `/batch/` endpoint and nowhere else, so the PostHog project key
 * lives only in site env and no client surface embeds a vendor SDK.
 *
 * Ingest posture (differs from install/heartbeat on purpose):
 *   - **Always 200, graceful degrade.** This is a fire-and-forget event stream;
 *     the app must never learn about backend health or retry. Malformed JSON, a
 *     non-batch body, and per-event validation failures all still return
 *     `200 { ok: true, accepted }` — invalid events are dropped, valid ones
 *     accepted (partial-batch acceptance). The single exception is the per-IP
 *     throttle (DOR-1586), which answers `429` with a `Retry-After`. That is a
 *     fact about the caller's own rate, not about the backend, so the contract
 *     holds; the reporters drop a failed batch rather than re-queueing it, so a
 *     `429` starts no retry storm either.
 *   - **Per-event allowlist validation.** Each event is validated against its
 *     entry in the telemetry registry (`@dorkos/shared/telemetry-registry`,
 *     DOR-5001): the very schema the app's sender checks before sending.
 *     Those schemas are strict at every level, so an event carrying an
 *     unknown key or a content key (a path, a prompt, an email) is refused:
 *     dropped, counted out of `accepted`, and never forwarded. Feedback is not
 *     telemetry and keeps its own schema (`@dorkos/shared/telemetry-events`).
 *   - **Accept-and-drop when unconfigured.** With `POSTHOG_PROJECT_KEY` unset,
 *     valid events are accepted and simply not forwarded (zero errors, zero
 *     PostHog requests).
 *
 * Privacy contract: no request header — IP, cookies, user agent — is ever
 * stored, logged, or forwarded to PostHog, and every forwarded event carries
 * `$ip: null` and `$geoip_disable: true`, so PostHog never receives the
 * sender's address and its location lookup is off. The one header read is the client IP,
 * taken by the throttle into a process-local counter holding nothing but a count
 * and a timestamp. `distinct_id` is the payload's own `distinctId` (the app's anonymous
 * per-install `instanceId`), never a user id. No event here ever creates an
 * alias or a person link: the install ref on `first_run_completed` is a plain
 * property, joined to the site's `hero_install_copy` in queries. The one person
 * property write is `workspace_snapshot`'s `$set` (DOR-5072): the ingest accepts
 * only the snapshot's own bucket values on a person, and forwards a `$set` it
 * rebuilt from them, never the one it received. A linked install's usage events
 * may carry `$groups: { install: <distinctId> }`, and its `$groupidentify`
 * carries only enum and version facts, forwarded as a `$group_set` rebuilt
 * here (DOR-5009); no space or org id is ever accepted. Public payload docs:
 * https://dorkos.ai/telemetry
 *
 * @module app/api/telemetry/events
 */

import {
  FeedbackEventSchema,
  TELEMETRY_EVENT_BATCH_MAX,
  type FeedbackEvent,
} from '@dorkos/shared/telemetry-events';
import {
  isTelemetryIngestEventName,
  parseTelemetryPayload,
  type TelemetryIngestEventName,
  type TelemetryWirePayloads,
} from '@dorkos/shared/telemetry-registry';
import { installEnvelopeProperties } from '@dorkos/shared/telemetry-envelope';
import { GROUP_IDENTIFY_EVENT, installGroupSet } from '@dorkos/shared/telemetry-group-identify';
import { workspaceSnapshotPersonSet } from '@dorkos/shared/telemetry-snapshot';

import { env } from '@/env';
import { consumeEventsTelemetryQuota } from '@/lib/telemetry/events-rate-limit';

export const runtime = 'edge';

/**
 * Any registered event this ingest accepts (a usage event, a `$exception`
 * crash, an `$ai_generation` summary). All ride {@link forwardToPostHog},
 * which spreads `properties` through unchanged.
 */
type AcceptedEvent = TelemetryWirePayloads[TelemetryIngestEventName];

/**
 * Handle a usage-event batch POST. Always returns `200 { ok: true, accepted }`
 * — this is a fire-and-forget event stream and the app must never retry.
 */
export async function POST(request: Request): Promise<Response> {
  // The one carve-out from always-200, charged before the body is read. A
  // `429` says something about the caller's rate, never about backend health,
  // so it does not break the "never learn about the backend" contract above.
  const quota = consumeEventsTelemetryQuota(request);
  if (!quota.allowed) {
    return Response.json(
      { error: 'Too many requests. Retry after the number of seconds in the Retry-After header.' },
      { status: 429, headers: { 'retry-after': String(quota.retryAfterSeconds) } }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    // Malformed JSON is a dropped batch, not a client error to retry.
    return Response.json({ ok: true, accepted: 0 });
  }

  // Honeypot (DOR-317): the feedback forms include a hidden `website` field no
  // human fills in. A non-empty value is a bot — accept (still 200, so it learns
  // nothing) but drop the whole batch without forwarding anything.
  if (
    body != null &&
    typeof body === 'object' &&
    typeof (body as { website?: unknown }).website === 'string' &&
    (body as { website: string }).website.trim() !== ''
  ) {
    return Response.json({ ok: true, accepted: 0 });
  }

  // Accept a `{ events: [...] }` batch; anything else drops with zero accepted.
  const rawEvents =
    body != null && typeof body === 'object' && Array.isArray((body as { events?: unknown }).events)
      ? (body as { events: unknown[] }).events
      : [];

  // Each event is validated on its own, so a mixed batch is fine. An event
  // whose `event` names a registered telemetry event is checked against that
  // registry entry's schema (DOR-5001); anything else may only be feedback
  // (user-volunteered, the only free text; DOR-317). Anything matching neither
  // is silently dropped (allowlist rejection), never persisted.
  const valid: AcceptedEvent[] = [];
  const validFeedback: FeedbackEvent[] = [];
  for (const raw of rawEvents.slice(0, TELEMETRY_EVENT_BATCH_MAX)) {
    const name = raw != null && typeof raw === 'object' ? (raw as { event?: unknown }).event : null;
    if (isTelemetryIngestEventName(name)) {
      // Forward what the schema parsed, never the raw body.
      const parsed = parseTelemetryPayload(name, raw);
      if (parsed) valid.push(withRebuiltPersonSet(parsed));
      continue;
    }
    const feedback = FeedbackEventSchema.safeParse(raw);
    if (feedback.success) validFeedback.push(feedback.data);
  }

  if (valid.length > 0) {
    await forwardToPostHog(valid);
  }
  if (validFeedback.length > 0) {
    await forwardFeedbackToPostHog(validFeedback);
  }

  return Response.json({ ok: true, accepted: valid.length + validFeedback.length });
}

/**
 * A `workspace_snapshot` with a `$set` leaves with a `$set` built here from the
 * event's own checked fields, never the one it arrived with. The registry
 * schema has already refused a `$set` with any other key, any other value, or
 * beside `$process_person_profile`. A `$groupidentify` leaves with a
 * `$group_set` rebuilt the same way (DOR-5009). Every other event passes
 * through as parsed.
 */
function withRebuiltPersonSet(event: AcceptedEvent): AcceptedEvent {
  if (event.event === GROUP_IDENTIFY_EVENT) {
    return {
      ...event,
      properties: { ...event.properties, $group_set: installGroupSet(event.properties.$group_set) },
    };
  }
  if (event.event !== 'workspace_snapshot' || event.properties.$set === undefined) return event;
  return {
    ...event,
    properties: { ...event.properties, $set: workspaceSnapshotPersonSet(event.properties) },
  };
}

/**
 * Set last on every forwarded event, so nothing in a payload can undo it:
 * `$ip: null` sends no address and `$geoip_disable` turns PostHog's location
 * lookup off (as `lib/telemetry/download-count.ts` does).
 */
const NO_LOCATION = { $ip: null, $geoip_disable: true } as const;

/**
 * Fan valid events out to PostHog's `/batch/` endpoint, server-side. No-op when
 * `POSTHOG_PROJECT_KEY` is unset (accept-and-drop). Errors are swallowed and
 * logged so a PostHog hiccup never turns into a non-200 the app might retry on.
 *
 * `distinct_id` is the event's own anonymous `distinctId`; the DorkOS version
 * rides in `properties` as `dorkos_version`, and the envelope's install facts
 * as `install_os` and `install_channel` (DOR-5730). A `$exception` event carries its
 * PostHog Error Tracking fields (`$exception_list`, …) in `properties`, which
 * spread through unchanged — PostHog groups it into an Issue server-side.
 */
async function forwardToPostHog(events: AcceptedEvent[]): Promise<void> {
  const apiKey = env.POSTHOG_PROJECT_KEY;
  if (!apiKey) return; // Unconfigured deploy: accept, forward nothing.

  // `NEXT_PUBLIC_POSTHOG_HOST` is the region-specific ingest host
  // (`https://us.i.posthog.com` | `https://eu.i.posthog.com`); the batch capture
  // endpoint is `<host>/batch/`.
  const url = `${env.NEXT_PUBLIC_POSTHOG_HOST.replace(/\/+$/, '')}/batch/`;

  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        historical_migration: false,
        batch: events.map((e) => ({
          event: e.event,
          distinct_id: e.distinctId,
          timestamp: e.timestamp,
          properties: {
            ...e.properties,
            dorkos_version: e.dorkosVersion,
            // The parsed install facts, under names no event's own `os` or `channel` uses.
            ...installEnvelopeProperties(e),
            // Marks these as owned-ingest events (vs the site's browser SDK).
            $lib: 'dorkos-owned-ingest',
            ...NO_LOCATION,
          },
        })),
      }),
    });
  } catch (error) {
    console.error('[api/telemetry/events] PostHog forward failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Fan user-volunteered feedback events out to PostHog's `/batch/` endpoint
 * (DOR-317). Mirrors {@link forwardToPostHog} but reads the feedback envelope,
 * which keeps `dorkosVersion` in `properties` (optional) rather than the wire
 * envelope. The volunteered `message`/`contact` ride along in `properties` on
 * purpose — this is content the user chose to send. No-op when
 * `POSTHOG_PROJECT_KEY` is unset; errors are swallowed (always-200 posture).
 */
async function forwardFeedbackToPostHog(events: FeedbackEvent[]): Promise<void> {
  const apiKey = env.POSTHOG_PROJECT_KEY;
  if (!apiKey) return; // Unconfigured deploy: accept, forward nothing.

  const url = `${env.NEXT_PUBLIC_POSTHOG_HOST.replace(/\/+$/, '')}/batch/`;

  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        historical_migration: false,
        batch: events.map((e) => ({
          event: e.event,
          distinct_id: e.distinctId,
          timestamp: e.timestamp,
          properties: {
            ...e.properties,
            // Marks these as owned-ingest events (vs the site's browser SDK).
            $lib: 'dorkos-owned-ingest',
            ...NO_LOCATION,
          },
        })),
      }),
    });
  } catch (error) {
    console.error('[api/telemetry/events] PostHog feedback forward failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
