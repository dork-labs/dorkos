/**
 * DorkOS's tools for Claude Code's in-session server, composed at boot (spec
 * `computer-side-starts-alone` §5.1, C11).
 *
 * Claude Code's glue (`services/runtimes/claude-code/mcp-tools/`) speaks only
 * the Agent SDK and imports nothing from the space side. Everything it lists
 * and calls is handed to it from here, the composition root, as one
 * {@link InSessionToolReach}: the registry's in-session capabilities and, when
 * the launch says so, the principal-bound connection tools; each call run
 * through the tools port as an in-process caller, with the run its chat's entry
 * names at the call (C11-2b; an ended run's marker, C11-3), and from there through `invokeCapabilityAsMcpResult`
 * (the registry validates, gates, audits and invokes) under the caller facts
 * the session's calls always carried (`in-session-call.ts`); the in-session
 * hold; and the read-only `dorkos://` resources.
 *
 * @module startup/agent-tool-reach/in-session-tools
 */
import type { HomeResolution } from '@dorkos/shared/agent-facts';
import type { ToolNameTest } from '../../services/runtimes/shared/policy/turn-tools-held.js';
import { logger } from '../../lib/logger.js';
import type { PageCaller } from '../../lib/paging/caller-reader-key.js';
import type { AgentToolDeps } from '../../services/core/agent-tool-kit/agent-tool-kit.js';
import { homeOf, resolveAgentHome } from '../../services/core/agent-identity/index.js';
import type { CapabilityRegistry } from '../../services/core/capabilities/index.js';
import { registerDorkOsResources } from '../../services/core/mcp-resources/index.js';
import { composeDorkOsCapabilityRegistry } from '../../services/core/self-description/dorkos-registry.js';
import type { MarketplaceMcpDeps } from '../../services/marketplace-mcp/marketplace-mcp-tools.js';
import { chatTurnRunOf, type ChatTurnRun } from '../../services/session/turn-port/live-runs.js';
import {
  createDorkOsToolServer,
  type InSessionToolLaunch,
  type InSessionToolReach,
  type InSessionToolSession,
  type InSessionToolTurn,
} from '../../services/runtimes/claude-code/mcp-tools/index.js';
import { inProcessToolsPort } from './agent-tools-port.js';
import { inSessionCallFacts, inSessionHold } from './in-session-call.js';
import { directInSessionCall, sealedInSessionTools } from './in-session-tool-set.js';

/**
 * The caller facts and hold the in-session tools read, for the tests' MCP client.
 *
 * @internal Exported for testing.
 */
export type { InSessionCallFacts, InSessionCapabilityHold } from './in-session-call.js';
/**
 * The unsealed tool set and its search hints, for the tests that list and call it.
 *
 * @internal Exported for testing.
 */
export { inSessionCapabilityTools, searchHintSourceOf } from './in-session-tool-set.js';

/**
 * Who reads the registry through this session: its agent, or for a folder that
 * is some agent's but not this turn's, an agent nobody resolved (never the person).
 */
function readerOfHome(identity: HomeResolution): PageCaller {
  if (identity.kind === 'refused') return { agentIdentityPresented: true };
  const home = homeOf(identity);
  return home ? { identity: { agentPath: home } } : {};
}

/** No tool hidden from Claude Code's runtime: it is shown every tool its launch lists. */
const NOTHING_HIDDEN: ReadonlySet<string> = new Set();

/**
 * The run a call names: the one the session's chat entry names in this process
 * at the call (its running turn, or the marker of the turn that ended last,
 * C11-3), read under every id the chat may be known by (its runtime id first,
 * then the trigger id), with the id it was found under. The one place a call's
 * run is chosen. A helper's call names this run too, never the run that
 * registered it: once a newer turn starts, an older run's helpers name a run
 * that never registered them and are refused for good, even after that newer
 * turn ends (the strict later-helper rule, settled with Security for C11-3).
 */
function runOfTurn(turn: InSessionToolTurn): ({ sessionId: string } & ChatTurnRun) | undefined {
  for (const sessionId of [turn.session?.sdkSessionId, turn.sessionId]) {
    if (!sessionId) continue;
    const named = chatTurnRunOf(sessionId);
    if (named !== undefined) return { sessionId, ...named };
  }
  return undefined;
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
    const hold = inSessionHold(turn.session, deps.approvals);
    // The list, and a handle only `directInSessionCall` can call through: nothing in
    // `call` below can reach the registry except the port or that one function.
    const { tools, direct } = sealedInSessionTools(registry, {
      facts,
      hold,
      hidden: turn.hiddenToolNames,
      connectorTools: turn.connectorTools,
    });
    const identityPath = homeOf(turn.identity);
    // Whether the session's identity anchor is a registered agent is asked of
    // the registry, never of tool arguments. Read once per build, as the list's
    // eager set already is: an agent registered mid-session is picked up by the
    // next build, which a warm process makes for its next launch.
    const registered =
      identityPath !== undefined ? deps.meshCore?.getSubjectByPath(identityPath) : undefined;
    return {
      tools,
      // Through the tools port whenever the session's agent is registered, naming the
      // run read at the call (C11-2b). A call that finds no run here (a restart, no
      // turn yet) still goes through the port, which refuses it (C11-3).
      async call(name, args, signal, live) {
        const chat = turn.session?.sdkSessionId ?? turn.sessionId;
        const agentId = registered?.agentId;
        if (agentId === undefined)
          return directInSessionCall('no-registered-agent', direct, {
            name,
            args,
            signal,
            sessionId: chat,
          });
        const named = runOfTurn(turn);
        // A helper's call names its helper too (C11-3): the run rule then holds it to the
        // run it names, which must have registered that helper. With no run here (a
        // restart), the call names neither, and the rule refuses it for that.
        const run = {
          agentId,
          sessionId: named?.sessionId ?? chat ?? '',
          ...(named ? { runId: named.runId } : {}),
          ...(named && live?.helperId !== undefined ? { backgroundWorkId: live.helperId } : {}),
        };
        // Seen spawning inside the turn running now: a fork no run registered may count as its.
        const spawnedInRun =
          run.backgroundWorkId !== undefined &&
          named !== undefined &&
          !named.ended &&
          (live?.helperSpawnedAt ?? -1) >= named.heldAt;
        return inProcessToolsPort(registry).callInProcess(
          run,
          {
            transport: 'in-process',
            ...run,
            ...(spawnedInRun ? { helperSpawnedInRun: true as const } : {}),
            facts,
            ...(hold ? { hold } : {}),
            // Claude Code is shown every tool its launch lists; a Blocked one is the gate's.
            runtimeHiddenToolNames: NOTHING_HIDDEN,
            connectorTools: turn.connectorTools,
          },
          name,
          args,
          signal
        );
      },
      registeredAgent: registered !== undefined,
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
  readonly hiddenToolNames?: ToolNameTest;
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
    hiddenToolNames: decided.hiddenToolNames ?? new Set<string>(),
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
  hiddenToolNames: ToolNameTest = new Set<string>(),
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
