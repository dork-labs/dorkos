/**
 * Registry composition and catalog serialization for the Capability Registry
 * (spec `capability-registry`, task 2.1).
 *
 * {@link composeRegistry} folds every domain's capabilities into one immutable
 * runtime registry at boot, throwing on any structural conflict (duplicate ids,
 * duplicate surface names, misfiled ids) so an ambiguous surface can never
 * reach production. The registry captures the boot-time dependency bag and can
 * validate-and-invoke a capability by id or emit the serializable
 * {@link CapabilityCatalog} the self-description surfaces consume.
 *
 * The core is frozen at boot. On top of it sits one live layer: a running
 * extension may {@link CapabilityRegistry.contribute | contribute} tools while
 * it runs and remove them when it stops (DOR-2685). That layer lives in its own
 * reserved namespace (`ext_<id>`), is checked against the same claim tables as
 * the core, and is reached through the same gate.
 *
 * @module services/core/capabilities/registry
 */
import { assertNarrowDeclarations } from './declarations/narrow-declarations.js';
import { requireConfirmation } from './declarations/confirm-first.js';
import { isHeldForConfirmation, runTryingFirst } from './declarations/try-first.js';
import { SPACE_NOT_FOUND, spaceInCall } from './context/request-facts.js';
import type { SpaceInCall } from '@dorkos/shared/permissions';
import { assertHttpSurface } from './input-projection.js';
import { recordAudit, runAsAgent } from '../../record/audit/audit-trail.js';
import {
  EXTENSION_TOOL_UNAVAILABLE_CODE,
  EXTENSION_TOOL_UNAVAILABLE_MESSAGE,
  isExtensionCapabilityId,
  type CapabilityCatalog,
  type SerializedCapability,
} from '@dorkos/shared/capabilities';

import type {
  CapabilityDefinition,
  CapabilityDeps,
  CapabilityDomain,
} from './capability-definition.js';
import { CapabilityGateRefusal } from './tier-enforcement.js';
import { assertCallerProofs } from './trusted-caller.js';
import { personReadsPastArea } from './context/person-read.js';
import { callerBarContext } from './context/owner-authority.js';
import { agentScope, surfaceContext } from './context/surface.js';
import { notify } from './context/notify-observer.js';
import { connectorGateFacts, resolveCallPermission } from './permission-enforcement.js';
import { principalTurnOf } from './marked-turn-holds.js';
import { refuseSpend, spendPermission } from './spend-permission.js';
import { agentComputerActionRefusal, memberGateRuns } from '../agent-computer/hub-owned.js';
import {
  capabilityCaller,
  memberGate,
  memberSees,
  type CapabilityCallerFacts,
  type GateMember,
} from '../member-checks/member-gate.js';
import type { MemberCaller, MemberDirectory } from '../member-checks/member-directory.js';
import { viewOfCatalog, type MemberListFilter } from './context/member-list-filter.js';
import { preGateRefusal } from './pre-gate-refusals.js';
import { assertSubjectDeclared, subjectOfCall } from '../approvals/approval-subject.js';
import { cardSourceOf, escalateCall, wireRefusal } from './declarations/escalation.js';
import { approvalBoundTo, boundCallerOf, gateViewOf } from './declarations/gate-action.js';
import { isServerPrincipal } from '../../connectors/principal/server-principal.js';
import { isCapabilityAuthorityBinding } from '../../connectors/principal/capability-authority-binding.js';
import { CapabilityToolError } from './mcp-envelope.js';
import { withOutsideWordsReason } from './marked-turn-holds.js';
import {
  buildExtensionDefinitions,
  checkExtensionContribution,
  EXTENSION_DOMAIN_PREFIX,
  EXTENSION_TOOLS_AREA,
  type ExtensionContribution,
} from './extension-contribution.js';
import { markAfterDorkosTool } from './dorkos-tool-reads.js';
import { createPackageReviewContinuations } from './package-review/continuation.js';
import { computeCatalogVersion } from './catalog/version.js';
import { NO_SERVICES, refuseServiceOff, runningCatalog } from './declarations/requires.js';
export { computeCatalogVersion } from './catalog/version.js';
import { serializeCapability } from './catalog/serialize.js';
export { serializeCapability } from './catalog/serialize.js';

import type {
  CapabilityHandlerContext,
  CapabilityInvocationContext,
} from './context/invocation-context.js';
export type {
  CapabilityHandlerContext,
  CapabilityInvocationContext,
  CapabilityPreflightResult,
} from './context/invocation-context.js';

