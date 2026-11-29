/**
 * MCP tool server — composition root that assembles domain-specific tools
 * into a single SDK MCP server instance.
 *
 * @module services/runtimes/claude-code/mcp-tools
 */
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { bindsOpenerWhenAvailable, requiresDocPrincipal } from './doc-principal-policy.js';
import type { McpToolSession } from './types.js';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import { toolExposure, alwaysLoadedToolsFor, loadsAgentToAgentTools } from './tool-exposure.js';
import { DORKOS_MCP_SERVER_NAME } from '../../../core/tool-names/tool-names.js';
import { DORKOS_MCP_TOOL_TIMEOUT_MS } from './tool-timeout.js';
import { recordToolSurface } from './tool-surface.js';
import { getAccountTools } from './account-tools.js';
import { getSessionTools } from './session-tools.js';
import { runningPermissionMode } from './session-start-permission.js';
import {
  chosenFullAutonomy,
  gatePermissionMode,
  heldToACeiling,
  isPersonOnlyMode,
  neverAsks,
} from '../turn-permission.js';
import { STATUS_READ_MODES } from '../tool-gate/never-ask-status-reads.js';
import { getRelayTools } from './relay-tools.js';
import { resolveSenderIdentity } from './relay-helpers.js';
import { getAdapterTools } from './adapter-tools.js';
import { getBindingTools } from './binding-tools.js';
import { getTraceTools } from './trace-tools.js';
import { getMeshTools } from './mesh/mesh-tool-definitions.js';
import { getAgentTools } from './agent-tools.js';
import { getExtensionTools } from './extension-tools.js';
import {
  registerClaudeCapabilityTools,
  registerClaudeConnectorCapabilityTools,
} from './capability-mcp-tools.js';
import {
  homeOf,
  createInSessionContextResolver,
  resolveAgentHome,
} from '../../../core/agent-identity/index.js';
import type { AgentIdentity, HomeResolution } from '../../../core/agent-identity/index.js';
import type { PageCaller } from '../../../../lib/paging/caller-reader-key.js';
import {
  createHandToolReach,
  gateHandRegisteredMcpTools,
  type SdkMcpTool,
} from '../../../core/mcp-tool-gate.js';
import type { MarketplaceMcpDeps } from '../../../marketplace-mcp/marketplace-mcp-tools.js';
import type {
  CapabilityApprovalHold,
  CapabilityRegistry,
  HandToolReach,
} from '../../../core/capabilities/index.js';
import { composeDorkOsCapabilityRegistry } from '../../../core/self-description/dorkos-registry.js';
import { registerDorkOsResources } from '../../../core/mcp-resources/index.js';
import { logger } from '../../../../lib/logger.js';
import { readsCallerConnections } from '../../../connectors/runtime-capability-scope.js';

// Re-export the individual handlers and handler factories, which the per-domain
// tests import by name to exercise one handler without standing up a server.
//
// They used to also serve the external `/mcp` registration files. Those now import
// each domain's DEFINITIONS (name + description + input schema + handler together)
// straight from the domain module instead, so the tool is described once for both
// servers (DOR-499). Production reaches this barrel only for
// `createDorkOsToolServer`, from `apps/server/src/index.ts`.
export type { McpToolSession } from './types.js';
export { dorkosToolSurfaceOf } from './tool-surface.js';
export { createRelayListEndpointsHandler } from './relay-tools.js';
export { createRelayNotifyUserHandler } from './relay-notify-tools.js';
export {
  createRelayListAdaptersHandler,
  createRelayEnableAdapterHandler,
  createRelayDisableAdapterHandler,
  createRelayReloadAdaptersHandler,
} from './adapter-tools.js';
export {
  createBindingListHandler,
  createBindingCreateHandler,
  createBindingDeleteHandler,
  createBindingListSessionsHandler,
} from './binding-tools.js';
export { createRelayGetTraceHandler, createRelayGetMetricsHandler } from './trace-tools.js';
export { createCreateAgentHandler } from './agent-tools.js';
export {
  createMeshDiscoverHandler,
  createMeshRegisterHandler,
  createMeshListHandler,
  createMeshDenyHandler,
  createMeshUnregisterHandler,
  createMeshStatusHandler,
  createMeshInspectHandler,
  createMeshQueryTopologyHandler,
} from './mesh-tools.js';
export {
  createListExtensionsHandler,
  createGetExtensionErrorsHandler,
  createGetExtensionApiHandler,
  createCreateExtensionHandler,
  createReloadExtensionsHandler,
  createTestExtensionHandler,
} from './extension-tools.js';

