/**
 * DorkOS's tools for Claude Code's in-session server, composed at boot (spec
 * `computer-side-starts-alone` §5.1, C11).
 *
 * Claude Code's glue (`services/runtimes/claude-code/mcp-tools/`) speaks only
 * the Agent SDK and imports nothing from the space side. Everything it lists
 * and calls is handed to it from here, the composition root, as one
 * {@link InSessionToolReach}: the registry's in-session capabilities and, when
 * the launch says so, the principal-bound connection tools; each call run
 * through `invokeCapabilityAsMcpResult` (the registry validates, gates, audits
 * and invokes) under the caller facts the session's calls always carried; the
 * in-session hold; and the read-only `dorkos://` resources.
 *
 * @module startup/agent-tool-reach/in-session-tools
 */
import type { McpServerId } from '@dorkos/shared/capabilities';
import type { HomeResolution } from '@dorkos/shared/agent-facts';
import { logger } from '../../lib/logger.js';
import type { PageCaller } from '../../lib/paging/caller-reader-key.js';
import type { AgentToolDeps } from '../../services/core/agent-tool-kit/agent-tool-kit.js';
import {
  createInSessionContextResolver,
  homeOf,
  resolveAgentHome,
} from '../../services/core/agent-identity/index.js';
import type {
  CapabilityDefinition,
  CapabilityInvocationContext,
  CapabilityRegistry,
} from '../../services/core/capabilities/index.js';
import {
  capabilitiesForMcpServer,
  capabilityMcpInputObject,
  deriveMcpAnnotations,
  invokeCapabilityAsMcpResult,
  type InSessionSurface,
} from '../../services/core/capabilities/mcp-projection.js';
import type { CapabilityHoldSession } from '../../services/core/capabilities/capability-approval-hold.js';
import type { ApprovalService } from '../../services/core/approvals/index.js';
import { registerDorkOsResources } from '../../services/core/mcp-resources/index.js';
import { composeDorkOsCapabilityRegistry } from '../../services/core/self-description/dorkos-registry.js';
import {
  CONNECTOR_RUNTIME_CAPABILITY_IDS,
  readsCallerConnections,
} from '../../services/connectors/runtime-capability-scope.js';
import type { MarketplaceMcpDeps } from '../../services/marketplace-mcp/marketplace-mcp-tools.js';
import { inSessionCallerFacts } from '../../services/runtimes/agent-facts.js';
import {
  bindsOpenerWhenAvailable,
  requiresDocPrincipal,
} from '../../services/runtimes/doc-principal-policy.js';
import {
  createDorkOsToolServer,
  type InSessionTool,
  type InSessionToolLaunch,
  type InSessionToolReach,
  type InSessionToolSession,
  type InSessionToolSet,
  type InSessionToolTurn,
} from '../../services/runtimes/claude-code/mcp-tools/index.js';
import { searchHintFrom } from '../../services/runtimes/shared/tools/tool-exposure-policy.js';

/**
 * The in-session seam: the live session inline cards are rendered into, plus the
 * approval primitive a destructive hold waits on (DOR-939). Absent on the
 * external `/mcp` surface and in tests, which then keep the token/poll flow and
 * draw no cards (DOR-1004).
 */
export interface InSessionCapabilityHold {
  /** The live session whose event queue carries the inline cards. */
  session: CapabilityHoldSession;
  /**
   * The approval primitive — reads the card, waits for the decision, and owns the
   * single-delivery claim while it waits (spec `approval-verdict-delivery`).
   */
  approvals: Pick<
    ApprovalService,
    'awaitDecision' | 'getPending' | 'claimVerdictDelivery' | 'releaseVerdictDelivery'
  >;
  /**
   * Whether nobody can answer a card inside the current turn, read per call
   * (spec `agent-permissions` D6). Handed on to the hold, which then does not.
   */
  unattended?: () => boolean;
}

/** Resolves the caller facts one call carries, told the capability id and the call's signal. */
export type InSessionCallFacts = (
  capabilityId: string,
  signal?: AbortSignal
) => Promise<CapabilityInvocationContext | undefined>;

