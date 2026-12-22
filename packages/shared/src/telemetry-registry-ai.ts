/**
 * The registry entries for AI run data (`telemetry.aiMetadata`, opt-in):
 * `$ai_generation` for every finished turn, and, for a sample of turns,
 * `$ai_trace` and one `$ai_span` per tool call (DOR-5005). Kept beside
 * `./telemetry-registry`, which lists them in its own order; their schemas
 * live in `./telemetry-events` and `./telemetry-ai-trace`.
 *
 * @module telemetry-registry-ai
 */
import { AiSpanEventSchema, AiTraceEventSchema } from './telemetry-ai-trace.js';
import { AiGenerationEventSchema } from './telemetry-events.js';
import type { TelemetryFieldExemption, TelemetryRegistryEntry } from './telemetry-registry.js';

/** The AI run data entries, in the order /telemetry lists them. */
export const AI_RUN_DATA_ENTRIES: readonly TelemetryRegistryEntry[] = [
  {
    name: '$ai_generation',
    schema: AiGenerationEventSchema,
    owner: 'DorkOS Code',
    tier: 'anonymous-ok',
    channel: 'aiMetadata',
    when: 'When an agent finishes a turn.',
    why: 'Shows the model, tokens, time and cost of agent work, with nothing anyone said.',
  },
  {
    name: '$ai_trace',
    schema: AiTraceEventSchema,
    owner: 'DorkOS Code',
    tier: 'anonymous-ok',
    channel: 'aiMetadata',
    when: 'For a sample of agent turns, and every turn that fails.',
    why: 'Shows how long a turn took and whether it failed, with nothing anyone said.',
  },
  {
    name: '$ai_span',
    schema: AiSpanEventSchema,
    owner: 'DorkOS Code',
    tier: 'anonymous-ok',
    channel: 'aiMetadata',
    when: 'For each tool call in a sampled turn.',
    why: 'Shows which kinds of tool a turn used and how long each took, never what they did.',
  },
];

/** The AI run data fields that break a registry rule on purpose, each with its reason. */
export const AI_RUN_DATA_EXEMPTIONS: Readonly<
  Record<'$ai_generation' | '$ai_span', Readonly<Record<string, TelemetryFieldExemption>>>
> = {
  $ai_generation: {
    'properties.$ai_input_tokens': { key: 'A token count, a number. Never the input itself.' },
    'properties.$ai_output_tokens': { key: 'A token count, a number. Never the output itself.' },
  },
  $ai_span: {
    'properties.$ai_span_name': {
      key: 'A tool kind from a fixed list, such as read or shell. Never a tool name or its input.',
    },
  },
};
