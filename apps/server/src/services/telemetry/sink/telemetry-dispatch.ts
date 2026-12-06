/**
 * The one place consented telemetry leaves this server (DOR-5000).
 *
 * Every telemetry sender (heartbeat, marketplace installs, usage events, crash
 * reports, AI run summaries) builds its payloads, checks its own consent, then
 * hands them here. {@link deliverTelemetry} checks again, in this order, and
 * any "no" drops the payload:
 *
 * 1. the env kill switches (`DO_NOT_TRACK`, `DORKOS_TELEMETRY_DISABLED`) stop
 *    everything;
 * 2. each payload is checked again against its telemetry registry entry, and
 *    must belong to the kind it came as. A name the registry does not list is
 *    dropped, so a payload no entry describes (feedback, say) can never leave
 *    through here;
 * 3. each payload's consent channel is read live through the reader the
 *    startup step installs ({@link setTelemetryConsentReader}). No reader, or a
 *    reader that throws, counts as no;
 * 4. the destinations in force are resolved (`destinations.ts`), each payload
 *    is encoded for each one, and every request is sent at once with a 3 s
 *    timeout and redirects refused (`redirect: 'manual'`), so a destination
 *    can never forward a payload or a key somewhere else.
 *
 * Errors are swallowed: telemetry must never fail what a person is doing.
 * Debug mode (`DORKOS_TELEMETRY_DEBUG`) prints each request instead of sending
 * it, with the PostHog project key replaced.
 *
 * @module services/telemetry/sink/telemetry-dispatch
 */
import {
  isTelemetryDebugEnabled,
  isTelemetryDisabledByEnv,
  type TelemetryEnv,
} from '@dorkos/shared/telemetry-consent';
import {
  checkTelemetryPayload,
  findTelemetryEntry,
  formatTelemetryDrop,
  isTelemetryIngestEventName,
  type TelemetryChannel,
  type TelemetryRegistryName,
} from '@dorkos/shared/telemetry-registry';

import { env } from '../../../env.js';
import { logger } from '../../../lib/logger.js';
import type { TelemetrySinkEnv } from './sink-env.js';
import { resolveBuiltInDestinations, type TelemetryDestination } from './destinations.js';
import { encodeDorkosRequests } from './formats/dorkos.js';
import { encodePosthogRequests } from './formats/posthog.js';
import type {
  CheckedTelemetry,
  DeliverTelemetry,
  EncodedTelemetryRequest,
  TelemetryKind,
} from './telemetry-kinds.js';

/** How long one request may take before it is abandoned. */
export const TELEMETRY_SEND_TIMEOUT_MS = 3_000;

/** Reads whether a consent channel is on, now. */
export type TelemetryConsentReader = (channel: TelemetryChannel) => boolean;

let installedConsentReader: TelemetryConsentReader | null = null;

/**
 * Install the live consent reader the dispatcher asks before every send.
 * Called once, by the startup step that registers the telemetry channels.
 * Until it is called, nothing is sent.
 *
 * @param reader - Whether a channel is on now; `null` removes it.
 */
export function setTelemetryConsentReader(reader: TelemetryConsentReader | null): void {
  installedConsentReader = reader;
}

/** The live consent reader of each channel, named as the startup step names them. */
export interface TelemetryChannelReaders {
  readonly heartbeatOn: () => boolean;
  readonly installOn: () => boolean;
  readonly usageLive: () => boolean;
  readonly errorReportingOn: () => boolean;
  readonly aiMetadataOn: () => boolean;
}

/**
 * The consent reader the dispatcher asks: each channel answered by its own
 * live reader, and by nothing else.
 *
 * @param readers - Each channel's live reader.
 */
export function telemetryConsentReader(readers: TelemetryChannelReaders): TelemetryConsentReader {
  return (channel) => {
    switch (channel) {
      case 'heartbeat':
        return readers.heartbeatOn();
      case 'install':
        return readers.installOn();
      case 'usage':
        return readers.usageLive();
      case 'errorReporting':
        return readers.errorReportingOn();
      case 'aiMetadata':
        return readers.aiMetadataOn();
    }
  };
}

const warnedInProcess = new Set<string>();

/** Log an operator warning about the sink, once per process. */
function warnOnce(message: string): void {
  if (warnedInProcess.has(message)) return;
  warnedInProcess.add(message);
  logger.warn(`[Telemetry] ${message}`);
}

/**
 * Resolve the destinations once at startup, so a sink setting that sends
 * nowhere, or crosses the network unencrypted, is said in the log at boot
 * rather than only after the first consented event. Says nothing under a kill
 * switch, since nothing is sent then anyway.
 *
 * @param readEnv - The kill switches and sink variables; this server's own by default.
 * @param warn - Where the warning goes; the log, once per process, by default.
 */
export function checkTelemetrySinkAtBoot(
  readEnv: () => TelemetryEnv & TelemetrySinkEnv = () => env,
  warn: (message: string) => void = warnOnce
): void {
  const environment = readEnv();
  if (isTelemetryDisabledByEnv(environment)) return;
  const { warning } = resolveBuiltInDestinations(environment);
  if (warning) warn(warning);
}