/** How {@link inSessionCapabilityTools} lists and calls. */
export interface InSessionCapabilityOptions {
  /** Which server's tool list to project; the in-session server's by default. */
  readonly transport?: McpServerId;
  /**
   * The caller facts each call carries, resolved per call. Omitted in tests and
   * introspection paths, which then invoke unattributed.
   */
  readonly facts?: InSessionCallFacts;
  /**
   * The in-session hold (DOR-939, DOR-1004). When present, a fresh destructive
   * ask HOLDS inline awaiting the person's decision and resumes on a grant, and a
   * capability declaring `inSessionCard` draws its card in the conversation.
   */
  readonly hold?: InSessionCapabilityHold;
  /** Tools left out of the list. Applies to the ordinary tools only. */
  readonly hidden?: ReadonlySet<string>;
  /** Whether to list the principal-bound connection tools after the ordinary ones. */
  readonly connectorTools?: boolean;
}

/**
 * What a capability's search hint is derived from: its title, or, for a tool
 * that moved off the hand gate, its description, as its hint always was (C9a).
 *
 * @param capability - The capability being listed.
 */
export function searchHintSourceOf(
  capability: Pick<CapabilityDefinition, 'title' | 'description' | 'surfaces'>
): string {
  return capability.surfaces.mcp?.searchHintFrom === 'description'
    ? capability.description
    : capability.title;
}

/** The per-call hold surface: the hold plus the SDK's signal for this call. */
function surfaceOf(
  hold: InSessionCapabilityHold | undefined,
  signal: AbortSignal | undefined
): InSessionSurface | undefined {
  if (!hold) return undefined;
  return {
    approvals: hold.approvals,
    session: hold.session,
    ...(hold.unattended ? { unattended: hold.unattended } : {}),
    ...(signal ? { signal } : {}),
  };
}

/**
 * The registry's tools for one in-session server: the capabilities advertised
 * on `transport` (minus the hidden ones), then, when asked, the principal-bound
 * connection tools, which declare no ordinary MCP surface and are listed under
 * their capability ids. Each listed tool carries the registry's full input
 * object, so unknown fields still reach validation, and each call runs through
 * the registry under the facts `options.facts` resolves for it.
 *
 * @param registry - The composed capability registry.
 * @param options - Which list, the caller facts, the hold and what to leave out.
 */
export function inSessionCapabilityTools(
  registry: CapabilityRegistry,
  options: InSessionCapabilityOptions = {}
): InSessionToolSet {
  const transport = options.transport ?? 'in-session';
  const hidden = options.hidden ?? new Set<string>();
  const ordinary = new Map<string, CapabilityDefinition>();
  const connector = new Map<string, CapabilityDefinition>();
  const tools: InSessionTool[] = [];
  for (const capability of capabilitiesForMcpServer(registry, transport)) {
    const name = capability.surfaces.mcp!.toolName;
    if (hidden.has(name)) continue;
    ordinary.set(name, capability);
    const searchHint = searchHintFrom(searchHintSourceOf(capability));
    tools.push({
      name,
      description: capability.description,
      inputSchema: capabilityMcpInputObject(capability),
      ...(searchHint ? { searchHint } : {}),
    });
  }
  for (const capabilityId of options.connectorTools ? CONNECTOR_RUNTIME_CAPABILITY_IDS : []) {
    const capability = registry.get(capabilityId);
    if (!capability) {
      throw new Error(`Connector runtime capability '${capabilityId}' is not registered.`);
    }
    connector.set(capability.id, capability);
    const searchHint = searchHintFrom(capability.title ?? capability.description);
    tools.push({
      name: capability.id,
      description: capability.description,
      inputSchema: capabilityMcpInputObject(capability),
      annotations: deriveMcpAnnotations(capability),
      ...(searchHint ? { searchHint } : {}),
    });
  }
  return {
    tools,
    async call(name, args, signal) {
      const listed = ordinary.get(name);
      if (listed) {
        return invokeCapabilityAsMcpResult(
          registry,
          listed.id,
          args,
          // The server this tool list belongs to rides along, so the request
          // tool reaches only what this surface lists (spec D8).
          { ...(await options.facts?.(listed.id, signal)), mcpServer: transport },
          surfaceOf(options.hold, signal)
        );
      }
      const principalBound = connector.get(name);
      if (!principalBound) throw new Error(`No in-session tool named ${name}.`);
      return invokeCapabilityAsMcpResult(
        registry,
        principalBound.id,
        args,
        await options.facts?.(principalBound.id, signal),
        surfaceOf(options.hold, signal)
      );
    },
  };
}

/**
 * Who reads the registry through this session: its agent, or for a folder that
 * is some agent's but not this turn's, an agent nobody resolved (never the person).
 */
