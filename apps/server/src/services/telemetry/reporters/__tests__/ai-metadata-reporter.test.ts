/**
 * Tests for the opt-in AI-metadata reporter (DOR-319).
 *
 * Covers the consent gate (`enabled: false` → zero network AND no bridge
 * installed; the call site folds the `telemetry.aiMetadata` flag + env kill
 * switch into that one boolean), the build-and-flush behavior, and a
 * no-content assertion on the exact batch. `getOrCreateTelemetryId` is mocked so
 * no disk is touched; a dispatcher double captures what is handed on. The observability bridge is stubbed so we can observe
 * install/teardown without pulling the real OTel module.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetOrCreateTelemetryId, mockSetBridge } = vi.hoisted(() => ({
  mockGetOrCreateTelemetryId: vi.fn(),
  mockSetBridge: vi.fn(),
}));

vi.mock('../../../../lib/identity/telemetry-id.js', () => ({
  getOrCreateTelemetryId: mockGetOrCreateTelemetryId,
  onTelemetryIdChange: () => () => {},
  sendUnderTelemetryId: (_id: string, send: () => Promise<void>) => send(),
}));

vi.mock('../../index.js', () => ({
  setAiMetadataBridge: mockSetBridge,
}));

import { telemetryDropCounts } from '@dorkos/shared/telemetry-registry';

import type { AiTurnMetadata } from '../../index.js';
import {
  registerAiMetadataReporter,
  reportAiTurn,
  flushAiMetadata,
  shutdownAiMetadataReporter,
} from '../ai-metadata-reporter.js';
import type { DeliverTelemetry } from '../../sink/telemetry-kinds.js';

const INSTANCE_ID = '7c6d2b9a-9f44-4f3a-bf67-3f3aa6bbf7c4';
const DORK_HOME = '/tmp/test-dork-home-ai';
const VERSION = '9.9.9-ai-test';

let deliver: ReturnType<typeof vi.fn<DeliverTelemetry>>;

function baseOptions(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    isConsentLive: () => true,
    dorkHome: DORK_HOME,
    dorkosVersion: VERSION,
    deliver,
    // These cases are about the generation alone; traces have their own file.
    traceSampleRate: 0,
    ...overrides,
  };
}

const TURN: AiTurnMetadata = {
  runtime: 'claude-code',
  model: 'claude-opus-4-6',
  inputTokens: 1200,
  outputTokens: 340,
  costUsd: 0.51,
  latencyMs: 4200,
  failed: false,
  toolCalls: [],
};

/** A turn that reported only what every turn reports. */
function bareTurn(runtime: string): AiTurnMetadata {
  return { runtime, latencyMs: 900, failed: false, toolCalls: [] };
}

/** The events of the single batch handed to the dispatcher. */
function sentEvents(): Array<Record<string, unknown>> {
  const [kind, events] = deliver.mock.calls[0];
  expect(kind).toBe('events');
  return events as Array<Record<string, unknown>>;
}

beforeEach(() => {
  deliver = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
  mockGetOrCreateTelemetryId.mockResolvedValue(INSTANCE_ID);
});

afterEach(async () => {
  await shutdownAiMetadataReporter();
  vi.clearAllMocks();
});