/**
 * Whether the session's reads answer narrowed right now, read at call time: its turn runs where the
 * status reads run unasked (Never ask, Ask first, Accept edits: DOR-3971, DOR-4601), or it is set
 * to Never ask under a stricter hold. A read that hands back words a stranger may have chosen
 * leaves them out when it does.
 *
 * @param session - The live session, when the server has one.
 */
function turnNarrowsReads(session: McpToolSession | undefined): boolean {
  if (session === undefined) return false;
  const live = { ...session, permissionMode: session.permissionMode };
  return neverAsks(live) || STATUS_READ_MODES.has(gatePermissionMode(live) ?? '');
}

/**
 * Every hand-registered in-session tool, behind the tier gate.
 *
 * This is the whole hand-registered surface in one place, and the tier gate wraps
 * all of it (DOR-468): the wrap resolves each tool's tier eagerly, so a tool added
 * without one throws here rather than running ungated. The registry-generated tools
 * are deliberately NOT in this list — `registry.invoke` gates those from the
 * inside, and wrapping them twice would ask a person to approve one action twice.
 *
 * Exported so the gate's tests drive the SAME list the server builds. A test that
 * restated the domains would go green while a real domain quietly stopped being
 * gated, which is the exact failure this whole feature exists to stop.
 *
 * @param deps - Shared tool dependencies (relay, tasks, mesh, etc.).
 * @param options - Per-query session context; every field is absent on the
 *   introspection and unit-test paths, which then gate as an unidentified caller.
 * @returns The gated tool definitions.
 * @throws If any tool declares no tier in `MCP_TOOL_TIERS`.
 */
export function handRegisteredInSessionTools(
  deps: AgentToolDeps,
  options: HandRegisteredInSessionOptions = {}
): SdkMcpTool[] {
  return handRegisteredInSessionToolSet(deps, options).tools;
}

/** Per-query session context for {@link handRegisteredInSessionTools}. */
export interface HandRegisteredInSessionOptions {
  /** Per-query session: its directory, its canonical id, and its event queue. */
  session?: McpToolSession;
  /** Per-query trigger session id (DevTools read fallback). */
  sessionId?: string;
  /**
   * Whose identity this session carries (DOR-2091). Defaults to the anchor of
   * `session.cwd` itself; a launch passes the one it resolved, which also
   * knows who the turn is for.
   */
  identity?: HomeResolution;
  /** Resolves the calling agent for this session; see `mcp-tool-gate.ts`. */
  resolveContext?: () => Promise<{ identity?: AgentIdentity } | undefined>;
  /**
   * The in-session hold seam (DOR-1930).
   *
   * With it, a fresh destructive ask from one of these tools waits for the
   * operator and resumes in the same turn instead of ending the turn and
   * leaving the agent to be told by hand. Absent on the introspection and
   * unit-test paths, which keep the poll flow.
   */
  hold?: CapabilityApprovalHold;
}

/**
 * {@link handRegisteredInSessionTools}, plus the {@link HandToolReach} over the
 * same tools: the request tool reaches a tool through it even when a Blocked
 * permission leaves the tool out of the list (spec `agent-permissions` D8).
 *
 * @param deps - Shared tool dependencies (relay, tasks, mesh, etc.).
 * @param options - Per-query session context.
 * @returns The gated tools, the reach over their ungated definitions, and the
 *   session's eager-loading set, which the capability half reads too.
 */
