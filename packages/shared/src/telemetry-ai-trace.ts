/**
 * The two PostHog AI trace events that sit around `$ai_generation` for a
 * sampled agent turn (DOR-5005): `$ai_trace`, the turn itself, and `$ai_span`,
 * one tool call inside it. With the turn's `$ai_generation` they share one
 * `$ai_trace_id`, so PostHog AI draws the turn as one tree.
 *
 * Like `$ai_generation`, they are a documented carve-out from the
 * `[object]_[verb]` naming rule, because PostHog reads these `$` names as they
 * are, and they ride the `telemetry.aiMetadata` opt-in. Metadata only:
 *
 * - every id is a random UUID minted per turn or per tool call, never a
 *   session id, a chat title or anything derived from content;
 * - a span is named by its tool KIND from the fixed list
 *   `agent_turn_completed` uses (`read`, `shell`, `mcp`...), never a tool
 *   name, its input or its result;
 * - a failure is a flag, never an error message (`$ai_error` is a content key).
 *
 * Reached through `./telemetry-registry`, which lists both.
 *
 * @module telemetry-ai-trace
 */
import { z } from 'zod';

import { TELEMETRY_ENVELOPE_FIELDS } from './telemetry-events.js';
import { TELEMETRY_TOOL_KINDS } from './telemetry-turn-usage.js';

/** An opaque id: a random UUID, which is a fixed charset and a fixed length. */
const AiId = z.string().uuid().max(36);

/** A duration in seconds, at most one day, so a posted value cannot skew PostHog's charts. */
const AiSeconds = z.number().min(0).max(86_400);

/**
 * A `$ai_trace` event's properties: the turn's id, how long it took in
 * seconds, and whether it failed.
 */
const AiTraceEventPropertiesSchema = z.strictObject({
  $ai_trace_id: AiId,
  $ai_latency: AiSeconds,
  $ai_is_error: z.boolean(),
  $process_person_profile: z.literal(false),
});

/** One sampled turn, as PostHog AI's trace. */
export const AiTraceEventSchema = z.strictObject({
  event: z.literal('$ai_trace'),
  properties: AiTraceEventPropertiesSchema,
  ...TELEMETRY_ENVELOPE_FIELDS,
});

/** A checked `$ai_trace` event. */
export type AiTraceEvent = z.infer<typeof AiTraceEventSchema>;

/**
 * A `$ai_span` event's properties: its own id, the turn it belongs to (as
 * both trace and parent), the tool's kind, how long the call took in seconds
 * when the runtime reported its result, and whether it failed.
 */
const AiSpanEventPropertiesSchema = z.strictObject({
  $ai_trace_id: AiId,
  $ai_span_id: AiId,
  $ai_parent_id: AiId,
  $ai_span_name: z.enum(TELEMETRY_TOOL_KINDS),
  $ai_latency: AiSeconds.optional(),
  $ai_is_error: z.boolean(),
  $process_person_profile: z.literal(false),
});

/** One tool call inside a sampled turn, as a PostHog AI span. */
export const AiSpanEventSchema = z.strictObject({
  event: z.literal('$ai_span'),
  properties: AiSpanEventPropertiesSchema,
  ...TELEMETRY_ENVELOPE_FIELDS,
});

/** A checked `$ai_span` event. */
export type AiSpanEvent = z.infer<typeof AiSpanEventSchema>;