describe('ai-metadata reporter gating', () => {
  it('does NOT register (and clears the bridge) when enabled is false', async () => {
    registerAiMetadataReporter(baseOptions({ enabled: false }));
    // Bridge cleared to null so the runtime seam never harvests.
    expect(mockSetBridge).toHaveBeenLastCalledWith(null);
    reportAiTurn(TURN);
    await flushAiMetadata();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('installs the bridge sink when enabled', () => {
    registerAiMetadataReporter(baseOptions());
    // The sink is a function (the reporter's reportAiTurn), not null.
    const last = mockSetBridge.mock.calls.at(-1)?.[0];
    expect(typeof last).toBe('function');
  });

  it('reportAiTurn is a no-op before registration', async () => {
    reportAiTurn(TURN);
    registerAiMetadataReporter(baseOptions());
    await flushAiMetadata();
    // Nothing was queued before registration, so no send.
    expect(deliver).not.toHaveBeenCalled();
  });
});

describe('ai-metadata reporter wire shape', () => {
  it('builds a strict $ai_generation event with canonical PostHog property names', async () => {
    registerAiMetadataReporter(baseOptions());
    reportAiTurn(TURN);
    await flushAiMetadata();

    expect(deliver).toHaveBeenCalledTimes(1);
    const [event] = sentEvents();
    expect(event.event).toBe('$ai_generation');
    expect(event.distinctId).toBe(INSTANCE_ID);
    expect(event.dorkosVersion).toBe(VERSION);

    const props = event.properties as Record<string, unknown>;
    expect(props.$ai_provider).toBe('claude-code');
    expect(props.$ai_model).toBe('claude-opus-4-6');
    expect(props.$ai_input_tokens).toBe(1200);
    expect(props.$ai_output_tokens).toBe(340);
    expect(props.$ai_total_cost_usd).toBe(0.51);
    // Latency is converted to SECONDS (PostHog's unit).
    expect(props.$ai_latency).toBeCloseTo(4.2, 5);
    // Anonymous by construction, and a per-turn opaque trace id.
    expect(props.$process_person_profile).toBe(false);
    expect(typeof props.$ai_trace_id).toBe('string');
  });

  it('sends an unknown model as other, with none of its id anywhere in the event', async () => {
    registerAiMetadataReporter(baseOptions());
    reportAiTurn({ ...TURN, model: 'ft:gpt-4o:acme-legal:contracts-v2' });
    await flushAiMetadata();
    const [event] = sentEvents();
    expect((event.properties as Record<string, unknown>).$ai_model).toBe('other');
    expect(JSON.stringify(event)).not.toMatch(/acme|contracts|ft:/);
  });

  it('mints a distinct trace id per turn', async () => {
    registerAiMetadataReporter(baseOptions());
    reportAiTurn(TURN);
    reportAiTurn(TURN);
    await flushAiMetadata();
    const events = sentEvents();
    expect(events).toHaveLength(2);
    const a = (events[0].properties as Record<string, unknown>).$ai_trace_id;
    const b = (events[1].properties as Record<string, unknown>).$ai_trace_id;
    expect(a).not.toBe(b);
  });

  it('omits optional props the turn did not report', async () => {
    registerAiMetadataReporter(baseOptions());
    reportAiTurn(bareTurn('opencode'));
    await flushAiMetadata();
    const props = sentEvents()[0].properties as Record<string, unknown>;
    expect(props.$ai_provider).toBe('opencode');
    expect('$ai_model' in props).toBe(false);
    expect('$ai_input_tokens' in props).toBe(false);
    expect('$ai_total_cost_usd' in props).toBe(false);
  });

  it('reports a computer turn as OpenCode, the runtime that ran the model', async () => {
    registerAiMetadataReporter(baseOptions());
    reportAiTurn(bareTurn('computer-local'));
    await flushAiMetadata();
    expect((sentEvents()[0].properties as Record<string, unknown>).$ai_provider).toBe('opencode');
  });

  it('drops and counts a turn from a runtime the registry does not list', async () => {
    const before = telemetryDropCounts().$ai_generation ?? 0;
    registerAiMetadataReporter(baseOptions());
    reportAiTurn(bareTurn('test-mode'));
    await flushAiMetadata();
    expect(deliver).not.toHaveBeenCalled();
    expect(telemetryDropCounts().$ai_generation).toBe(before + 1);
  });
});

describe('ai-metadata reporter flush', () => {
  it('no-ops on an empty queue', async () => {
    registerAiMetadataReporter(baseOptions());
    await flushAiMetadata();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('flushes the tail at graceful shutdown', async () => {
    registerAiMetadataReporter(baseOptions());
    reportAiTurn(TURN);
    await shutdownAiMetadataReporter();
    expect(deliver).toHaveBeenCalledTimes(1);
  });
});