/** What {@link createTelemetryDispatch} reads besides its arguments; tests replace them. */
export interface TelemetryDispatchDeps {
  /** The kill switches, debug mode and sink variables, read on every delivery. */
  readonly readEnv?: () => TelemetryEnv & TelemetrySinkEnv;
  /** Live channel consent; the installed reader by default. */
  readonly readConsent?: TelemetryConsentReader;
  /** `fetch`; the global by default. */
  readonly fetchImpl?: typeof fetch;
  /** The clock, for timestamps on payloads that carry none. */
  readonly now?: () => Date;
  /** Per-request timeout. Defaults to {@link TELEMETRY_SEND_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
  /** Where operator warnings go; each distinct one is said once. */
  readonly warn?: (message: string) => void;
  /** Where debug output goes; stderr by default. */
  readonly writeDebug?: (text: string) => void;
}

/** The registry name a payload claims, if it may come as `kind`. */
function nameFor(kind: TelemetryKind, payload: unknown): TelemetryRegistryName | null {
  if (kind === 'heartbeat') return 'heartbeat_sent';
  if (kind === 'install') return 'package_installed';
  const event =
    payload != null && typeof payload === 'object' ? (payload as { event?: unknown }).event : null;
  return isTelemetryIngestEventName(event) ? event : null;
}

/** Ask a reader; a reader that throws, or none, counts as no. */
function askConsent(reader: TelemetryConsentReader, channel: TelemetryChannel): boolean {
  try {
    return reader(channel) === true;
  } catch {
    return false;
  }
}

/** The requests that carry `items` to one destination. */
function encodeFor(
  destination: TelemetryDestination,
  kind: TelemetryKind,
  items: readonly CheckedTelemetry[],
  now: Date
): EncodedTelemetryRequest[] {
  switch (destination.format) {
    case 'dorkos':
      return encodeDorkosRequests(kind, items);
    case 'posthog':
      return encodePosthogRequests(destination, items, now);
  }
}

/**
 * Build a dispatcher. Production code uses {@link deliverTelemetry}; tests
 * build their own with fake edges.
 *
 * @param deps - The edges to read and send through.
 */
export function createTelemetryDispatch(deps: TelemetryDispatchDeps = {}): DeliverTelemetry {
  const readEnv = deps.readEnv ?? (() => env);
  const readConsent: TelemetryConsentReader =
    deps.readConsent ?? ((channel) => installedConsentReader?.(channel) === true);
  const now = deps.now ?? (() => new Date());
  const timeoutMs = deps.timeoutMs ?? TELEMETRY_SEND_TIMEOUT_MS;
  const warn = deps.warn ?? warnOnce;
  const writeDebug = deps.writeDebug ?? ((text: string) => void process.stderr.write(text));
  const warned = new Set<string>();

  const send = async (request: EncodedTelemetryRequest): Promise<void> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      await (deps.fetchImpl ?? fetch)(request.url, {
        method: 'POST',
        headers: request.headers,
        body: request.body,
        redirect: 'manual',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  return async (kind, payloads) => {
    try {
      const environment = readEnv();
      if (isTelemetryDisabledByEnv(environment)) return;
      const debug = isTelemetryDebugEnabled(environment);
      const printDrop = (name: string) => (paths: string[]) =>
        writeDebug(`[Telemetry] DORKOS_TELEMETRY_DEBUG: ${formatTelemetryDrop(name, paths)}\n`);

      const consent = new Map<TelemetryChannel, boolean>();
      const items: CheckedTelemetry[] = [];
      for (const payload of payloads) {
        const name = nameFor(kind, payload);
        if (name === null) {
          if (debug) printDrop(`an unlisted ${kind} payload`)(['(no registry entry)']);
          continue;
        }
        const checked = checkTelemetryPayload(name, payload, debug ? printDrop(name) : undefined);
        const channel = findTelemetryEntry(name)?.channel;
        if (checked === null || channel === undefined) continue;
        if (!consent.has(channel)) consent.set(channel, askConsent(readConsent, channel));
        if (!consent.get(channel)) continue;
        items.push({ name, payload: checked } as CheckedTelemetry);
      }
      if (items.length === 0) return;

      const { destinations, warning } = resolveBuiltInDestinations(environment);
      if (warning && !warned.has(warning)) {
        warned.add(warning);
        warn(warning);
      }
      const sentAt = now();
      const requests = destinations.flatMap((d) => encodeFor(d, kind, items, sentAt));

      if (debug) {
        if (requests.length === 0)
          writeDebug('[Telemetry] DORKOS_TELEMETRY_DEBUG: NOT sent, no destination is set.\n');
        for (const request of requests)
          writeDebug(
            `[Telemetry] DORKOS_TELEMETRY_DEBUG: NOT sent. Would POST to ${request.url}:\n${request.printable}\n`
          );
        return;
      }
      await Promise.allSettled(requests.map(send));
    } catch {
      // Telemetry must never fail user operations.
    }
  };
}

let defaultDispatch: DeliverTelemetry | null = null;

/**
 * Deliver telemetry through this server's own environment, consent reader and
 * `fetch`. See the module docs for every check it makes.
 *
 * @param kind - The shape of the payloads.
 * @param payloads - What the sender built; each is checked again here.
 */
export const deliverTelemetry: DeliverTelemetry = (kind, payloads) => {
  defaultDispatch ??= createTelemetryDispatch();
  return defaultDispatch(kind, payloads);
};
