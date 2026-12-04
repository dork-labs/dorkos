/**
 * The three anonymous telemetry channels a "yes" on the consent card turns on,
 * as shapes and as made-up examples: the daily heartbeat, marketplace installs
 * and feature-usage events.
 *
 * The examples are what the consent card and the Privacy & Data settings tab
 * preview, so a person sees an example of each channel's message before
 * choosing (DOR-4993). Each one is
 * typed by the shape its sender builds, and the server's
 * `consent-preview-examples` test runs each real sender and checks its output
 * carries exactly the example's fields, so the preview cannot drift from what
 * leaves the computer. Every value is made up.
 *
 * Types only, plus plain data: safe for the browser, the server and the Edge.
 *
 * @module telemetry-payloads
 */

import type { InstallTelemetryEvent } from './marketplace-install-telemetry.js';
import type { TelemetryEventBatch } from './telemetry-events.js';

/** Rough activity counts included in the heartbeat. Best-effort; may undercount. */
export interface HeartbeatCounts {
  /** Registered mesh agents. */
  agents: number;
  /** Scheduled tasks. */
  tasks: number;
  /** Configured relay adapters (e.g. Telegram). */
  relayAdapters: number;
}

/**
 * The exact wire-format payload the server POSTs to `/api/telemetry/heartbeat`.
 * Every field is anonymous and aggregate-safe by construction: this is the
 * complete set of what may ever be sent, and the heartbeat's privacy test
 * asserts nothing else leaks.
 */
export interface HeartbeatPayload {
  /** Anonymous per-install UUID (shared with install telemetry). NOT a user id. */
  instanceId: string;
  /** DorkOS version that produced the heartbeat (e.g. `0.46.0`). */
  dorkosVersion: string;
  /** Platform and CPU architecture, e.g. `darwin-arm64`. */
  os: string;
  /** Runtime ids the user has enabled, e.g. `["claude-code", "codex"]`. */
  runtimesConfigured: string[];
  /** Whether the public tunnel is enabled (the mobile-access signal). */
  tunnelEnabled: boolean;
  /** Whether this instance is device-linked to a DorkOS cloud account (the multi-instance/fleet signal). */
  cloudLinked: boolean;
  /** Rough activity counts. */
  counts: HeartbeatCounts;
}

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
