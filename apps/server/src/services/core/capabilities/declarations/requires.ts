/**
 * The services a capability needs running (`CapabilityDefinition.requires`,
 * C9b, architect A2): a capability that needs a service this server is not
 * running is not listed on either MCP server or in the catalog, and a call to
 * it answers one named refusal. Every projection reads the same answer.
 *
 * - **A closed list.** {@link CAPABILITY_SERVICES} is frozen, and compose
 *   refuses a name off it ({@link assertRequires}).
 * - **One fact.** Which services run is handed to the registry once, at boot
 *   (`CapabilityDeps.runningServices`). A hub or an agent computer starts no
 *   chat-connection manager even with Relay on: the same fact, not a second
 *   rule. A registry composed without the fact runs none of them, so a
 *   capability that needs one is never listed or run by accident.
 *
 * @module services/core/capabilities/declarations/requires
 */
import { isInternalCapability } from './internal-capabilities.js';
import type { CapabilityCatalog, SerializedCapability } from '@dorkos/shared/capabilities';
import type { CapabilityDefinition } from '../capability-definition.js';
import type { CapabilityRegistry } from '../registry.js';
import { CapabilityToolError } from '../mcp-envelope.js';
import { computeCatalogVersion } from '../catalog/version.js';

/**
 * The closed list of services, each with the words a call answers when it is
 * not running: off, and where to turn it on. One entry per service, so a
 * service is added with its own sentence or not at all, and the same sentence
 * answers over MCP and as the HTTP problem's detail (`routes/capability-refusals.ts`).
 */
const SERVICES = {
  // The chat-connection manager: Relay on, on a computer that runs agents (C9b-3).
  'chat-connections': {
    off: 'Chat connections are off. Turn on Agent messaging in Settings, under Tools.',
  },
  // Relay itself: on, and started, so boot handed in its core (C9b-4).
  relay: {
    off: 'Agent messaging is off. Turn it on in Settings, under Tools.',
  },
} as const satisfies Record<string, { readonly off: string }>;

/** One service a capability may need running. */
export type CapabilityService = keyof typeof SERVICES;

/** The services a capability may need running. Frozen: a group that needs another adds it, with its words. */
export const CAPABILITY_SERVICES: readonly CapabilityService[] = Object.freeze(
  Object.keys(SERVICES) as CapabilityService[]
);

const KNOWN = new Set<string>(CAPABILITY_SERVICES);

/**
 * What a call answers when `service` is not running: that it is off, and where
 * to turn it on.
 *
 * @param service - A service on {@link CAPABILITY_SERVICES}.
 */
export function serviceOffSentence(service: CapabilityService): string {
  return SERVICES[service].off;
}

/** The refusal code a call to a capability whose service is not running answers with. */
const SERVICE_NOT_RUNNING_CODE = 'SERVICE_NOT_RUNNING';

/**
 * Refuse a `requires` entry off the closed list.
 *
 * @param capability - The capability being composed.
 * @throws When it names a service DorkOS does not know.
 */
export function assertRequires(capability: Pick<CapabilityDefinition, 'id' | 'requires'>): void {
  for (const service of capability.requires ?? []) {
    if (!KNOWN.has(service)) {
      throw new Error(
        `Capability registry: "${capability.id}" requires "${service}", which is not a service.`
      );
    }
  }
}

/** Nothing runs: what a registry composed without the fact reads. */
export const NO_SERVICES: ReadonlySet<CapabilityService> = new Set();

/**
 * The first service a capability needs that is not running, or `undefined`
 * when it runs here.
 *
 * @param capability - The capability.
 * @param running - The services this server runs.
 */
function missingService(
  capability: Pick<CapabilityDefinition, 'requires'>,
  running: ReadonlySet<CapabilityService> | undefined
): CapabilityService | undefined {
  return capability.requires?.find((service) => !(running ?? NO_SERVICES).has(service));
}

/**
 * Whether a capability runs on this server: it needs no service, or every one
 * it needs is running. Read by every projection, so all of them agree.
 *
 * @param registry - The composed registry.
 * @param capability - The capability.
 */
export function capabilityRuns(
  registry: Pick<CapabilityRegistry, 'runningServices'>,
  capability: Pick<CapabilityDefinition, 'requires'>
): boolean {
  if (!capability.requires?.length) return true;
  return missingService(capability, registry.runningServices?.()) === undefined;
}

/**
 * The one refusal a call answers when a service it needs is not running.
 *
 * @param service - The service that is not running.
 * @internal Exported for testing.
 */
export function serviceNotRunningPayload(service: CapabilityService): {
  error: string;
  code: string;
  service: CapabilityService;
} {
  return { error: serviceOffSentence(service), code: SERVICE_NOT_RUNNING_CODE, service };
}

/**
 * Refuse a call, with the one named refusal, when a service it needs is not
 * running here. `registry.invoke` asks it right after the hub's own refusal.
 *
 * @param capability - The capability being invoked.
 * @param running - The services this server runs.
 * @throws A {@link CapabilityToolError} naming the service that is not running.
 */
export function refuseServiceOff(
  capability: Pick<CapabilityDefinition, 'requires'>,
  running: ReadonlySet<CapabilityService> | undefined
): void {
  const missing = missingService(capability, running);
  if (missing) throw new CapabilityToolError(serviceNotRunningPayload(missing));
}

/**
 * The catalog as this server lists it: every serialized entry but those whose
 * service is not running, with the version of what is listed and a fresh time.
 *
 * @param cache - Every capability serialized once, and that list's version.
 * @param capabilities - The registered capabilities, for what each requires.
 * @param running - The services this server runs.
 */
export function runningCatalog(
  cache: { capabilities: SerializedCapability[]; catalogVersion: string },
  capabilities: readonly CapabilityDefinition[],
  running: ReadonlySet<CapabilityService> | undefined
): CapabilityCatalog {
  // An internal capability is reached only as an inner call, so no catalog lists it (§5.11).
  const off = new Set<string>(
    capabilities
      .filter((c) => isInternalCapability(c.id) || missingService(c, running) !== undefined)
      .map((c) => c.id)
  );
  const listed = off.size ? cache.capabilities.filter((entry) => !off.has(entry.id)) : null;
  return {
    catalogVersion: listed ? computeCatalogVersion(listed) : cache.catalogVersion,
    generatedAt: new Date().toISOString(),
    capabilities: listed ?? cache.capabilities,
  };
}
