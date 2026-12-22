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
 * 4. the destinations in force are resolved (`destinations.ts`): the built-in
 *    one, and the owner's own from the source the startup step installs
 *    ({@link setTelemetryDestinationSource}), secrets read at send time and a
 *    store that cannot be read failing closed. Each payload is encoded for
 *    each one, and every request is sent at once with a 3 s timeout and
 *    redirects refused (`redirect: 'manual'`), so a destination can never
 *    forward a payload or a key somewhere else.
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
  TELEMETRY_OWNER_TEST_CHANNEL,
  type TelemetryChannel,
  type TelemetryRegistryName,
} from '@dorkos/shared/telemetry-registry';
import type { TelemetryInstallFacts } from '@dorkos/shared/telemetry-envelope';

import { env } from '../../../env.js';
import { logger } from '../../../lib/logger.js';
import type { TelemetrySinkEnv } from './sink-env.js';
import {
  resolveBuiltInDestinations,
  resolveDestinations,
  type ConfiguredDestinations,
  type TelemetryDestination,
} from './destinations.js';
import { encodeDorkosRequests } from './formats/dorkos.js';
import { encodeOtlpRequests } from './formats/otlp.js';
import { encodePosthogRequests } from './formats/posthog.js';
import type {
  CheckedTelemetry,
  DeliverTelemetry,
  EncodedTelemetryRequest,
  TelemetryKind,
} from './telemetry-kinds.js';

/**
 * How long one request may take before it is abandoned.
 *
 * @internal Exported for testing.
 */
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

let installedInstallFacts: TelemetryInstallFacts | null = null;

/**
 * Install the operating system and install kind every enveloped event is
 * stamped with (DOR-5730). Called once, by the startup step, from
 * `process.platform` and the install-channel detection. Until it is called,
 * events go without them.
 *
 * @param facts - The two install facts; `null` removes them.
 */
export function setTelemetryInstallFacts(facts: TelemetryInstallFacts | null): void {
  installedInstallFacts = facts;
}

/**
 * An enveloped event with this server's own install facts, and never the
 * sender's: any `installOs`/`installChannel` it arrived with is dropped first,
 * so a value relayed from a browser never leaves.
 */
function withInstallFacts(payload: unknown, facts: TelemetryInstallFacts | null): unknown {
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const { installOs: _os, installChannel: _channel, ...rest } = payload as Record<string, unknown>;
  return facts
    ? { ...rest, installOs: facts.installOs, installChannel: facts.installChannel }
    : rest;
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
  readEnv: () => TelemetryDispatchEnv = () => env,
  warn: (message: string) => void = warnOnce
): void {
  const environment = readEnv();
  if (isTelemetryDisabledByEnv(environment)) return;
  const { warning } = resolveBuiltInDestinations(environment);
  if (warning) warn(warning);
}

/** Reads the owner's destinations for one send, secrets resolved. */
export type TelemetryDestinationSource = () => Promise<ConfiguredDestinations>;

let installedDestinationSource: TelemetryDestinationSource | null = null;

/**
 * Install where the owner's own destinations are read from: the destination
 * store, once boot has built it. Until then only the built-in destination is
 * in force, as before owners could add any.
 *
 * @param source - Reads the owner's destinations; `null` removes it.
 */
export function setTelemetryDestinationSource(source: TelemetryDestinationSource | null): void {
  installedDestinationSource = source;
}

/** No owner destinations, and dorkos.ai as the built-in one: before the store is wired. */
const NO_OWN_DESTINATIONS: ConfiguredDestinations = { alsoSendToDorkos: true, list: [] };

/** A store that could not be read sends to nothing it would have chosen: fail closed. */
const UNREADABLE_DESTINATIONS: ConfiguredDestinations = { alsoSendToDorkos: false, list: [] };

/** The env the dispatcher reads: the kill switches, debug mode, the sink and OTLP's switch. */
export type TelemetryDispatchEnv = TelemetryEnv &
  TelemetrySinkEnv & { readonly OTEL_SDK_DISABLED?: unknown };

