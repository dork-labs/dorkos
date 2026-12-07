/**
 * Made-up examples of every telemetry channel's message: the three anonymous
 * channels a "yes" on the consent card turns on (the daily ping, marketplace
 * installs and feature-usage events), plus the two separate opt-ins, crash
 * reports and AI run summaries.
 *
 * The examples are what the consent card and the Privacy & Data settings tab
 * preview, so a person sees an example of each channel's message before
 * choosing (DOR-4993, DOR-4999). Each one is
 * typed by the shape its sender builds, and the server's
 * `consent-preview-examples` test runs each real sender and checks its output
 * carries exactly the example's fields, so the preview cannot drift from what
 * leaves the computer. Every value is made up.
 *
 * Types only, plus plain data: safe for the browser, the server and the Edge.
 *
 * @module telemetry-payloads
 */

import type { HeartbeatPayload } from './heartbeat-telemetry.js';
import type { InstallTelemetryEvent } from './marketplace-install-telemetry.js';
import type { AiGenerationEvent, ExceptionEvent, TelemetryEventBatch } from './telemetry-events.js';

// The heartbeat's shape is its wire schema (`./heartbeat-telemetry`); the types
// are re-exported here so this module stays the one place the examples' types live.
export type { HeartbeatCounts, HeartbeatPayload } from './heartbeat-telemetry.js';

/** One made-up install id, shared by the examples as the real channels share it. */
const EXAMPLE_INSTANCE_ID = '3f2b8c1e-7a4d-4e9b-9c2f-6d1a0b5e8f47';

/** A made-up DorkOS version for the examples. */
const EXAMPLE_VERSION = '0.144.0';

/** A made-up daily heartbeat, as the heartbeat reporter would send it. */
export const HEARTBEAT_PAYLOAD_EXAMPLE: HeartbeatPayload = {
  instanceId: EXAMPLE_INSTANCE_ID,
  dorkosVersion: EXAMPLE_VERSION,
  os: 'darwin-arm64',
  runtimesConfigured: ['claude-code', 'codex'],
  tunnelEnabled: false,
  cloudLinked: false,
  counts: { agents: 4, tasks: 2, relayAdapters: 1 },
};

/**
 * A made-up install event for a DorkOS community package, as the install
 * reporter would send it after a successful install. A package from outside
 * the public marketplaces DorkOS ships with, or from a direct link, sends its
 * names hashed instead (`HASHED_INSTALL_NAME_PREFIX` in
 * `./marketplace-install-telemetry`).
 */
export const INSTALL_PAYLOAD_EXAMPLE: InstallTelemetryEvent = {
  packageName: 'code-reviewer',
  marketplace: 'dorkos-community',
  type: 'agent',
  outcome: 'success',
  durationMs: 4200,
  installId: EXAMPLE_INSTANCE_ID,
  dorkosVersion: EXAMPLE_VERSION,
  sourceType: 'relative-path',
};

/**
 * A made-up crash report batch holding one `$exception` event, as the error
 * reporter would send it: the error type and scrubbed stack frames, with the
 * message always empty.
 */
export const ERROR_REPORT_PAYLOAD_EXAMPLE: { events: ExceptionEvent[] } = {
  events: [
    {
      event: '$exception',
      properties: {
        $exception_list: [
          {
            type: 'TypeError',
            value: '',
            mechanism: { handled: false, synthetic: false },
            stacktrace: {
              type: 'raw',
              frames: [
                {
                  platform: 'node:javascript',
                  filename: 'dist/server/index.js',
                  function: 'loadAgents',
                  lineno: 812,
                  colno: 14,
                  in_app: true,
                },
              ],
            },
          },
        ],
        $exception_level: 'error',
        $process_person_profile: false,
        surface: 'server',
        release: `dorkos@${EXAMPLE_VERSION}`,
        environment: 'production',
        os: 'darwin-arm64',
      },
      distinctId: EXAMPLE_INSTANCE_ID,
      timestamp: '2026-12-02T09:30:00.000Z',
      dorkosVersion: EXAMPLE_VERSION,
    },
  ],
};

/**
 * A made-up AI run summary batch holding one `$ai_generation` event, as the
 * AI-metadata reporter would send it after a turn: model, runtime, tokens,
 * seconds and cost, and nothing anyone said.
 */
export const AI_METADATA_PAYLOAD_EXAMPLE: { events: AiGenerationEvent[] } = {
  events: [
    {
      event: '$ai_generation',
      properties: {
        $ai_trace_id: '9a7c2e4b-1d3f-4b6a-8e2c-5f0d7b9a1c3e',
        $ai_provider: 'claude-code',
        $ai_model: 'claude-sonnet-4-5',
        $ai_input_tokens: 5120,
        $ai_output_tokens: 840,
        $ai_latency: 12.4,
        $ai_total_cost_usd: 0.03,
        $process_person_profile: false,
      },
      distinctId: EXAMPLE_INSTANCE_ID,
      timestamp: '2026-12-02T09:30:00.000Z',
      dorkosVersion: EXAMPLE_VERSION,
    },
  ],
};

/** A made-up usage batch holding one `app_started` event, as the usage reporter would send it. */
export const USAGE_PAYLOAD_EXAMPLE: TelemetryEventBatch = {
  events: [
    {
      event: 'app_started',
      properties: { os: 'darwin-arm64', runtimesConfigured: 2, $process_person_profile: false },
      distinctId: EXAMPLE_INSTANCE_ID,
      timestamp: '2026-12-02T09:30:00Z',
      dorkosVersion: EXAMPLE_VERSION,
    },
  ],
};
