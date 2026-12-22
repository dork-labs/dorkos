/**
 * Sampled AI traces (DOR-5005): which turns send a `$ai_trace` with linked
 * `$ai_span`s, how they link, the daily cap, and that nothing but a tool's
 * kind, time and error flag ever leaves. A real temp data directory holds the
 * instance id and the cap count; a dispatcher double captures each batch.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  TELEMETRY_CONTENT_KEYS,
  findTelemetryEntry,
  telemetryDropCounts,
} from '@dorkos/shared/telemetry-registry';

import type { AiTurnMetadata } from '../../index.js';
import type { AiToolCall } from '../../ai-tool-calls.js';
import {
  flushAiMetadata,
  registerAiMetadataReporter,
  reportAiTurn,
  shutdownAiMetadataReporter,
} from '../ai-metadata-reporter.js';
import type { DeliverTelemetry } from '../../sink/telemetry-kinds.js';

/** The reporter's daily trace allowance (`AI_TRACE_DAILY_CAP`). */
const AI_TRACE_DAILY_CAP = 50;

type SentEvent = { event: string; properties: Record<string, unknown> };

let dorkHome: string;
let deliver: ReturnType<typeof vi.fn<DeliverTelemetry>>;

function register(overrides: Record<string, unknown> = {}): void {
  registerAiMetadataReporter({
    enabled: true,
    isConsentLive: () => true,
    dorkHome,
    dorkosVersion: '9.9.9-trace-test',
    deliver,
    flushIntervalMs: 3_600_000,
    traceSampleRate: 1,
    now: () => new Date('2026-12-14T12:00:00Z'),
    ...overrides,
  });
}

function turn(overrides: Partial<AiTurnMetadata> = {}): AiTurnMetadata {
  return {
    runtime: 'claude-code',
    model: 'made-up-model',
    latencyMs: 2500,
    failed: false,
    toolCalls: [
      { kind: 'read', latencyMs: 120, isError: false },
      { kind: 'shell', isError: true },
    ],
    ...overrides,
  };
}

/** Every event handed to the dispatcher, across batches. */
function sent(): SentEvent[] {
  return deliver.mock.calls.flatMap(([, events]) => events as SentEvent[]);
}

function named(name: string): SentEvent[] {
  return sent().filter((e) => e.event === name);
}

beforeEach(() => {
  dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-ai-trace-'));
  deliver = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
});

afterEach(async () => {
  await shutdownAiMetadataReporter();
  fs.rmSync(dorkHome, { recursive: true, force: true });
});

describe('a sampled turn', () => {
  it('sends one trace, its generation and one span per tool call, linked by one trace id', async () => {
    register();
    reportAiTurn(turn());
    await flushAiMetadata();

    expect(sent().map((e) => e.event)).toEqual([
      '$ai_trace',
      '$ai_generation',
      '$ai_span',
      '$ai_span',
    ]);
    const [trace] = named('$ai_trace');
    const traceId = trace!.properties.$ai_trace_id;
    expect(trace!.properties).toEqual({
      $ai_trace_id: traceId,
      $ai_latency: 2.5,
      $ai_is_error: false,
      $process_person_profile: false,
    });
    const [generation] = named('$ai_generation');
    expect(generation!.properties.$ai_trace_id).toBe(traceId);
    expect(generation!.properties.$ai_parent_id).toBe(traceId);

    const spans = named('$ai_span').map((e) => e.properties);
    expect(spans.map((s) => [s.$ai_span_name, s.$ai_latency, s.$ai_is_error])).toEqual([
      ['read', 0.12, false],
      ['shell', undefined, true],
    ]);
    for (const span of spans) {
      expect(span.$ai_trace_id).toBe(traceId);
      expect(span.$ai_parent_id).toBe(traceId);
    }
    expect(new Set(spans.map((s) => s.$ai_span_id)).size).toBe(2);
  });

  it('carries no argument, result or name a tool call smuggles in', async () => {
    register();
    const smuggled = {
      kind: 'shell',
      isError: false,
      toolName: 'Bash',
      input: 'cat /home/someone/notes.txt',
      result: 'private words',
    } as unknown as AiToolCall;
    reportAiTurn(turn({ toolCalls: [smuggled] }));
    await flushAiMetadata();

    const [span] = named('$ai_span');
    expect(Object.keys(span!.properties).sort()).toEqual(
      [
        '$ai_is_error',
        '$ai_parent_id',
        '$ai_span_id',
        '$ai_span_name',
        '$ai_trace_id',
        '$process_person_profile',
      ].sort()
    );
    const wire = JSON.stringify(sent());
    for (const leak of ['Bash', 'notes.txt', 'private words']) expect(wire).not.toContain(leak);
  });

  it('drops and counts a span whose kind is not on the fixed list', async () => {
    const before = telemetryDropCounts().$ai_span ?? 0;
    register();
    reportAiTurn(turn({ toolCalls: [{ kind: 'Bash', isError: false } as unknown as AiToolCall] }));
    await flushAiMetadata();
    expect(named('$ai_span')).toEqual([]);
    expect(named('$ai_trace')).toHaveLength(1);
    expect(telemetryDropCounts().$ai_span).toBe(before + 1);
  });
});