/**
 * Observer invoked after each capability invocation, for attribution and audit.
 *
 * Kept as an injected hook rather than a direct `ActivityService` dependency so
 * this module stays domain-free (see the module TSDoc on the dependency-free
 * spine). Boot wires it to the Activity feed; tests can assert on it directly.
 * It must never throw — {@link composeRegistry} does not guard the call site
 * beyond swallowing rejections, and an audit failure must not fail the call.
 */
export type CapabilityInvocationObserver = (event: {
  /** The capability that ran. */
  capability: CapabilityDefinition;
  /** The context the handler was invoked with. */
  context: CapabilityHandlerContext;
  /** Whether the handler completed without throwing. */
  ok: boolean;
  /**
   * For a person's read past an area Blocked for agents: the sign-in or
   * address the audit groups its rows by (DOR-4978). Opaque, and never in the
   * handler's context.
   */
  readGroup?: string;
  /**
   * What the handler threw, when it did. Lets the observer tell a refusal the
   * request tool passed on (a card raised, a request held back by its limits)
   * from a real failure.
   */
  error?: unknown;
}) => void;

/**
 * What {@link CapabilityRegistry.contribute} answers: a handle to take the
 * tools away again, or the reason nothing was added.
 */
export type ContributeResult =
  | {
      ok: true;
      /**
       * Take this contribution's tools away again. Idempotent: a second call,
       * or a call after the same owner contributed afresh, changes nothing.
       */
      remove(): void;
    }
  | { ok: false; reason: string };

/**
 * The runtime registry produced by {@link composeRegistry}: a frozen core plus
 * a live extension layer. Holds the composed capabilities plus the boot-time
 * dependency bag, and exposes lookup, validated invocation, and catalog
 * serialization.
 */
export interface CapabilityRegistry {
  /**
   * Every registered capability: the core in registration order, then each
   * live extension contribution in contribution order. A frozen array, rebuilt
   * only when a contribution is added or removed.
   */
  readonly capabilities: readonly CapabilityDefinition[];
  /**
   * Look up a capability by its `${domain}.${verb}` id.
   *
   * @param id - The capability id.
   * @returns The definition, or `undefined` if none is registered under `id`.
   */
  get(id: string): CapabilityDefinition | undefined;
  /**
   * The services this server runs, from the one fact boot hands in
   * (`CapabilityDeps.runningServices`); empty when none was handed in. Every
   * projection reads it through `capabilityRuns` (C9b).
   */
  runningServices?(): typeof NO_SERVICES;
  /**
   * Validate `input` against the capability's schema, ENFORCE ITS PERMISSION
   * TIER, invoke its handler with the captured dependency bag, and return the
   * plain typed output (see the result-wrapping seam note in
   * `capability-definition.ts`).
   *
   * The gate is inside this method rather than in front of it (DOR-467). It used
   * to sit in each transport adapter, which meant a surface was gated exactly as
   * long as somebody remembered to gate it — and one did not: the legacy
   * marketplace routes reached an uninstall with no tier check at all, which is
   * the path the seeded skill pack taught agents. A new adapter now inherits the
   * gate by calling this method, and the only way past it is a
   * {@link TrustedCaller}, which no wire payload can mint.
   *
   * @param id - The capability id to invoke.
   * @param input - Raw input; parsed against the capability's `input` schema.
   * @param context - Optional request-scoped context: who is calling, any
   *   approval token they presented, and whether they proved they may decide
   *   approvals. Omitting it invokes as an unidentified, untrusted caller — which
   *   is gated, because the TIER decides that, not the identity.
   * @returns The capability's plain output.
   * @throws A {@link CapabilityToolError} saying the tool is not available right
   *   now when `id` is in the extension namespace but not registered (its
   *   extension stopped or is restarting); if no other capability is registered
   *   under `id`; if `input` fails schema
   *   validation (a `ZodError`); if the context carries both a trusted marker and
   *   an agent identity; or, when the gate (tier and permission together) does
   *   not allow the call, a {@link CapabilityGateRefusal} carrying the payload to
   *   return to the caller.
   */
  invoke(id: string, input: unknown, context?: CapabilityInvocationContext): Promise<unknown>;
  /**
   * The member gate (spec `member-checks` §7.1) for a capability a route performs
   * itself (`authorizeCapability`), the same gate `invoke` runs: the space from the
   * one builder, the capability door's caller, every area the input names. `null`
   * where the gate does not run (an agent computer); otherwise allowed with the
   * member, or refused with what to tell the caller.
   *
   * @param id - The capability the caller is about to perform.
   * @param input - Raw input; its areas are read from the parsed value when it parses.
   * @param context - Who is calling.
   */
  memberGateFor(
    id: string,
    input: unknown,
    context: CapabilityInvocationContext
  ): MemberGateVerdict | null;
  /**
   * Produce the serializable catalog: every capability with its Zod schemas
   * converted to JSON Schema, a fresh `generatedAt`, and a stable
   * `catalogVersion` content hash.
   *
   * @returns The catalog snapshot.
   */
  catalog(): CapabilityCatalog;
  /**
   * The catalog as one caller is shown it (spec `member-checks` §7.4): every reader
   * but the API document asks this, with the caller the gate is handed for its calls.
   *
   * @param caller - The server-made caller.
   */
  catalogSeenBy(caller: MemberCaller): CapabilityCatalog;
  /**
   * Add one running extension's tools. Never throws: anything wrong comes back
   * as a refusal the caller reports on the extension.
   *
   * Refused, with nothing added, when the contribution is malformed, when its
   * owner already has a live contribution (remove that first — nothing is ever
   * replaced), or when any of its ids or MCP tool names is already claimed by
   * the core or by another contribution. All of one extension's tools are
   * added, or none are.
   *
   * @param contribution - The extension id, display name and tool specs.
   * @returns A handle whose `remove()` takes the tools away, or the refusal.
   */
  contribute(contribution: ExtensionContribution): ContributeResult;
  /**
   * Hear about every successful contribute and remove.
   *
   * @param listener - Called with the new surface version, a monotonically
   *   increasing integer, after each change. A listener that throws is logged
   *   and ignored.
   * @returns A function that stops the listener.
   */
  onChange(listener: (version: number) => void): () => void;
}

