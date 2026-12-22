/**
 * The consent card shows one example payload per channel a "yes" turns on
 * (DOR-4993). These tests run each real sender and check its output has exactly
 * the example's fields, so the preview cannot drift from what leaves the
 * computer. The instance id is written to a throwaway folder; nothing is mocked
 * but the network.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InstallTelemetryEventSchema } from '@dorkos/shared/marketplace-install-telemetry';
import { buildExceptionEvent } from '@dorkos/shared/error-report';
import { ExceptionEventSchema, TelemetryEventBatchSchema } from '@dorkos/shared/telemetry-events';
import { parseTelemetryPayload } from '@dorkos/shared/telemetry-registry';
import {
  AI_METADATA_PAYLOAD_EXAMPLE,
  ERROR_REPORT_PAYLOAD_EXAMPLE,
  HEARTBEAT_PAYLOAD_EXAMPLE,
  INSTALL_PAYLOAD_EXAMPLE,
  USAGE_PAYLOAD_EXAMPLE,
} from '@dorkos/shared/telemetry-payloads';

import { buildPayload } from '../../../marketplace/telemetry/telemetry-reporter.js';
import {
  flushAiMetadata,
  registerAiMetadataReporter,
  reportAiTurn,
  shutdownAiMetadataReporter,
} from '../ai-metadata-reporter.js';
import { buildHeartbeatPayload } from '../heartbeat-reporter.js';
import {
  flushUsageEvents,
  registerUsageReporter,
  reportUsageEvent,
  shutdownUsageReporter,
} from '../usage-reporter.js';
import { createTelemetryDispatch } from '../../sink/telemetry-dispatch.js';

/**
 * Every key path in a JSON value, sorted: `counts.agents`, `events[].properties.os`.
 * An array contributes its first item's paths, which is enough for these
 * payloads, whose arrays hold one kind of thing.
 */
function keyPaths(value: unknown, prefix = ''): string[] {
  if (Array.isArray(value)) {
    return value.length === 0 ? [`${prefix}[]`] : keyPaths(value[0], `${prefix}[]`);
  }
  if (value === null || typeof value !== 'object') return [prefix];
  return Object.entries(value)
    .flatMap(([key, child]) => keyPaths(child, prefix ? `${prefix}.${key}` : key))
    .sort();
}

describe('consent preview examples match the real senders', () => {
  let dorkHome: string;

  beforeEach(async () => {
    dorkHome = await mkdtemp(path.join(os.tmpdir(), 'dor-4993-preview-'));
  });

  afterEach(async () => {
    await shutdownUsageReporter();
    await rm(dorkHome, { recursive: true, force: true });
  });

  it('the heartbeat example has exactly the fields the heartbeat sends', () => {
    const sent = buildHeartbeatPayload({
      instanceId: 'e4c1a8f2-2b7d-4c3e-9a1f-5d6b7c8e9f01',
      dorkosVersion: '9.9.9',
      runtimesConfigured: ['opencode'],
      tunnelEnabled: true,
      cloudLinked: false,
      counts: { agents: 1, tasks: 0, relayAdapters: 0 },
    });

    expect(keyPaths(HEARTBEAT_PAYLOAD_EXAMPLE)).toEqual(keyPaths(sent));
  });

  it('the install example has exactly the fields a successful install sends', () => {
    const sent = buildPayload(
      {
        packageName: 'example-tool',
        marketplace: 'dorkos-community',
        fromPublicMarketplace: true,
        type: 'plugin',
        outcome: 'success',
        durationMs: 900,
        sourceType: 'github',
      },
      'e4c1a8f2-2b7d-4c3e-9a1f-5d6b7c8e9f01',
      '9.9.9'
    );

    expect(keyPaths(INSTALL_PAYLOAD_EXAMPLE)).toEqual(keyPaths(sent));
    // Strict, so an example field the site would never store fails here too.
    expect(InstallTelemetryEventSchema.strict().safeParse(INSTALL_PAYLOAD_EXAMPLE).success).toBe(
      true
    );
  });

  it('the usage example has exactly the fields a usage batch sends', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    registerUsageReporter({
      enabled: true,
      isConsentLive: () => true,
      dorkHome,
      dorkosVersion: '9.9.9',
      // The real dispatcher and the DorkOS wire format, with only `fetch` faked.
      deliver: createTelemetryDispatch({
        readEnv: () => ({}),
        readConsent: () => true,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    });
    const [example] = USAGE_PAYLOAD_EXAMPLE.events;
    expect(example?.event).toBe('app_started');

    reportUsageEvent({
      event: 'app_started',
      properties: { os: 'linux-x64', runtimesConfigured: 1 },
    });
    await flushUsageEvents();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    const sent: unknown = JSON.parse(init.body as string);
    expect(keyPaths(USAGE_PAYLOAD_EXAMPLE)).toEqual(keyPaths(sent));
    expect(TelemetryEventBatchSchema.safeParse(USAGE_PAYLOAD_EXAMPLE).success).toBe(true);
  });

  // Privacy & Data shows a sample under all five switches (DOR-4999), so the
  // two separate opt-ins are held to their senders the same way.
  it('the crash report example has exactly the fields a crash report sends', () => {
    const error = new TypeError('a message that is never sent');
    error.stack = 'TypeError: x\n    at loadAgents (/srv/dorkos/dist/server/index.js:812:14)';
    const sent = {
      events: [
        buildExceptionEvent({
          error,
          release: 'dorkos@9.9.9',
          environment: 'production',
          surface: 'server',
          os: 'linux-x64',
          cwd: '/srv/dorkos',
          distinctId: 'e4c1a8f2-2b7d-4c3e-9a1f-5d6b7c8e9f01',
          dorkosVersion: '9.9.9',
        }),
      ],
    };

    expect(keyPaths(ERROR_REPORT_PAYLOAD_EXAMPLE)).toEqual(keyPaths(sent));
    for (const event of ERROR_REPORT_PAYLOAD_EXAMPLE.events) {
      expect(ExceptionEventSchema.safeParse(event).success).toBe(true);
    }
  });

  it('the AI run summary example has exactly the events and fields a sampled turn sends', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    registerAiMetadataReporter({
      enabled: true,
      isConsentLive: () => true,
      dorkHome,
      dorkosVersion: '9.9.9',
      deliver: createTelemetryDispatch({
        readEnv: () => ({}),
        readConsent: () => true,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
      // The example is a sampled turn with one tool call: trace, generation, span.
      traceSampleRate: 1,
    });

    reportAiTurn({
      runtime: 'codex',
      model: 'gpt-5',
      inputTokens: 10,
      outputTokens: 2,
      latencyMs: 900,
      costUsd: 0.01,
      failed: false,
      toolCalls: [{ kind: 'read', latencyMs: 300, isError: false }],
    });
    await flushAiMetadata();
    await shutdownAiMetadataReporter();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(init.body as string) as { events: { event: string }[] };
    // Event by event, since `keyPaths` reads only an array's first item.
    const shape = (events: readonly { event: string }[]) =>
      events.map((event) => [event.event, keyPaths(event)]);
    expect(shape(AI_METADATA_PAYLOAD_EXAMPLE.events)).toEqual(shape(sent.events));
    for (const event of AI_METADATA_PAYLOAD_EXAMPLE.events) {
      expect(parseTelemetryPayload(event.event, event)).not.toBeNull();
    }
  });
});