/**
 * What {@link createTelemetryDispatch} reads besides its arguments; tests replace them.
 *
 * @internal Exported for testing.
 */
export interface TelemetryDispatchDeps {
  /** The kill switches, debug mode and sink variables, read on every delivery. */
  readonly readEnv?: () => TelemetryDispatchEnv;
  /** Live channel consent; the installed reader by default. */
  readonly readConsent?: TelemetryConsentReader;
  /** The owner's destinations; the installed source by default. */
  readonly readDestinations?: TelemetryDestinationSource;
  /** The install facts stamped on enveloped events; the installed ones by default. */
  readonly readInstallFacts?: () => TelemetryInstallFacts | null;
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

/**
 * The requests that carry `items` to one destination, in its format. The test
 * send uses it too, so a test goes out exactly as real data would.
 *
 * @param destination - Where they go.
 * @param kind - The shape of the payloads.
 * @param items - Payloads that passed their registry check.
 * @param now - The send time.
 */
export function encodeForDestination(
  destination: TelemetryDestination,
  kind: TelemetryKind,
  items: readonly CheckedTelemetry[],
  now: Date
): EncodedTelemetryRequest[] {
  switch (destination.format) {
    case 'dorkos':
      return encodeDorkosRequests(kind, items, destination.baseUrl);
    case 'posthog':
      return encodePosthogRequests(destination, items, now);
    case 'otlp':
      return encodeOtlpRequests(destination, items, now);
  }
}

/**
 * Build a dispatcher. Production code uses {@link deliverTelemetry}; tests
 * build their own with fake edges.
 *
 * @param deps - The edges to read and send through.
 * @internal Exported for testing.
 */
export function createTelemetryDispatch(deps: TelemetryDispatchDeps = {}): DeliverTelemetry {
  const readEnv = deps.readEnv ?? (() => env);
  const readConsent: TelemetryConsentReader =
    deps.readConsent ?? ((channel) => installedConsentReader?.(channel) === true);
  const readDestinations: TelemetryDestinationSource =
    deps.readDestinations ??
    (() => (installedDestinationSource ?? (async () => NO_OWN_DESTINATIONS))());
  const now = deps.now ?? (() => new Date());
  const readInstallFacts = deps.readInstallFacts ?? (() => installedInstallFacts);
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
      const facts = kind === 'events' ? readInstallFacts() : null;
      for (const sent of payloads) {
        const payload = kind === 'events' ? withInstallFacts(sent, facts) : sent;
        const name = nameFor(kind, payload);
        if (name === null) {
          if (debug) printDrop(`an unlisted ${kind} payload`)(['(no registry entry)']);
          continue;
        }
        const checked = checkTelemetryPayload(name, payload, debug ? printDrop(name) : undefined);
        const channel = findTelemetryEntry(name)?.channel;
        // The owner's test event never travels here: only its Test button sends it.
        if (checked === null || channel === undefined || channel === TELEMETRY_OWNER_TEST_CHANNEL)
          continue;
        if (!consent.has(channel)) consent.set(channel, askConsent(readConsent, channel));
        if (!consent.get(channel)) continue;
        items.push({ name, payload: checked } as CheckedTelemetry);
      }
      if (items.length === 0) return;

      let configured: ConfiguredDestinations;
      try {
        configured = await readDestinations();
      } catch {
        configured = UNREADABLE_DESTINATIONS;
      }
      const { destinations, warning } = resolveDestinations(environment, configured);
      if (warning && !warned.has(warning)) {
        warned.add(warning);
        warn(warning);
      }
      const sentAt = now();
      // One destination that cannot encode these payloads drops only itself, said once.
      const requests = destinations.flatMap((d) => {
        try {
          return encodeForDestination(d, kind, items, sentAt);
        } catch {
          const message = `The telemetry destination ${d.id} could not encode a send, so it was skipped.`;
          if (!warned.has(message)) {
            warned.add(message);
            warn(message);
          }
          return [];
        }
      });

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
