/**
 * The wire envelope every event sent to `/api/telemetry/events` carries
 * around its `event` and `properties` (DOR-5001), and the two install facts
 * it may add (DOR-5730): which operating system and which kind of install
 * sent it.
 *
 * Both facts are fixed lists, never free text. They are optional, so an older
 * install that does not send them is still accepted. The ingest forwards them
 * under their own names, `install_os` and `install_channel`, built here by
 * {@link installEnvelopeProperties}, so they never clash with an event's own
 * `os` or `channel` property.
 *
 * Pure Zod, so it runs in the browser, on the server and on the Edge.
 *
 * @module telemetry-envelope
 */

import { z } from 'zod';

import { TELEMETRY_INSTALL_CHANNELS } from './telemetry-product-events.js';

/** Maximum length for a free-form envelope string. */
const MAX_STRING_LEN = 64;

/** The operating systems an install fact may name; anything else is `other`. */
export const TELEMETRY_INSTALL_OS = ['darwin', 'linux', 'win32', 'other'] as const;

/** One of {@link TELEMETRY_INSTALL_OS}. */
export type TelemetryInstallOs = (typeof TELEMETRY_INSTALL_OS)[number];

/** One of `TELEMETRY_INSTALL_CHANNELS`: how DorkOS was installed. */
export type TelemetryInstallChannel = (typeof TELEMETRY_INSTALL_CHANNELS)[number];

/**
 * The shared wire-envelope fields every event carries. `distinctId` is the
 * anonymous per-install `instanceId` (a UUID, not a user id); `timestamp` is an
 * ISO-8601 instant captured when the event occurred; `dorkosVersion` is the
 * emitting build. `installOs` and `installChannel` are the sending install's
 * operating system and install kind, each one of a fixed list.
 */
export const TELEMETRY_ENVELOPE_FIELDS = {
  distinctId: z.string().uuid().max(MAX_STRING_LEN),
  timestamp: z.string().datetime().max(MAX_STRING_LEN),
  dorkosVersion: z.string().min(1).max(MAX_STRING_LEN),
  installOs: z.enum(TELEMETRY_INSTALL_OS).optional(),
  installChannel: z.enum(TELEMETRY_INSTALL_CHANNELS).optional(),
};

/** The two install facts a sender stamps on the envelope. */
export interface TelemetryInstallFacts {
  installOs: TelemetryInstallOs;
  installChannel: TelemetryInstallChannel;
}

/**
 * The operating system fact for a raw platform name, `other` when it is not
 * on the list.
 *
 * @param platform - Usually `process.platform`.
 */
export function telemetryInstallOs(platform: string): TelemetryInstallOs {
  return (TELEMETRY_INSTALL_OS as readonly string[]).includes(platform)
    ? (platform as TelemetryInstallOs)
    : 'other';
}

/**
 * The PostHog properties for a checked envelope's install facts: `install_os`
 * and `install_channel`, each present only when the envelope carried it.
 * Copies nothing else.
 *
 * @param envelope - A checked envelope.
 */
export function installEnvelopeProperties(envelope: {
  installOs?: TelemetryInstallOs;
  installChannel?: TelemetryInstallChannel;
}): { install_os?: TelemetryInstallOs; install_channel?: TelemetryInstallChannel } {
  return {
    ...(envelope.installOs !== undefined && { install_os: envelope.installOs }),
    ...(envelope.installChannel !== undefined && { install_channel: envelope.installChannel }),
  };
}
