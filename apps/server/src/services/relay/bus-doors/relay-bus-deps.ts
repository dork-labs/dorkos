/**
 * What Relay's message and connection doors read (DOR-4978), and the helpers both
 * domains share: their deps, only where the Relay hand routes were mounted, and
 * the refusal they throw from the fixed table (`relay-bus-words.ts`).
 *
 * @module services/relay/bus-doors/relay-bus-deps
 */
import type { RelayCore } from '@dorkos/relay';

import {
  CapabilityToolError,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import type { AdapterManager } from '../adapter-manager.js';
import type { TraceStore } from '../trace-store.js';
import type { ResolverDeps } from '../subject-resolver.js';

/** Delivery traces, as the doors read them. */
export type RelayTraces = Pick<
  TraceStore,
  'getSpanByMessageId' | 'getTrace' | 'getMetrics' | 'getAdapterEvents' | 'getObservedChats'
>;

/** What the message doors read: the bus, and the traces when this server keeps them. */
export interface RelayBusDeps {
  /** The bus the hand routes held. */
  readonly relayCore: Pick<
    RelayCore,
    | 'listMessages'
    | 'getMessageDetail'
    | 'getDeliveryReceipt'
    | 'listEndpoints'
    | 'registerEndpoint'
    | 'unregisterEndpoint'
    | 'readInbox'
    | 'getDeadLetters'
    | 'removeDeadLetter'
    | 'getMetrics'
  >;
  /** Delivery traces, when this server keeps them. */
  readonly traceStore?: RelayTraces;
  /** Where an exchange's readable labels come from (`startup/.../route-door-deps.ts`). */
  readonly labelSources?: ResolverDeps;
  /**
   * Writes one audit row (the trail's `recordAudit`), handed over at boot since Relay may not
   * import the audit trail: removing dead letters records each removal.
   */
  readonly recordAudit?: (input: RecordAuditInput) => unknown;
}

/** What the connection doors read: the chat-connection manager, and the traces when kept. */
export interface RelayConnectionDoorDeps {
  /** The chat-connection manager the hand routes held. */
  readonly adapterManager: Pick<
    AdapterManager,
    | 'reload'
    | 'disable'
    | 'enable'
    | 'getAdapter'
    | 'resolveAdapterName'
    | 'getBindingStore'
    | 'getBindingRouter'
  >;
  /** Delivery traces, when this server keeps them. */
  readonly traceStore?: RelayTraces;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Relay's message doors on `/api/relay` (DOR-4978), while Relay runs. */
    relayBusDeps?: RelayBusDeps;
    /** Relay's connection doors on `/api/relay/adapters` (DOR-4978), while a manager runs. */
    relayConnectionDoorDeps?: RelayConnectionDoorDeps;
  }
}

/**
 * The message doors' deps. Their domain is composed on every server; while Relay is off
 * the `relay` precheck answers the `/api` 404 first, and a call that came another way
 * (an MCP client, `dorkos call`) is refused with the same answer.
 *
 * @param deps - The registry's deps.
 */
export function relayBusDepsOf(deps: CapabilityDeps): RelayBusDeps {
  if (!deps.relayBusDeps) refuseRelay('RELAY_OFF');
  return deps.relayBusDeps;
}

/**
 * The connection doors' deps, refused the same way while Relay or its chat-connection
 * manager is not running.
 *
 * @param deps - The registry's deps.
 */
export function relayConnectionDoorDepsOf(deps: CapabilityDeps): RelayConnectionDoorDeps {
  if (!deps.relayConnectionDoorDeps) refuseRelay('RELAY_OFF');
  return deps.relayConnectionDoorDeps;
}

/** The Relay route deps the doors are built from, as boot hands them over. */
interface RelayRouteDepsLike {
  readonly relayCore: RelayBusDeps['relayCore'];
  readonly traceStore?: RelayTraces;
  readonly adapterManager?: RelayConnectionDoorDeps['adapterManager'];
}

/**
 * The doors' deps, only where the Relay hand routes were mounted: the message
 * doors with Relay on and started, the connection doors where its
 * chat-connection manager started too. Elsewhere, none.
 *
 * @param relay - The Relay route deps, when Relay's routes are mounted.
 * @param labelSources - Where an exchange's readable labels come from.
 * @param recordAudit - Writes one audit row, for the doors that leave one.
 */
export function relayBusDepsFrom(
  relay: RelayRouteDepsLike | undefined,
  labelSources?: ResolverDeps,
  recordAudit?: RelayBusDeps['recordAudit']
): Pick<CapabilityDeps, 'relayBusDeps' | 'relayConnectionDoorDeps'> {
  if (!relay) return {};
  const { relayCore, traceStore, adapterManager } = relay;
  const traces = traceStore ? { traceStore } : {};
  return {
    relayBusDeps: {
      relayCore,
      ...traces,
      ...(labelSources && { labelSources }),
      ...(recordAudit && { recordAudit }),
    },
    ...(adapterManager && { relayConnectionDoorDeps: { adapterManager, ...traces } }),
  };
}

/**
 * Refuse with a code from the fixed table (`relay-bus-words.ts`).
 *
 * @param code - The tool code.
 * @param extra - Fields the refusal carries beside its sentence.
 */
export function refuseRelay(code: string, extra: Record<string, unknown> = {}): never {
  throw new CapabilityToolError({ code, error: code, ...extra });
}

/** Why these need no permission area. */
export const RELAY_BUS_AREA_NOTE =
  'reading and keeping Relay’s own message records, as the app’s Relay panel does';

/**
 * The delivery traces, or the hand routes' `404` when this server keeps none.
 *
 * @param traceStore - The traces the doors were handed, if any.
 */
export function tracesOf(traceStore: RelayTraces | undefined): RelayTraces {
  if (!traceStore) refuseRelay('RELAY_TRACING_OFF');
  return traceStore;
}
