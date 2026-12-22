/**
 * `POST /api/telemetry/forget` — "Forget this install" (DOR-5010). One
 * anonymous id in, one answer out.
 *
 * **No oracle.** The answer never depends on what PostHog holds for the id:
 * once the body is valid, the deploy is configured and the limits pass, every
 * id gets the same `202 { accepted: true }`. All PostHog work runs after the
 * answer has gone out (Next.js `after()`), in `lib/telemetry/forget.ts`: it
 * removes the PostHog person and its events, and this site's heartbeat and
 * install-event rows for the id, never the feedback table.
 *
 * **No false forgotten.** When the forget key or the project id is unset, every
 * valid id gets `503 { accepted: false, reason: 'unavailable' }` and nothing
 * runs, so the app never shows a forget that did not happen.
 *
 * In order: the per-IP limit, the body cap ({@link TELEMETRY_FORGET_BODY_MAX}
 * bytes, `413`), the strict schema (`400`), the configured check (`503`), then
 * the per-id limit and the route's daily ceiling (`429`).
 *
 * The id is not a secret, so the route takes no cookie and no sign-in. Nothing
 * from the request, the IP or the id is logged; the job logs an outcome kind.
 *
 * @module app/api/telemetry/forget
 */
import {
  TELEMETRY_FORGET_BODY_MAX,
  TelemetryForgetRequestSchema,
  type TelemetryForgetAnswer,
} from '@dorkos/shared/telemetry-forget';
import { after } from 'next/server';

import type { RateLimitDecision } from '@/lib/rate-limit/fixed-window';
import { forgetTelemetryInstall, isForgetConfigured } from '@/lib/telemetry/forget';
import {
  consumeForgetGlobalQuota,
  consumeForgetIdQuota,
  consumeForgetIpQuota,
} from '@/lib/telemetry/forget-rate-limit';

// Node, not Edge: the job reuses the Node-side PostHog helpers, and its polling
// needs more time than an Edge function's answer budget.
export const runtime = 'nodejs';

/** Room for the background job's waits (it keeps inside `FORGET_JOB_BUDGET_MS`). */
export const maxDuration = 60;

/** The same small refusal for every id. */
function refuse(error: 'invalid' | 'too_large'): Response {
  return Response.json({ error }, { status: error === 'invalid' ? 400 : 413 });
}

/** A `429` that says only when to retry, never anything about the id. */
function tooMany(decision: RateLimitDecision): Response {
  return Response.json(
    { error: 'rate_limited' },
    { status: 429, headers: { 'retry-after': String(decision.retryAfterSeconds) } }
  );
}

/** Read the body as text, refusing anything over the cap before it is parsed. */
async function readCappedBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > TELEMETRY_FORGET_BODY_MAX) return null;
  const text = await request.text();
  return new TextEncoder().encode(text).byteLength > TELEMETRY_FORGET_BODY_MAX ? null : text;
}

/** Parse the body with the shared strict schema, or `null`. */
function parseRequest(text: string): string | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = TelemetryForgetRequestSchema.safeParse(json);
  return parsed.success ? parsed.data.distinctId : null;
}

/**
 * Handle a forget POST. Answers `202` for every valid id once the deploy is
 * configured and the limits pass; the delete runs after the answer.
 */
export async function POST(request: Request): Promise<Response> {
  const ipQuota = consumeForgetIpQuota(request);
  if (!ipQuota.allowed) return tooMany(ipQuota);

  const text = await readCappedBody(request);
  if (text === null) return refuse('too_large');

  const distinctId = parseRequest(text);
  if (distinctId === null) return refuse('invalid');

  if (!isForgetConfigured()) {
    const answer: TelemetryForgetAnswer = { accepted: false, reason: 'unavailable' };
    return Response.json(answer, { status: 503 });
  }

  const idQuota = consumeForgetIdQuota(distinctId);
  if (!idQuota.allowed) return tooMany(idQuota);
  const globalQuota = consumeForgetGlobalQuota();
  if (!globalQuota.allowed) return tooMany(globalQuota);

  after(async () => {
    await forgetTelemetryInstall(distinctId);
  });

  const answer: TelemetryForgetAnswer = { accepted: true };
  return Response.json(answer, { status: 202 });
}
