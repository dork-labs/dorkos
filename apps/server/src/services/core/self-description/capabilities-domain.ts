/**
 * The self-description domain: one capability, `capabilities.list`, that returns
 * the live catalog of everything the registry exposes (spec `capability-registry`,
 * task 2.3), narrowed into a bounded page (filter, paginate, compact-by-default;
 * DOR-940) so a discovery call cannot overflow an agent's context.
 *
 * This domain is special: its capability reads the very registry it is composed
 * into. That self-reference is resolved with the late-binding dependency pattern —
 * the registry is written back onto the shared {@link CapabilityDeps} bag by
 * {@link composeDorkOsCapabilityRegistry} immediately after composition, before
 * any request is served. `catalog()` returns plain data (memoized by content
 * hash) and {@link projectCatalog} narrows it, so there is no recursion: composing
 * the registry never invokes a capability, and invoking `capabilities.list` only
 * reads already-serialized data.
 *
 * It lives OUTSIDE the registry spine (`services/core/capabilities/`) so that
 * spine stays domain-free (it imports no domain); this module, like the operator
 * and marketplace domains, migrates ONTO the spine.
 *
 * @module services/core/self-description/capabilities-domain
 */
import { defineCapability, type CapabilityDomain } from '../capabilities/capability-definition.js';
import type { CapabilityDeps, CapabilityRegistry } from '../capabilities/index.js';
import { capabilityCaller } from '../member-checks/member-gate.js';
import {
  listCapabilitiesInputSchema,
  listCapabilitiesResultSchema,
  projectCatalog,
} from './catalog-projection.js';

/**
 * Extend the shared dependency bag with the composed registry itself. Written
 * back by {@link composeDorkOsCapabilityRegistry} after composition (the
 * self-reference the catalog needs), so it is intentionally optional and asserted
 * at invoke time via {@link requireRegistry} rather than at compose time — the
 * registry does not exist yet while the bag is being captured.
 */
declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The composed registry, back-written after composition for self-description. */
    registry?: CapabilityRegistry;
  }
}

/**
 * Narrow the shared bag to the composed registry, throwing if `capabilities.list`
 * was invoked before the registry was back-written onto the bag (a wiring bug —
 * {@link composeDorkOsCapabilityRegistry} always sets it).
 *
 * @param deps - The registry's shared dependency bag.
 * @returns The composed registry.
 */
function requireRegistry(deps: CapabilityDeps): CapabilityRegistry {
  if (!deps.registry) {
    throw new Error(
      'capabilities.list invoked without the registry back-written onto the deps bag.'
    );
  }
  return deps.registry;
}

/**
 * The self-description domain. A single `observe`-tier capability, advertised as
 * the `list_capabilities` tool on both MCP servers and — through its `http`
 * surface — the `GET /api/capabilities/catalog` route. Its `invoke` returns the
 * live catalog of the composed registry.
 *
 * ## Absent from the catalog is not the same as untiered (DOR-509)
 *
 * The description once said tools outside the catalog "carry no permission
 * tier", which stopped being true at DOR-468 and told every model that a whole
 * half of the product runs unasked. Then it named the tool families still
 * registered by hand. They are all on the registry now (C9b), so the catalog is
 * the by-id surface for every DorkOS tool and that caveat is gone, as it said it
 * would be.
 */
export const capabilitiesDomain: CapabilityDomain = {
  name: 'capabilities',
  capabilities: [
    defineCapability({
      id: 'capabilities.list',
      title: 'List capabilities',
      description:
        'List the DorkOS capabilities you can invoke by id: the live, versioned catalog of every ' +
        'entry on the capability registry, each with its id, title, description, permission tier ' +
        '(observe/act/destructive), input/output JSON Schema, and the surfaces (MCP tool, CLI verb, ' +
        "HTTP route) it projects onto. Run any of them with `dorkos call <id> [--input '<json>']`. " +
        'A destructive tool advertises an `approvalToken` ' +
        'argument, which is how you can tell one from its own schema. Call this to find out what ' +
        'is invocable by capability id and at what tier. ' +
        'By default a call returns a compact entry per capability (id, title, tier, and a one line ' +
        'summary), bounded to a page, so discovery does not flood your context. Pass ' +
        "`detail:'full'` for the input and output JSON Schema, `domain` to keep one id prefix " +
        "(for example `domain:'mcp'`), `query` for a case insensitive substring over id, title, and " +
        'description, and `limit` with `cursor` to page. When a page is capped it says how many were ' +
        'left out and how to narrow.',
      tier: 'observe',
      area: null,
      areaNote: 'reading',
      input: listCapabilitiesInputSchema,
      output: listCapabilitiesResultSchema,
      surfaces: {
        mcp: {
          toolName: 'list_capabilities',
          servers: ['in-session', 'external'],
          readOnlyCarveOut: true,
          annotations: { idempotentHint: true },
        },
        http: { method: 'get', path: '/api/capabilities/catalog' },
      },
      // The caller's own view (member-checks §7.4), from the context itself, as the gate's caller is.
      invoke: async (deps, input, context) =>
        projectCatalog(requireRegistry(deps).catalogSeenBy(capabilityCaller(context)), input),
    }),
  ],
};