/** What the member gate answered for one call, as the registry hands it on. */
type MemberGateVerdict =
  | { readonly allowed: true; readonly member: GateMember }
  | {
      readonly allowed: false;
      readonly refusal: { readonly error: string; readonly code: string };
    };

/** The one no-filter value; made here, beside the role check, and nowhere else. */
const OFF_GATE = Object.freeze({ kind: 'off-gate' }) as MemberListFilter;

/**
 * The member filter for one list (spec `member-checks` §7.4): the member's view of
 * the space the call acts in, or no filter where the gate does not run (§5.3), which
 * is the only way the no-filter value is made. Build one per list and drop it after.
 *
 * @param caller - The server-made caller, as the gate is handed it.
 * @param space - The space the list is for; the one builder's by default.
 * @param directory - The directory to ask; the port's slot by default.
 */
export function memberListFilter(
  caller: MemberCaller,
  space: SpaceInCall | null = spaceInCall(),
  directory?: MemberDirectory
): MemberListFilter {
  return memberGateRuns()
    ? { kind: 'member', sees: memberSees(caller, space, directory) }
    : OFF_GATE;
}

/**
 * {@link memberListFilter} for a capability caller, built by `capabilityCaller` from
 * the facts its calls carry, as the gate's caller is, so a list and a call agree.
 *
 * @param facts - The capability context, or the facts its calls carry.
 */
export function capabilityListFilter(facts: CapabilityCallerFacts): MemberListFilter {
  return memberListFilter(capabilityCaller(facts));
}

/**
 * Compose one immutable {@link CapabilityRegistry} from the given domains,
 * capturing `deps` for invocation.
 *
 * Throws at startup — before any request is served — on any structural
 * conflict, so an ambiguous or misfiled surface fails the boot rather than
 * silently shadowing another:
 *
 * - a capability id that does not begin with its owning domain's name;
 * - a duplicate capability id across domains;
 * - a duplicate MCP tool name, CLI verb (+ optional subcommand), or HTTP
 *   method+path across any two capabilities;
 * - a domain named in the extension namespace (`ext_…`), or a capability that
 *   claims an extension `source` — both are the live layer's alone.
 *
 * @param domains - The service domains contributing capabilities.
 * @param deps - The boot-time service-dependency bag captured by the registry.
 * @param onInvocation - Optional observer called after every invocation, for
 *   attribution and audit. Omitted in tests and in the docs-only composer.
 * @param spaceOf - The space builder `invoke` calls on every call
 *   ({@link spaceInCall}). Item 15's routes add the input that names a team
 *   space; a test hands one that cannot resolve a space.
 * @returns The frozen, ready-to-serve registry. Its core never changes; only
 *   the extension layer does, through `contribute`.
 * @throws If any of the structural conflicts above is detected.
 */