describe('which turns are sampled', () => {
  it('sends no trace at rate 0: the generation alone, under no parent', async () => {
    register({ traceSampleRate: 0 });
    reportAiTurn(turn());
    await flushAiMetadata();
    expect(sent().map((e) => e.event)).toEqual(['$ai_generation']);
    expect('$ai_parent_id' in sent()[0]!.properties).toBe(false);
  });

  it('always traces a failed turn, even at rate 0', async () => {
    register({ traceSampleRate: 0 });
    reportAiTurn(turn({ failed: true }));
    await flushAiMetadata();
    expect(named('$ai_trace').map((e) => e.properties.$ai_is_error)).toEqual([true]);
  });

  it('keeps to the rate it is given', async () => {
    const draws = [0.24, 0.26, 0.1, 0.9];
    register({ traceSampleRate: 0.25, random: () => draws.shift() ?? 1 });
    for (let i = 0; i < 4; i++) reportAiTurn(turn({ toolCalls: [] }));
    await flushAiMetadata();
    expect(named('$ai_generation')).toHaveLength(4);
    expect(named('$ai_trace')).toHaveLength(2);
  });

  it('sends nothing at all when the AI run data switch is off', async () => {
    register({ enabled: false });
    reportAiTurn(turn({ failed: true }));
    await flushAiMetadata();
    expect(deliver).not.toHaveBeenCalled();
  });
});

describe('the daily trace cap', () => {
  it('stops tracing past the cap, keeps every generation, and survives a restart', async () => {
    register();
    for (let i = 0; i < AI_TRACE_DAILY_CAP + 3; i++) reportAiTurn(turn({ toolCalls: [] }));
    await shutdownAiMetadataReporter();
    expect(named('$ai_trace')).toHaveLength(AI_TRACE_DAILY_CAP);
    expect(named('$ai_generation')).toHaveLength(AI_TRACE_DAILY_CAP + 3);

    deliver.mockClear();
    register();
    reportAiTurn(turn({ failed: true }));
    await flushAiMetadata();
    expect(named('$ai_trace')).toEqual([]);

    deliver.mockClear();
    register({ now: () => new Date('2026-12-15T00:00:01Z') });
    reportAiTurn(turn({ toolCalls: [] }));
    await flushAiMetadata();
    expect(named('$ai_trace')).toHaveLength(1);
  });
});

describe('the trace schemas refuse content', () => {
  it.each(['$ai_trace', '$ai_span'] as const)('%s refuses every content key', (name) => {
    const schema = findTelemetryEntry(name)!.schema;
    const valid = {
      event: name,
      properties:
        name === '$ai_trace'
          ? {
              $ai_trace_id: '3f3aa6bb-9f44-4f3a-bf67-7c6d2b9a1234',
              $ai_latency: 1,
              $ai_is_error: false,
              $process_person_profile: false,
            }
          : {
              $ai_trace_id: '3f3aa6bb-9f44-4f3a-bf67-7c6d2b9a1234',
              $ai_span_id: '9e6b7a52-6c1f-4c8e-9a43-2d4b1f0e8c11',
              $ai_parent_id: '3f3aa6bb-9f44-4f3a-bf67-7c6d2b9a1234',
              $ai_span_name: 'read',
              $ai_is_error: false,
              $process_person_profile: false,
            },
      distinctId: '7c6d2b9a-9f44-4f3a-bf67-3f3aa6bbf7c4',
      timestamp: '2026-12-14T12:00:00.000Z',
      dorkosVersion: '9.9.9',
    };
    expect(schema.safeParse(valid).success).toBe(true);
    for (const key of [...TELEMETRY_CONTENT_KEYS, '$set', '$ai_error']) {
      const leaky = { ...valid, properties: { ...valid.properties, [key]: 'x' } };
      expect(schema.safeParse(leaky).success, key).toBe(false);
    }
    const titled = { ...valid, properties: { ...valid.properties, $ai_trace_id: 'Fix login' } };
    expect(schema.safeParse(titled).success).toBe(false);
  });
});

describe('batching by events (DOR-5723)', () => {
  it('takes whole turns up to 100 events per flush, one POST each, well under the ingest caps', async () => {
    // Fails if a flush takes 100 turns (160 events, two POSTs) instead of 100 events.
    register();
    for (let i = 0; i < 40; i += 1) reportAiTurn(turn());

    await flushAiMetadata();
    expect(deliver).toHaveBeenCalledTimes(1);
    const first = deliver.mock.calls[0]![1] as SentEvent[];
    expect(first).toHaveLength(100);
    // 25 whole turns: every trace has its generation and both spans.
    expect(first.filter((e) => e.event === '$ai_trace')).toHaveLength(25);
    // The ingest reads 100 events and sets no body cap below its host's 4.5 MB.
    expect(Buffer.byteLength(JSON.stringify({ events: first }))).toBeLessThan(64 * 1024);

    await flushAiMetadata();
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver.mock.calls[1]![1]).toHaveLength(60);
  });

  it('splits one turn over 100 events across POSTs, none over the ingest cap', async () => {
    // The fold keeps at most 100 tool calls, so a turn sends at most 102 events.
    // Fails if a lone big turn goes out as one batch the ingest would cut.
    register();
    const toolCalls = Array.from({ length: 100 }, () => ({
      kind: 'read' as const,
      isError: false,
    }));
    reportAiTurn(turn({ toolCalls }));
    await flushAiMetadata();

    const batches = deliver.mock.calls.map(([, events]) => (events as SentEvent[]).length);
    expect(batches).toEqual([100, 2]);
    expect(named('$ai_generation')).toHaveLength(1);
    expect(named('$ai_span')).toHaveLength(100);
  });

  it('caps the queue at 500 events by dropping the oldest turns', async () => {
    // Fails if the cap counts turns: 450 turns would all stay, 600 events.
    register();
    // 50 traced turns (the daily cap) send 4 events each; the 400 after send 1.
    for (let i = 0; i < 450; i += 1) reportAiTurn(turn());
    for (let i = 0; i < 10; i += 1) await flushAiMetadata();

    expect(named('$ai_trace')).toHaveLength(25);
    expect(named('$ai_generation')).toHaveLength(425);
    expect(sent()).toHaveLength(500);
  });
});
