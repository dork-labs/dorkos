/**
 * The words the telemetry sink shares between its dispatcher and its formats
 * (DOR-5000).
 *
 * @module services/telemetry/sink/telemetry-kinds
 */
import type {
  TelemetryRegistryName,
  TelemetryWirePayloads,
} from '@dorkos/shared/telemetry-registry';

/**
 * The three shapes a sender hands over: the daily heartbeat, one marketplace
 * install event, or a batch of enveloped events (usage, crashes, AI runs).
 */
export type TelemetryKind = 'heartbeat' | 'install' | 'events';

/**
 * Hands payloads to every destination in force, after the kill switch, the
 * registry check and each payload's channel consent. Never throws.
 */
export type DeliverTelemetry = (kind: TelemetryKind, payloads: readonly unknown[]) => Promise<void>;

/** A payload that passed its registry check, named by its registry entry. */
export type CheckedTelemetry = {
  [N in TelemetryRegistryName]: { readonly name: N; readonly payload: TelemetryWirePayloads[N] };
}[TelemetryRegistryName];

/** One HTTP request a format built for one destination. */
export interface EncodedTelemetryRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** The body with every secret replaced, for debug output. */
  readonly printable: string;
}

/** The headers every telemetry request carries. */
export const JSON_HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'application/json',
};