export function composeRegistry(
  domains: readonly CapabilityDomain[],
  deps: CapabilityDeps,
  onInvocation?: CapabilityInvocationObserver,
  spaceOf: () => SpaceInCall | null = spaceInCall
): CapabilityRegistry {
  const packageReviews = createPackageReviewContinuations();
  /**
   * The member gate for one call, on every path that runs it (`invoke` and
   * `memberGateFor`), so both ask it the same way. Not on an agent computer (§5.3).
   * Its refusal line is written as the caller, the way the handler's writes are.
   */
  const gateMember = (
    capability: CapabilityDefinition,
    parsed: unknown,
    supplied: CapabilityInvocationContext,
    space: SpaceInCall
  ): MemberGateVerdict | null =>
    memberGateRuns()
      ? memberGate(capability, parsed, capabilityCaller(supplied), space, (line) =>
          runAsAgent(
            supplied.identity,
            supplied.sessionId,
            () => recordAudit(line),
            agentScope(supplied, capability)
          )
        )
      : null;
  const byId = new Map<string, CapabilityDefinition>();
  const mcpToolNames = new Map<string, string>();
  const cliVerbs = new Map<string, string>();
  const httpRoutes = new Map<string, string>();

  const claim = (table: Map<string, string>, key: string, id: string, label: string): void => {
    const existing = table.get(key);
    if (existing !== undefined) {
      throw new Error(
        `Capability registry: duplicate ${label} "${key}" declared by both "${existing}" and "${id}".`
      );
    }
    table.set(key, id);
  };

  for (const domain of domains) {
    if (domain.name.startsWith(EXTENSION_DOMAIN_PREFIX)) {
      throw new Error(
        `Capability registry: domain "${domain.name}" uses the "${EXTENSION_DOMAIN_PREFIX}" prefix, which is reserved for extension tools.`
      );
    }
    for (const capability of domain.capabilities) {
      const { id, surfaces } = capability;
      if (capability.source !== undefined) {
        throw new Error(
          `Capability registry: core capability "${id}" declares a source; only extension tools carry one.`
        );
      }

      // A cancel window or network reach lets a call skip a protection; only the
      // reviewed ids may declare one (`declarations/narrow-declarations.ts`).
      assertNarrowDeclarations(capability);
      assertSubjectDeclared(capability);
      if (!id.startsWith(`${domain.name}.`)) {
        throw new Error(
          `Capability registry: id "${id}" must be prefixed with its domain name "${domain.name}." (declared in domain "${domain.name}").`
        );
      }
      if (byId.has(id)) {
        throw new Error(`Capability registry: duplicate capability id "${id}".`);
      }
      byId.set(id, capability);

      if (surfaces.mcp) {
        claim(mcpToolNames, surfaces.mcp.toolName, id, 'MCP tool name');
      }
      if (surfaces.cli) {
        const key = surfaces.cli.subcommand
          ? `${surfaces.cli.verb} ${surfaces.cli.subcommand}`
          : surfaces.cli.verb;
        claim(cliVerbs, key, id, 'CLI verb');
      }
      if (surfaces.http) {
        assertHttpSurface(capability);
        claim(
          httpRoutes,
          `${surfaces.http.method.toUpperCase()} ${surfaces.http.path}`,
          id,
          'HTTP route'
        );
      }
    }
  }

  // Structural validation passed; now let each domain assert its own deps are
  // present so a registry composed with a domain's capabilities but missing that
  // domain's service handles fails fast at boot (spec `capability-registry`,
  // task 2.3), not on the first invoke.
  for (const domain of domains) {
    domain.assertDeps?.(deps);
  }

  const core: readonly CapabilityDefinition[] = Object.freeze(
    domains.flatMap((domain) => [...domain.capabilities])
  );

  // The live extension layer (DOR-2685). Kept apart from the core tables so a
  // contribution can be checked against both and removed without ever touching
  // a core claim. Map insertion order is contribution order.
  const contributions = new Map<string, readonly CapabilityDefinition[]>();
  const extensionById = new Map<string, CapabilityDefinition>();
  const extensionToolNames = new Set<string>();
  const listeners = new Set<(version: number) => void>();
  let capabilities = core;
  let surfaceVersion = 0;

  // The JSON-Schema serialization and the content hash are computed lazily and
  // reused until the capability list changes (spec §Performance — "catalog
  // serialization cached by content hash"). A contribute or remove drops the
  // cache, and the hash is recomputed from the whole list, so removing a
  // contribution returns `catalogVersion` to exactly what it was before. Only
  // `generatedAt` is refreshed per read, which keeps the timestamp honest.
  let serializedCache: { capabilities: SerializedCapability[]; catalogVersion: string } | undefined;

  const lookup = (id: string): CapabilityDefinition | undefined =>
    byId.get(id) ?? extensionById.get(id);

  /** Rebuild the live list, drop the catalog cache, and tell every listener. */
  const changed = (): void => {
    capabilities = Object.freeze([...core, ...[...contributions.values()].flat()]);
    serializedCache = undefined;
    surfaceVersion += 1;
    const version = surfaceVersion;
    for (const listener of [...listeners]) {
      try {
        listener(version);
      } catch (err) {
        deps.logger.warn('[capabilities] a registry change listener threw', {
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  const contribute = (contribution: ExtensionContribution): ContributeResult => {
    const checked = checkExtensionContribution(contribution);
    if (!checked.ok) return { ok: false, reason: checked.reason };
    const { owner, displayName } = checked.value;
    if (contributions.has(owner)) {
      return { ok: false, reason: `${displayName} already has tools registered` };
    }
    const definitions = Object.freeze(
      buildExtensionDefinitions(checked.value, EXTENSION_TOOLS_AREA)
    );
    // Check every claim before adding anything, so a refusal leaves the
    // registry exactly as it was: all of one extension's tools, or none.
    // While the id and tool-name rules hold, an extension's names cannot clash
    // with another extension's (the mapping is injective) and its ids cannot
    // clash with the core's (the `ext_` prefix is reserved); a core MCP tool
    // name, which is free-form, can. Every table is still consulted, so that
    // loosening a rule later fails closed instead of shadowing a tool.
    for (const definition of definitions) {
      if (lookup(definition.id)) {
        return { ok: false, reason: `"${definition.id}" is already registered` };
      }
      const toolName = definition.surfaces.mcp!.toolName;
      if (mcpToolNames.has(toolName) || extensionToolNames.has(toolName)) {
        return { ok: false, reason: `the tool name "${toolName}" is already taken` };
      }
    }
    for (const definition of definitions) {
      extensionById.set(definition.id, definition);
      extensionToolNames.add(definition.surfaces.mcp!.toolName);
    }
    contributions.set(owner, definitions);
    changed();

    let removed = false;
    return {
      ok: true,
      remove() {
        // Once only: the same owner may have contributed afresh since, and a
        // second call on this handle must never take that newer one away.
        if (removed) return;
        removed = true;
        contributions.delete(owner);
        for (const definition of definitions) {
          extensionById.delete(definition.id);
          extensionToolNames.delete(definition.surfaces.mcp!.toolName);
        }
        changed();
      },
    };
  };

  const registry: CapabilityRegistry = {
    get capabilities() {
      return capabilities;
    },
    get(id) {
      return lookup(id);
    },
    runningServices: () => deps.runningServices?.() ?? NO_SERVICES,
    contribute,
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    memberGateFor(id, input, context) {
      const capability = gateViewOf(lookup(id));
      if (!capability) {
        throw new Error(`Capability registry: no capability registered for id "${id}".`);
      }
      const space = spaceOf();
      if (!space) return { allowed: false, refusal: SPACE_NOT_FOUND };
      const parsed = capability.input.safeParse(input);
      return gateMember(
        capability,
        parsed.success ? parsed.data : input,
        { ...context, space },
        space
      );
    },
    async invoke(id, input, context) {
      // The space, from the one builder on every call; never the caller's (member-checks §5.2).
      // A named space that cannot be resolved is refused, never answered as private.
      const space = spaceOf();
      if (!space) throw new CapabilityToolError(SPACE_NOT_FOUND);
      // Gated by its old tool name when it declares one, for every consumer below (C9a).
      const capability = gateViewOf(lookup(id));
      if (!capability) {
        // A tool from a stopped or restarting extension is a normal moment,
        // not a wiring bug: an agent may still hold a tool list built while it
        // ran. Answer the way any tool error answers, so the agent reads why.
        if (isExtensionCapabilityId(id)) {
          throw new CapabilityToolError({
            error: EXTENSION_TOOL_UNAVAILABLE_MESSAGE,
            code: EXTENSION_TOOL_UNAVAILABLE_CODE,
          });
        }
        throw new Error(`Capability registry: no capability registered for id "${id}".`);
      }
      // What only the hub may do on an agent computer, and every action nobody
      // there could approve, is refused first, trusted callers included
      // (`agent-computer/hub-owned.ts`); so is what the wire table refuses a
      // call from an agent computer (`wire/wire-gate.ts`, W12).
      const sealed = agentComputerActionRefusal(capability) ?? wireRefusal(capability, context);
      if (sealed) throw new CapabilityGateRefusal({ outcome: 'denied', payload: sealed });
      // A service it needs is not running here: one named refusal, after the
      // hub's own, before anything else is decided (C9b, `declarations/requires.ts`).
      refuseServiceOff(capability, deps.runningServices?.());
      const supplied: CapabilityInvocationContext = { ...context, space };

      // The caller's proofs: a genuine trusted marker, never beside an agent
      // identity, and a person's proof for a person-only capability
      // (ADR 261123-170830), here inside the one gate so no door goes around it.
      assertCallerProofs(id, capability, supplied, input);
      // Behind a caller bar only with the mount's proof, or as the token's own chat (DOR-3040).
      const barContext = await callerBarContext(capability, supplied, deps);

      if (supplied.serverPrincipal !== undefined && !isServerPrincipal(supplied.serverPrincipal)) {
        throw new Error(
          `Capability registry: "${id}" was invoked with an unauthenticated server principal.`
        );
      }

      // Parse ONCE, then gate on exactly the value that will execute — defaults
      // applied, unknown keys stripped. The approval binds to a hash of this
      // value, so hashing anything else (the raw body, or a re-parse) would make
      // the binding cover something other than what runs.
      const parsed = capability.input.parse(input);
      // The member gate (member-checks §7.1): once, for every caller, trusted callers
      // included, on every area this call touches, before anything a refused caller
      // could learn from (`gateMember`).
      const gate = gateMember(capability, parsed, supplied, space);
      if (gate && !gate.allowed) throw new CapabilityToolError(gate.refusal);
      // Before the gate, so no level, card or saved "Always allow" reaches it
      // (DOR-4060). A trusted caller is the person at the app, never an agent.
      const early = supplied.trusted
        ? null
        : preGateRefusal(capability, parsed, {
            ...(supplied.sessionId ? { sessionId: supplied.sessionId } : {}),
            ...(supplied.cwd ? { cwd: supplied.cwd } : {}),
            ...(supplied.identity ? { agentPath: supplied.identity.agentPath } : {}),
          });
      if (early) throw new CapabilityGateRefusal({ outcome: 'denied', payload: early });
      // Its approval is bound to who is calling, so a call nobody is named for is refused here:
      // a card for it could only be answered in vain (`approvalBindsCaller`).
      const boundCaller = boundCallerOf(capability, supplied, deps);

      // Always a real object, so a handler can read `context.approval` without
      // guarding for an absent context on every call site. The adapter facts
      // and the caller ride through on either branch (`context/surface.ts`);
      // the space the call acts in is the registry's own answer, and the member
      // rides only on a call the member gate allowed.
      const surface = {
        ...surfaceContext(supplied),
        space,
        ...(gate?.allowed ? { member: gate.member } : {}),
        ...barContext,
      };
      let rememberPackageReview: ReturnType<typeof packageReviews.gate>['remember'] | undefined;
      const invocationContext: CapabilityHandlerContext = supplied.trusted
        ? { trusted: supplied.trusted, ...surface }
        : { ...(supplied.identity ? { identity: supplied.identity } : {}), ...surface };

      const preflight = capability.preflight
        ? await capability.preflight(deps, parsed, supplied)
        : undefined;
      if (preflight && !isCapabilityAuthorityBinding(preflight.authorityBinding)) {
        throw new Error(
          `Capability registry: "${id}" preflight returned an unauthenticated authority binding.`
        );
      }
      if (preflight) invocationContext.preflight = preflight;
      // Past the monthly limit, or on an outsider-marked turn: refused, no card.
      if (!supplied.trusted) refuseSpend(preflight?.spend);
      const spendAsk =
        !supplied.trusted && preflight?.spend?.kind === 'ask' ? preflight.spend : undefined;
      const spendAsks = spendAsk !== undefined;
      // Only the request tool forwards a token, to the action it asks for; see
      // `CapabilityDefinition.forwardsApproval`.
      if (capability.forwardsApproval) {
        if (supplied.approvalToken) invocationContext.approvalToken = supplied.approvalToken;
        if (supplied.retryChannel) invocationContext.retryChannel = supplied.retryChannel;
      }

      // An eligible destructive connected-app call waits out a cancel window
      // instead of raising a card (spec `trusted-by-default-flip` §5.6). It
      // runs only if nobody cancels, on a `hold` approval bound to the
      // preflight's authority; a cancel throws, and nothing runs.
      const windowed =
        preflight && !spendAsks && !supplied.approvalToken && capability.cancelWindow
          ? await capability.cancelWindow(deps, parsed, supplied, preflight)
          : undefined;
      const cancelWindow = typeof windowed === 'function' ? windowed : undefined;
      if (cancelWindow) invocationContext.approval = await cancelWindow();
      // Kept to the card for one reason only, which the card says (DOR-3242).
      const keptCardBecause = spendAsks
        ? ('spend' as const)
        : typeof windowed === 'object'
          ? windowed.keptCardBecause
          : undefined;
      const serviceAction =
        preflight?.approvalServiceAction && keptCardBecause
          ? {
              ...preflight.approvalServiceAction,
              keptCardBecause,
              ...(spendAsk ? { spend: spendAsk.card } : {}),
            }
          : preflight?.approvalServiceAction;

      // Existing trusted callers retain their ordinary bypass. A capability with
      // live preflight always reaches the tier gate, so destructive connector
      // execution still consumes a bound approval even for a trusted operator.
      if (!cancelWindow && (!supplied.trusted || preflight)) {
        // The permission, resolved fresh for THIS call (spec `agent-permissions`
        // D6). A trusted caller is a person, whom no agent permission governs, so
        // it passes `null` and the tier alone decides, exactly as before.
        const resolved = supplied.trusted
          ? null
          : await resolveCallPermission({
              action: capability,
              input: parsed,
              ...(supplied.identity ? { identity: supplied.identity } : {}),
              ...(supplied.sessionId ? { sessionId: supplied.sessionId } : {}),
              ...principalTurnOf(supplied.serverPrincipal),
              ...connectorGateFacts(preflight),
            });
        // The person's own read on a capability's REST path passes an area a
        // person Blocked for agents, and only that (DOR-4978, `personReadsPastArea`).
        const personRead = personReadsPastArea(capability, supplied, resolved);
        if (personRead) invocationContext.personRead = 'rest-proof';
        const areaPermission = personRead ? null : resolved;
        // Arguments that reach an action of their own are decided as it, exactly
        // where the hand-registered gate asks (DOR-3703), and what would change,
        // read from what is there now, for the card and the approval's binding
        // (DOR-2328, `describeApprovalChange`). Both in `declarations/escalation.ts`.
        const escalated = await escalateCall(deps, capability, parsed, areaPermission, supplied);
        const { change } = escalated;
        // A paid run that must ask does so at every level (DOR-4204 PR 2).
        const permission = spendAsks ? spendPermission(escalated.permission) : escalated.permission;
        // Named here rather than in the gate, which is synchronous (DOR-1929):
        // an action that can raise a card and declares its subject gets a card
        // that says WHICH thing it is about.
        // An action that names its own subject is bound to it too (DOR-5626).
        const named = await subjectOfCall(capability, deps, parsed, supplied);
        // A call that ended across the awaits above spends no token and runs nothing (C10-5d).
        supplied.signal?.throwIfAborted();
        const { decision, remember } = packageReviews.gate({
          // A read raises no card by its tier; a paid one that must ask does.
          action:
            spendAsks && escalated.action.tier === 'observe'
              ? { ...escalated.action, tier: 'act' }
              : escalated.action,
          input: parsed,
          permission,
          ...approvalBoundTo(named, boundCaller),
          ...(change !== undefined ? { change } : {}),
          ...(supplied.identity ? { identity: supplied.identity } : {}),
          ...(supplied.approvalToken ? { approvalToken: supplied.approvalToken } : {}),
          retryChannel: supplied.retryChannel ?? 'http-header',
          // Which MCP server built the call and which agent computer it came on (DOR-5711):
          // facts of this server, never of the input, so the card says where it came from.
          ...cardSourceOf(supplied),
          // Where a verdict decided after the in-session hold gave up should be
          // delivered (spec `approval-verdict-delivery`). The surface facts the
          // adapter already forwards, handed on as a delivery ADDRESS — the gate
          // reads nothing in it to decide anything. A sessionless surface (the
          // external `/mcp` server, HTTP) supplies none, which is exactly the set
          // with nowhere to deliver to.
          ...(supplied.sessionId
            ? {
                requestingSession: {
                  sessionId: supplied.sessionId,
                  ...(supplied.cwd ? { cwd: supplied.cwd } : {}),
                },
              }
            : {}),
          ...(preflight ? { connectorAuthority: preflight.authorityBinding.approvalScope } : {}),
          // A card the turn's outside words raised says so, unless it names a reason (DOR-3969).
          ...(serviceAction
            ? {
                serviceAction: withOutsideWordsReason(serviceAction, permission?.forOutsideWords),
              }
            : {}),
          // So the agent reads that it costs money, not only "set to ask" (DOR-4447).
          // `only` when nothing but the spend limit would raise this card: a read
          // (Ask lets reads through), or an `act` call its permission does not ask
          // about, and never a turn whose outside words would ask anyway. Only then
          // can a limit stop the asking.
          ...(spendAsk
            ? {
                spendAsk: {
                  reason: spendAsk.reason,
                  only:
                    !resolved?.forOutsideWords &&
                    (capability.tier === 'observe' ||
                      (capability.tier === 'act' && resolved?.state !== 'ask')),
                },
              }
            : {}),
          ...(supplied.blockedRequest ? { blockedRequest: supplied.blockedRequest } : {}),
        });
        escalated.note(decision);
        if (decision.outcome !== 'allowed') throw new CapabilityGateRefusal(decision);
        if (decision.approval) invocationContext.approval = decision.approval;
        // Unknown counts as a card: a permission that did not resolve never reads as allowed, and
        // a call a person said yes to, or a hold let through, stood a card (C9b-9). A plain
        // allow from the settings (`via: 'permission'`) did not.
        const stoodCard = decision.approval !== undefined && decision.approval.via !== 'permission';
        if (!permission || permission.state !== 'allowed' || stoodCard) {
          invocationContext.permissionAsked = true;
        }
        if (named.subject) invocationContext.subject = named.subject;
        rememberPackageReview = remember;
        if (change !== undefined) invocationContext.approvedChange = change;
      }

      // A held call runs only once the person confirmed it (ADR 261125-114705, decision 4); a hold
      // may wait on a lookup, and a call that ended meanwhile runs nothing.
      await requireConfirmation(capability, parsed, supplied.confirmed, deps, invocationContext);
      // Run as the caller (spec `audit-trail` PR2): an identified agent's call runs inside its own
      // audit scope: a write further down names the agent, never whoever started the turn.
      // A tool that hands an agent someone else's text marks the turn it ran in (DOR-3969). A
      // person's call on the HTTP API or the CLI names no agent's turn, so it marks nothing.
      const byAgent = supplied.mcpServer !== undefined || invocationContext.identity !== undefined;
      const run = async () => {
        const result = await runAsAgent(
          invocationContext.identity,
          supplied.sessionId,
          // A `tryFirst` handler may hold its own call (`declarations/try-first.ts`).
          () => runTryingFirst(capability, parsed, deps, invocationContext),
          agentScope(supplied, capability)
        );
        rememberPackageReview?.(result, invocationContext.approval);
        if (byAgent) markAfterDorkosTool(capability.id, invocationContext, result);
        return result;
      };

      // Reads with nobody named stay silent: there is nothing to attribute and a
      // read changes nothing. Every other call reaches the observer, identified
      // or not. A `destructive` one always did — the tier gate deliberately does
      // NOT audit an `allowed` call, so skipping it left an irreversible action
      // that RAN with an `approval_required` line and then silence. An
      // unidentified `act` now does too, because trusted-by-default makes it the
      // common case; the observer sends it to the audit log rather than the feed.
      // A person's read past a Blocked area is the exception: it is recorded (DOR-4978).
      const unnamed = !invocationContext.identity && !invocationContext.personRead;
      const silent = unnamed && capability.tier === 'observe';
      if (!onInvocation || silent) return run();

      // Report the outcome either way: a failed attempt by a named agent is
      // exactly as interesting to an audit trail as a successful one.
      try {
        const result = await run();
        notify(onInvocation, capability, invocationContext, supplied, true);
        return result;
      } catch (err) {
        // A call held for the person's confirm ran nothing; its commit reports itself.
        if (!isHeldForConfirmation(err))
          notify(onInvocation, capability, invocationContext, supplied, false, err);
        throw err;
      }
    },
    catalog() {
      if (!serializedCache) {
        // One entry that cannot be serialized is left out and logged rather
        // than throwing the whole catalog for everyone. `contribute` already
        // refuses an extension schema that cannot render; this is the second
        // wall, so no future entry can take discovery down either.
        const serialized = capabilities.flatMap((capability) => {
          try {
            return [serializeCapability(capability)];
          } catch (err) {
            deps.logger.error('[capabilities] a capability could not be serialized; left out', {
              capabilityId: capability.id,
              err: err instanceof Error ? err.message : String(err),
            });
            return [];
          }
        });
        serializedCache = {
          capabilities: serialized,
          catalogVersion: computeCatalogVersion(serialized),
        };
      }
      // A capability whose service is not running here is not in the catalog (C9b).
      return runningCatalog(serializedCache, capabilities, deps.runningServices?.());
    },
    catalogSeenBy(caller) {
      // The space the registry's gate reads, so the list and the call name one space.
      return viewOfCatalog(registry.catalog(), memberListFilter(caller, spaceOf()));
    },
  };

  return Object.freeze(registry);
}