export function handRegisteredInSessionToolSet(
  deps: AgentToolDeps,
  options: HandRegisteredInSessionOptions = {}
): { tools: SdkMcpTool[]; reach: HandToolReach; alwaysLoaded: ReadonlySet<string> } {
  const { session, sessionId, resolveContext, hold } = options;
  const identity = options.identity ?? resolveAgentHome(session?.cwd);
  // Resolve the caller's trusted Relay identity from the session's identity
  // anchor (its agent manifest), not from tool arguments — this is what relay
  // `from`/namespace access rules key on.
  const relayIdentity = resolveSenderIdentity(deps, session?.cwd, identity);
  const identityPath = homeOf(identity);
  // Who is proposing a schedule, for `tasks_create` (DOR-1394). Resolved at CALL
  // time for the same first-turn rekey reason as the DevTools id above, and it
  // reads the SAME two sources — an approval card that named a session the
  // person cannot open would be worse than one that names none. The identity
  // anchor is the agent-identity key, so it is what later resolves the
  // proposer's name — the agent's own directory even when the session stands
  // in its room worktree (DOR-2091).
  const resolveTaskProvenance =
    session || sessionId
      ? () => ({
          ...(session?.sdkSessionId || sessionId
            ? { sessionId: session?.sdkSessionId || sessionId }
            : {}),
          ...(identityPath ? { agentPath: identityPath } : {}),
          // Where the chat really stands, and every id its turn levels may be
          // kept under, so a task tool can tell a home from a linked worktree
          // and read the turn's real level (DOR-3703).
          ...(session?.cwd ? { cwd: session.cwd } : {}),
          turnSessionIds: [session?.sdkSessionId, sessionId].filter((id): id is string => !!id),
          // Read live, so run history leaves out what an unasked read must not (DOR-3971, DOR-4601).
          ...(turnNarrowsReads(session) ? { narrowedReads: true } : {}),
        })
      : undefined;

  // Where a verdict lands if a person answers an approval after the in-session
  // hold has already given up (spec `approval-verdict-delivery`). Read at CALL
  // time and from the SAME two sources as the task provenance above, for the same
  // first-turn rekey reason — an id captured at build time would address a
  // session that no longer answers. The directory rides along because a cold
  // start needs somewhere to resume, and the projector that would otherwise know
  // it is exactly what a restart destroys (the DOR-981 lesson).
  const resolveRequestingSession =
    session || sessionId
      ? () => {
          const id = session?.sdkSessionId || sessionId;
          if (!id) return undefined;
          return { sessionId: id, ...(session?.cwd ? { cwd: session.cwd } : {}) };
        }
      : undefined;

  // Which tools ride this session's turn-1 prompt (DOR-1337 / F8). The rule
  // lives in `loadsAgentToAgentTools` because `context-builder.ts` reads the
  // same one to decide whether to TELL the agent they are loaded, and the two
  // must not drift. `relayIdentity.agentId` comes from the registry lookup
  // above, keyed on `session.cwd`, so the model cannot assert its way in here.
  const alwaysLoaded = alwaysLoadedToolsFor(
    loadsAgentToAgentTools(relayIdentity.agentId !== undefined)
  );

  const raw: SdkMcpTool[] = [
    ...getAccountTools(deps, resolveTaskProvenance),
    // The caller is the session's identity anchor, so the Activity entry names
    // the agent that started the session, even from its room worktree. The
    // calling chat is what the new one says started it (spec
    // `flow-multiproject` §7.7), read at call time for the first-turn rekey
    // reason the task provenance above gives. So is the calling chat's live
    // permission mode, the ceiling of what it may start (spec
    // `inherited-start-permission`): read off the live session object at the
    // moment of the call, so a chat lowered mid-turn is held to its new level,
    // and as the mode its turn REALLY runs at (an Auto the model cannot do runs
    // at Default; see `runningPermissionMode`).
    ...getSessionTools(deps, () => {
      if (!identityPath) return undefined;
      const callingSession = session?.sdkSessionId || sessionId;
      // A chat SET to Full is read at Full (DOR-3394): a mark or a stranger's hold that
      // launched this turn lower does not lower what it may start.
      const chosenFull = session !== undefined && chosenFullAutonomy(session);
      const running = chosenFull
        ? (session?.turnLevelMode ?? session?.permissionMode)
        : runningPermissionMode(session);
      return {
        agentPath: identityPath,
        runtime: 'claude-code',
        ...(callingSession ? { sessionId: callingSession } : {}),
        ...(running ? { permissionMode: running } : {}),
        ...(chosenFull ? { chosenFull: true } : {}),
        // Set to "Never ask" even where a stricter ceiling holds the turn to Plan.
        ...(isPersonOnlyMode(session?.permissionMode) ? { neverAsks: true } : {}),
      };
    }),
    // The calling chat rides along so a note from a running beat is counted.
    ...getRelayTools(deps, {
      ...relayIdentity,
      sessionId: () => session?.sdkSessionId || sessionId,
    }),
    ...getAdapterTools(deps),
    ...getBindingTools(deps),
    ...getTraceTools(deps),
    // The roster's cursor is sealed to the agent this session speaks for (DOR-5480).
    ...getMeshTools(deps, () => readerOfHome(identity)),
    ...getAgentTools(deps),
    // The same provenance the task tools read: present in a session, so a
    // Trusted install approves an extension an agent at Full creates (ADR 261006-225605,
    // DOR-3440). A turn below Full, or under a ceiling, records no author (DOR-3068).
    ...getExtensionTools(
      deps,
      resolveTaskProvenance &&
        (() => ({
          ...resolveTaskProvenance(),
          ...(session && heldToACeiling(session) ? { ceilinged: true } : {}),
          ...(session && chosenFullAutonomy(session) ? { chosenFull: true } : {}),
        }))
    ),
  ];

  // Exposure is applied AFTER the gate, never before: the gate rebuilds each
  // tool's advertised input schema (it adds `approvalToken` to destructive ones),
  // so hinting the pre-gate definition would hint a schema the model never sees.
  return {
    tools: withToolExposure(
      gateHandRegisteredMcpTools(raw, resolveContext, hold, resolveRequestingSession),
      alwaysLoaded
    ),
    reach: createHandToolReach(raw, {
      // In session, where the UI tools exist, so a card can be surfaced.
      interactive: true,
      origin: 'session',
      ...(resolveRequestingSession ? { resolveRequestingSession } : {}),
    }),
    alwaysLoaded,
  };
}

