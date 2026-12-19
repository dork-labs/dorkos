/**
 * Builds the AI run data events for one finished turn (DOR-319, DOR-5005):
 * always one `$ai_generation`, and for a sampled turn a PostHog AI trace
 * around it, `$ai_trace` for the turn and one `$ai_span` per tool call, all
 * sharing the turn's random `$ai_trace_id`. Pure: the reporter decides the
 * sample and the cap, and runs every candidate through the registry check.
 *
 * @module services/telemetry/reporters/ai-trace-events
 */
import { randomUUID } from 'crypto';

import type { AiGenerationEvent } from '@dorkos/shared/telemetry-events';
import { telemetryModelId } from '@dorkos/shared/telemetry-product-events';
import type { TelemetryRuntime } from '@dorkos/shared/telemetry-product-events';
import type { TelemetryWirePayloads } from '@dorkos/shared/telemetry-registry';

import type { AiTurnMetadata } from '../index.js';
import type { ConnectorRuntime } from '../../core/connections-lease/principal-types.js';

/**
 * How many turns out of one send a trace when nothing else decides: one in
 * ten. A turn that failed always sends one. There is no remote setting for this
 * yet, on purpose: DorkOS fetches no settings from dorkos.ai, and this does not
 * start.
 */
export const AI_TRACE_SAMPLE_RATE = 0.1;

/** A finished turn waiting for the next flush. */
export interface QueuedAiTurn {
  /** The harvested metadata. */
  metadata: AiTurnMetadata;
  /** ISO-8601 instant captured when the turn completed. */
  timestamp: string;
  /** The trace id when the turn was sampled (and under the daily cap), else `null`. */
  traceId: string | null;
}

/**
 * Whether a turn sends a trace: always when it failed, otherwise with
 * probability `rate`. A rate outside 0 to 1 is held to that range.
 *
 * @param failed - Whether the turn failed or ran into a limit.
 * @param rate - The share of turns to sample, 0 to 1.
 * @param random - A source of numbers in [0, 1).
 */
export function sampleAiTrace(failed: boolean, rate: number, random: () => number): boolean {
  if (failed) return true;
  const held = Number.isFinite(rate) ? Math.min(1, Math.max(0, rate)) : 0;
  return held > 0 && random() < held;
}

/**
 * The `$ai_provider` each production runtime reports: what ran the model. A
 * computer's runtime (`computer-local`) is OpenCode inside the computer.
 * Keyed by every runtime id the server registers outside tests, so a new
 * runtime fails to compile until it is mapped here.
 *
 * @internal Exported for testing.
 */
export const AI_PROVIDER_BY_RUNTIME: Readonly<Record<ConnectorRuntime, TelemetryRuntime>> = {
  'claude-code': 'claude-code',
  codex: 'codex',
  opencode: 'opencode',
  doe: 'doe',
  'computer-local': 'opencode',
};

/** The provider for a runtime id; an unknown id stays as is, and the registry check drops it. */
function aiProviderFor(runtime: string): string {
  return Object.hasOwn(AI_PROVIDER_BY_RUNTIME, runtime)
    ? AI_PROVIDER_BY_RUNTIME[runtime as ConnectorRuntime]
    : runtime;
}

/**
 * An `$ai_generation` event before the registry check: the runtime id is any
 * string until the check holds it to the runtimes the registry lists.
 */
type AiGenerationCandidate = Omit<AiGenerationEvent, 'properties'> & {
  properties: Omit<AiGenerationEvent['properties'], '$ai_provider'> & { $ai_provider: string };
};

/** One event before the registry check, with the registry name to check it under. */
export type AiRunDataCandidate =
  | { name: '$ai_generation'; payload: AiGenerationCandidate }
  | { name: '$ai_trace'; payload: TelemetryWirePayloads['$ai_trace'] }
  | { name: '$ai_span'; payload: TelemetryWirePayloads['$ai_span'] };

/** The envelope every event of one turn shares. */
interface Envelope {
  distinctId: string;
  timestamp: string;
  dorkosVersion: string;
}

/**
 * The `$ai_generation` for a turn. A sampled turn's generation carries its
 * trace id and hangs under it; an unsampled one gets a fresh random id, an
 * opaque correlation id PostHog requires on every AI event. Optional fields
 * appear only when known; `$ai_latency` is seconds, PostHog's unit.
 */
function generationEvent(turn: QueuedAiTurn, envelope: Envelope): AiGenerationCandidate {
  const { metadata } = turn;
  return {
    event: '$ai_generation',
    properties: {
      $ai_trace_id: turn.traceId ?? randomUUID(),
      ...(turn.traceId !== null ? { $ai_parent_id: turn.traceId } : {}),
      $ai_provider: aiProviderFor(metadata.runtime),
      // A known public model id or `other`; never the raw id (DOR-5655).
      ...(metadata.model !== undefined ? { $ai_model: telemetryModelId(metadata.model) } : {}),
      ...(metadata.inputTokens !== undefined ? { $ai_input_tokens: metadata.inputTokens } : {}),
      ...(metadata.outputTokens !== undefined ? { $ai_output_tokens: metadata.outputTokens } : {}),
      $ai_latency: metadata.latencyMs / 1000,
      ...(metadata.costUsd !== undefined ? { $ai_total_cost_usd: metadata.costUsd } : {}),
      $process_person_profile: false,
    },
    ...envelope,
  };
}

/**
 * Every event one turn sends, before the registry check: its generation, and
 * for a sampled turn the trace first and one span per tool call after.
 * `$process_person_profile` is pinned false, so none creates a PostHog person.
 *
 * @param turn - The queued turn.
 * @param distinctId - The anonymous per-install id (a UUID, not a user id).
 * @param dorkosVersion - The emitting build, stamped into the envelope.
 */
export function buildAiTurnEvents(
  turn: QueuedAiTurn,
  distinctId: string,
  dorkosVersion: string
): AiRunDataCandidate[] {
  const envelope: Envelope = { distinctId, timestamp: turn.timestamp, dorkosVersion };
  const generation: AiRunDataCandidate = {
    name: '$ai_generation',
    payload: generationEvent(turn, envelope),
  };
  const traceId = turn.traceId;
  if (traceId === null) return [generation];
  const { metadata } = turn;
  const trace: AiRunDataCandidate = {
    name: '$ai_trace',
    payload: {
      event: '$ai_trace',
      properties: {
        $ai_trace_id: traceId,
        $ai_latency: metadata.latencyMs / 1000,
        $ai_is_error: metadata.failed,
        $process_person_profile: false,
      },
      ...envelope,
    },
  };
  const spans = metadata.toolCalls.map((call): AiRunDataCandidate => ({
    name: '$ai_span',
    payload: {
      event: '$ai_span',
      properties: {
        $ai_trace_id: traceId,
        $ai_span_id: randomUUID(),
        $ai_parent_id: traceId,
        $ai_span_name: call.kind,
        ...(call.latencyMs !== undefined ? { $ai_latency: call.latencyMs / 1000 } : {}),
        $ai_is_error: call.isError,
        $process_person_profile: false,
      },
      ...envelope,
    },
  }));
  return [trace, generation, ...spans];
}