function readerOfHome(identity: HomeResolution): PageCaller {
  if (identity.kind === 'refused') return { agentIdentityPresented: true };
  const home = homeOf(identity);
  return home ? { identity: { agentPath: home } } : {};
}

/**
 * The caller facts a session's calls carry (member-checks §7.4), resolved per
 * call: the session's agent, its chat, Claude Code's live facts of the chat,
 * and the turn's principal for the tools that act as it.
 *
 * @param turn - The server build, with the session read live.
 */
function inSessionCallFacts(
  turn: InSessionToolTurn
): (capabilityId: string, signal?: AbortSignal) => Promise<CapabilityInvocationContext> {
  const { session, sessionId } = turn;
  // One resolver for the whole server, so the session's identity is looked up
  // once and the list and every call cannot disagree about who is calling.
  const resolveContext = createInSessionContextResolver(turn.identity);
  return async (capabilityId, signal) => {
    const invocation: CapabilityInvocationContext = {
      ...inSessionCallerFacts(await resolveContext(), session, sessionId),
      ...turn.liveFacts(),
      ...(signal ? { signal } : {}),
    };
    const connectorTurn = session?.connectorTurn;
    if (!connectorTurn) return invocation;
    if (connectorTurn.isConnectorCapabilityId(capabilityId) || requiresDocPrincipal(capabilityId)) {
      signal?.throwIfAborted();
      const serverPrincipal = await connectorTurn.resolvePrincipal();
      signal?.throwIfAborted();
      return { ...invocation, serverPrincipal };
    }
    // `control_ui` records this agent as the opener of a session document it
    // opens, from the verified turn and never from its arguments. Optional: a
    // turn that cannot resolve one still drives the window, with no opener.
    if (bindsOpenerWhenAvailable(capabilityId)) {
      const serverPrincipal = await connectorTurn.resolvePrincipal().catch((err: unknown) => {
        logger.debug('[mcp-tools] control_ui runs without an opener: no turn principal', {
          error: err instanceof Error ? err.message : String(err),
        });
        return undefined;
      });
      signal?.throwIfAborted();
      return serverPrincipal ? { ...invocation, serverPrincipal } : invocation;
    }
    // `connector_recommend` reads the caller's own granted connections to say
    // what is already connected; without the principal it leaves that out.
    if (!turn.connectorTools || !readsCallerConnections(capabilityId)) return invocation;
    const serverPrincipal = await connectorTurn.resolvePrincipal().catch(() => undefined);
    return serverPrincipal ? { ...invocation, serverPrincipal } : invocation;
  };
}

/**
 * The in-session hold for a live session (DOR-939): only with BOTH a session
 * (an event queue to render the inline card into) and the approval primitive
 * can a fresh destructive call hold inline and resume. An unattended turn keeps
 * the seam but never holds: `unattended` is read per call, because one warm
 * session serves turns of both kinds (spec `agent-permissions` D6).
 */
function inSessionHold(
  session: InSessionToolSession | undefined,
  approvals: AgentToolDeps['approvals']
): InSessionCapabilityHold | undefined {
  if (!session || !approvals) return undefined;
  return { session, approvals, unattended: () => session.unattendedApprovals === true };
}

/** What boot composes the in-session tools from. */
export interface InSessionToolWiring {
  /** The shared tool dependencies. */
  readonly deps: AgentToolDeps;
  /**
   * The shared boot-composed registry, read when a server is built. When it
   * gives none, one is composed on the spot from `deps` and the marketplace deps.
   */
  readonly registry: () => CapabilityRegistry | null | undefined;
  /**
   * The marketplace dependency bundle, read when a server is built; `undefined`
   * when the marketplace surface is unavailable (relay disabled or not yet wired).
   */
  readonly marketplaceDeps: () => MarketplaceMcpDeps | undefined;
}

/**
 * Compose DorkOS's tools for Claude Code's in-session server.
 *
 * @param wiring - The tool dependencies and the registry and marketplace, read per build.
 */