/**
 * Attach each tool's loading policy and search hint, using the SDK's own factory.
 *
 * Rebuilt through `tool()` rather than by writing `_meta` here, because the meta
 * keys (`anthropic/alwaysLoad`, `anthropic/searchHint`) are the SDK's private
 * spelling of that contract — hand-writing them would pin this codebase to an
 * internal string. The hint source is the tool's own description, so nothing has
 * to be maintained per tool; see `tool-exposure.ts` for which tools load eagerly
 * and why the set is deliberately short.
 *
 * @param tools - Gated tool definitions.
 * @param alwaysLoaded - The eager-loading set for this session (see
 *   `tool-exposure.ts`: the standing set, plus the agent-to-agent four when the
 *   session is itself a registered agent).
 * @returns The same tools, carrying their exposure metadata.
 */
function withToolExposure(tools: SdkMcpTool[], alwaysLoaded: ReadonlySet<string>): SdkMcpTool[] {
  return tools.map((definition) => {
    const rebuilt = tool(
      definition.name,
      definition.description,
      definition.inputSchema,
      definition.handler as Parameters<typeof tool>[3],
      {
        ...toolExposure(definition.name, definition.description, alwaysLoaded),
        ...(definition.annotations ? { annotations: definition.annotations } : {}),
      }
    );
    return rebuilt as unknown as SdkMcpTool;
  });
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
 * Create the DorkOS MCP tool server with all registered tools.
 *
 * Called per SDK query (via `mcpServerFactory`) so each query gets a fresh
 * MCP server instance. When `session` is provided, UI tools emit real SSE
 * events and read actual state; without it, they use stubs (external MCP only).
 * The DevTools tools resolve their capture-buffer key at READ time — the
 * live session's `sdkSessionId`, falling back to the trigger `sessionId` —
 * because the first-turn canonical rekey moves the buffer mid-turn; without a
 * session or id those tools return a session-less error. `browser_screenshot`
 * additionally rides the session's event queue (the `ui_command` seam) to
 * reach the attached client with its capture request.
 *
 * The operator, marketplace, and self-description tools are generated from the
 * Capability Registry via {@link registerClaudeCapabilityTools}: the shared boot-composed
 * `registry` when passed, or one composed on the spot from `deps` +
 * `marketplaceDeps` when omitted (unit tests). The marketplace capabilities join
 * the registry only when `marketplaceDeps` is present — resolved lazily at the
 * `index.ts` call site (the per-query factory closure reads a binding populated
 * later in boot), so a relay-disabled instance simply omits those tools.
 *
 * The read-only `dorkos://` resources (sessions, agents, skills, capabilities)
 * are registered through the shared {@link registerDorkOsResources}, so this
 * server answers "what is the state of my world?" with the same four resources the
 * external `/mcp` server exposes. Session and skill reads are scoped to the
 * session's own working directory here, not the server's default project.
 *
 * @param deps - Shared tool dependencies (relay, tasks, mesh, etc.)
 * @param session - Per-query session for UI tool event emission and state access
 * @param sessionId - Per-query trigger session id (DevTools read fallback)
 * @param marketplaceDeps - Marketplace dependency bundle, or `undefined` when
 *   the marketplace surface is unavailable (relay disabled / not yet wired)
 * @param registry - The shared boot-composed capability registry. When omitted,
 *   one is composed on the spot from `deps` + `marketplaceDeps`.
 * @param hiddenToolNames - Tools this agent is not shown because their
 *   permission resolves to Blocked (spec `agent-permissions` D15). Left out of
 *   the list only; the gate refuses a Blocked call whatever the list says.
 * @param launchIdentity - Whose identity this session carries, as the launch resolved
 *   it (DOR-2091). Defaults to the anchor of `session.cwd`, which is right for
 *   every caller that is not a turn's launch.
 * @param connectorTools - Whether to list the principal-bound connector tools, decided by
 *   the launch from session-long facts (DOR-2685). Defaults to whether the
 *   session holds a turn's connector context, for callers that are not a launch.
 */
export function createDorkOsToolServer(
  deps: AgentToolDeps,
  session?: McpToolSession &
    Pick<import('../agent-types.js').AgentSession, 'connectorTurn' | 'unattendedApprovals'>,
  sessionId?: string,
  marketplaceDeps?: MarketplaceMcpDeps,
  registry?: CapabilityRegistry,
  hiddenToolNames: ReadonlySet<string> = new Set(),
  launchIdentity?: HomeResolution,
  connectorTools: boolean = session?.connectorTurn !== undefined
) {
  const identity = launchIdentity ?? resolveAgentHome(session?.cwd);
  // Operator + marketplace + self-description tools, all generated from the
  // Capability Registry (shared boot instance, or composed on the spot).
  const capabilityRegistry =
    registry ??
    composeDorkOsCapabilityRegistry({
      logger,
      operatorDeps: deps,
      ...(marketplaceDeps && { marketplaceDeps }),
    });
  // One resolver for both halves of the tool surface, so the session's identity is
  // looked up once and the two paths cannot disagree about who is calling.
  const resolveContext = createInSessionContextResolver(identity);
  // Read canonical session/cwd per call so resumable capabilities stay bound
  // to the invoking session after SDK rekey. Both tool halves share identity;
  // caller arguments never select these values.
  const resolveCapabilityContext = async (capabilityId: string, signal?: AbortSignal) => {
    const base = await resolveContext();
    const invokingSessionId = session?.sdkSessionId || sessionId;
    const invocation = {
      ...(base ?? {}),
      ...(invokingSessionId ? { sessionId: invokingSessionId } : {}),
      ...(session?.cwd ? { cwd: session.cwd } : {}),
      // Every id the chat's turn levels may be kept under, read live, for the tasks tools (C9a).
      turnSessionIds: [session?.sdkSessionId, sessionId].filter((id): id is string => !!id),
      // Read live: an unasked read leaves out words a stranger may have chosen (DOR-4601).
      ...(turnNarrowsReads(session) ? { narrowedReads: true as const } : {}),
      ...(signal ? { signal } : {}),
      // Forwarded by the registry only to the request tool. Read at call time,
      // so the set built below (after the hold) is the one handed on.
      handTools: hand.reach,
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
    if (!connectorTools || !readsCallerConnections(capabilityId)) return invocation;
    const serverPrincipal = await connectorTurn.resolvePrincipal().catch(() => undefined);
    return serverPrincipal ? { ...invocation, serverPrincipal } : invocation;
  };
  // The in-session hold seam (DOR-939): only with BOTH a live session (an event
  // queue to render the inline card into) and the approval primitive can a fresh
  // destructive call hold inline and resume. Absent either — the introspection
  // stub, a hermetic test — capabilities keep the token/poll flow untouched.
  //
  // An unattended turn (a scheduled run, a chat binding, a connector event)
  // keeps the seam but never holds: `unattended` is read per call, because one
  // warm session serves turns of both kinds (spec `agent-permissions` D6).
  const hold =
    session && deps.approvals
      ? {
          session,
          approvals: deps.approvals,
          unattended: () => session.unattendedApprovals === true,
        }
      : undefined;
  // The hand-registered half, built once for this query: the gated tools the
  // agent is shown, and the reach the request tool uses to ask past a Blocked
  // one that the list below leaves out (spec `agent-permissions` D8).
  const hand = handRegisteredInSessionToolSet(deps, {
    ...(session ? { session } : {}),
    ...(sessionId ? { sessionId } : {}),
    identity,
    resolveContext,
    // The same seam the registry tools get. Both halves of the tool surface can
    // wait for one person's decision — before this, `mesh_unregister` and
    // `tasks_delete` were the only gated tools that ended the turn and left the
    // agent uninformed (DOR-1930).
    ...(hold ? { hold } : {}),
  });
  const listed = hand.tools.filter((tool) => !hiddenToolNames.has(tool.name));
  const server = createSdkMcpServer({
    // Not a label: Claude Code qualifies every tool on this server as
    // `mcp__<name>__<tool>`, so this string is half of what the model must type
    // to call anything here. `tool-names.ts` owns it and the prompt blocks render
    // from the same constant (DOR-1292).
    name: DORKOS_MCP_SERVER_NAME,
    version: '1.0.0',
    // This server's OWN per-call ceiling (SDK 0.3.248), rather than whatever
    // `MCP_TOOL_TIMEOUT` the subprocess happened to inherit. It is long because
    // one call here legitimately waits on a person — see the constant's module,
    // which derives it from the approval hold and explains why the old
    // environment floor is gone rather than kept beside it.
    timeout: DORKOS_MCP_TOOL_TIMEOUT_MS,
    tools: listed,
  });

  const ordinaryEntries = registerClaudeCapabilityTools(
    server.instance,
    capabilityRegistry,
    'in-session',
    resolveCapabilityContext,
    hold,
    hand.alwaysLoaded,
    hiddenToolNames
  );

  // Listed on a launch's session-long answer, not on whether THIS build sees a
  // turn's connector context: a process warmed for a staged note is built with
  // none, and the turn after it with one, and the two must list the same
  // tools. Each call still resolves the turn's context when it runs.
  const connectorEntries = connectorTools
    ? registerClaudeConnectorCapabilityTools(
        server.instance,
        capabilityRegistry,
        resolveCapabilityContext,
        hold
      )
    : [];

  // What a fresh launch of this server would list, recorded against this
  // instance so the launch fingerprint's `toolSurface` pin can tell a warm
  // process that lists something else to relaunch before its next turn
  // (DOR-2685, `tool-surface.ts`). Nothing new reaches the CLI.
  recordToolSurface(server.instance, [
    ...listed.map((definition) => ({
      name: definition.name,
      description: definition.description,
      inputSchema: definition.inputSchema,
    })),
    ...ordinaryEntries,
    ...connectorEntries,
  ]);

  // The read-only `dorkos://` resources: the same registration the external
  // `/mcp` server performs, scoped to THIS session's project rather than the
  // server's default. `createSdkMcpServer` hands back a real `McpServer` that it
  // has not connected yet, so resources can be registered on it here.
  registerDorkOsResources(
    server.instance,
    deps,
    capabilityRegistry,
    session?.cwd ?? deps.defaultCwd,
    // The agent resources leave out what this session's agent may not read (DOR-5300).
    readerOfHome(identity)
  );

  return server;
}