export function inSessionToolReach(wiring: InSessionToolWiring): InSessionToolReach {
  const { deps } = wiring;
  return (turn) => {
    const marketplaceDeps = wiring.marketplaceDeps();
    const registry =
      wiring.registry() ??
      composeDorkOsCapabilityRegistry({
        logger,
        operatorDeps: deps,
        ...(marketplaceDeps && { marketplaceDeps }),
      });
    const facts = inSessionCallFacts(turn);
    const identityPath = homeOf(turn.identity);
    return {
      ...inSessionCapabilityTools(registry, {
        facts,
        hold: inSessionHold(turn.session, deps.approvals),
        hidden: turn.hiddenToolNames,
        connectorTools: turn.connectorTools,
      }),
      // Whether the session's identity anchor is a registered agent is asked of
      // the registry, never of tool arguments.
      registeredAgent:
        identityPath !== undefined && deps.meshCore?.getSubjectByPath(identityPath) !== undefined,
      registerResources(server) {
        // The same registration the external `/mcp` server performs, scoped to
        // THIS session's project rather than the server's default.
        registerDorkOsResources(
          server,
          deps,
          registry,
          turn.session?.cwd ?? deps.defaultCwd,
          // The agent resources leave out what this session's agent may not read (DOR-5300).
          readerOfHome(turn.identity),
          // The context a `list_capabilities` call here would carry (member-checks §7.4).
          () => facts('capabilities.list')
        );
      },
    };
  };
}

/** What a launch decided for the in-session server; each part left out takes its default. */
export interface InSessionLaunchDecisions {
  /** Whose identity the session carries (DOR-2091). Defaults to the anchor of `session.cwd`. */
  readonly identity?: HomeResolution;
  /** Tools this agent is not shown because they are Blocked. Defaults to none. */
  readonly hiddenToolNames?: ReadonlySet<string>;
  /**
   * Whether to list the connection tools (DOR-2685). Defaults to whether the
   * session holds a turn's connector context.
   */
  readonly connectorTools?: boolean;
}

/**
 * One build's launch, with the defaults every builder of the in-session server
 * shares: the runtime's per-query factory (`mcp-tool-surfaces.ts`) and
 * {@link composeDorkOsToolServer}, so the two cannot drift.
 *
 * @param session - The live session, or none for an introspection build.
 * @param sessionId - The trigger session id.
 * @param decided - What the launch decided, when it decided anything.
 */
export function inSessionLaunchOf(
  session: InSessionToolSession | undefined,
  sessionId: string | undefined,
  decided: InSessionLaunchDecisions = {}
): InSessionToolLaunch {
  return {
    ...(session ? { session } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    // The agent a room worktree belongs to, not the worktree (DOR-2091).
    identity: decided.identity ?? resolveAgentHome(session?.cwd),
    hiddenToolNames: decided.hiddenToolNames ?? new Set(),
    // From facts that hold for the whole session, so a staged warm-up and the
    // turn after it list the same tools (DOR-2685).
    connectorTools: decided.connectorTools ?? session?.connectorTurn !== undefined,
  };
}

/**
 * Build Claude Code's in-session `dorkos` server from its parts, with the same
 * launch defaults the runtime's per-query factory uses ({@link inSessionLaunchOf}).
 * Production builds through `wireMcpToolSurfaces`; tests and introspection call
 * this. The operator, marketplace and self-description tools come from the
 * shared boot-composed `registry` when passed, or one composed on the spot from
 * `deps` and `marketplaceDeps` when omitted.
 *
 * @internal Exported for tests and introspection; production is `wireMcpToolSurfaces`.
 * @param deps - Shared tool dependencies.
 * @param session - The live session, for inline cards, holds and its live facts.
 * @param sessionId - The trigger session id.
 * @param marketplaceDeps - The marketplace dependency bundle, or `undefined`.
 * @param registry - The shared boot-composed capability registry, or none.
 * @param hiddenToolNames - Tools this agent is not shown because they are Blocked.
 * @param launchIdentity - Whose identity the session carries, as the launch resolved
 *   it (DOR-2091). Defaults to the anchor of `session.cwd`.
 * @param connectorTools - Whether to list the connection tools, as the launch
 *   decided (DOR-2685). Defaults to whether the session holds a turn's connector context.
 */
export function composeDorkOsToolServer(
  deps: AgentToolDeps,
  session?: InSessionToolSession,
  sessionId?: string,
  marketplaceDeps?: MarketplaceMcpDeps,
  registry?: CapabilityRegistry | null,
  hiddenToolNames: ReadonlySet<string> = new Set(),
  launchIdentity?: HomeResolution,
  connectorTools?: boolean
) {
  return createDorkOsToolServer(
    inSessionToolReach({ deps, registry: () => registry, marketplaceDeps: () => marketplaceDeps }),
    inSessionLaunchOf(session, sessionId, {
      ...(launchIdentity ? { identity: launchIdentity } : {}),
      hiddenToolNames,
      ...(connectorTools !== undefined ? { connectorTools } : {}),
    })
  );
}
