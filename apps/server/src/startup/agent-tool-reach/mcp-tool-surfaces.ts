import { env } from '../../env.js';
import type { McpServerFactory } from '../../routes/mcp.js';
import { broadcastExtensionReloaded } from '../../routes/extensions.js';
import type { AgentToolDeps } from '../../services/core/agent-tool-kit/agent-tool-kit.js';
import { homeOf, resolveAgentHome } from '../../services/core/agent-identity/index.js';
import { createExternalMcpServer, externalMcpCallerFacts } from '../../services/core/mcp-server.js';
import { runtimeRegistry, type RuntimeRegistry } from '../../services/core/runtime-registry.js';
import { visibleRoomsForCaller } from '../../services/rooms/visible-rooms-for-caller.js';
import {
  mergeSessionMcpServers,
  toSdkMcpServers,
} from '../../services/runtimes/claude-code/mcp-server-config.js';
import { createDorkOsToolServer } from '../../services/runtimes/claude-code/mcp-tools/index.js';
import { inSessionLaunchOf, inSessionToolReach } from './in-session-tools.js';
import { resolveToolVisibilityFor } from '../../services/runtimes/shared/permission-tool-filter.js';
import { aggregateSessionList } from '../../services/session/catalog/aggregate-session-list.js';
import { createAccountToolReach } from './account-tool-reach.js';
import { createBuilderToolReach } from './builder-tool-reach.js';
import { createCoreToolReach } from './core-tool-reach.js';
import { createMeshToolReach } from './mesh-tool-reach.js';
import { createRelayToolReach } from './relay-tool-reach.js';
import { createTaskToolReach } from './task-tool-reach.js';
import type { ServerRefs } from '../server-refs.js';
import type { WireMcpTasksAndSkillsInput } from '../steps/mcp-tasks-skills.js';

type ToolSurfaceRefs = Pick<
  ServerRefs,
  | 'claudeRuntime'
  | 'taskStore'
  | 'taskRegistrar'
  | 'schedulerService'
  | 'relayCore'
  | 'adapterManager'
  | 'traceStore'
  | 'meshCore'
  | 'extensionManager'
  | 'mcpToolDeps'
  | 'agentMcpServerService'
  | 'capabilityRegistry'
  | 'marketplaceMcpDeps'
>;

type ToolSurfaceInput = Pick<
  WireMcpTasksAndSkillsInput,
  'dorkHome' | 'activityService' | 'approvalService' | 'roomBridges' | 'notifyDm' | 'roomService'
>;

/**
 * Compose the operator tool dependencies and per-caller external MCP server at boot.
 *
 * @param refs - Live startup references, including the registry populated later in boot.
 * @param built - Dependencies from the preceding startup steps.
 * @param runtimes - Registered runtimes used by the session inventory and operator tools.
 */
export function wireMcpToolSurfaces(
  refs: ToolSurfaceRefs,
  built: ToolSurfaceInput,
  runtimes: RuntimeRegistry = runtimeRegistry
): McpServerFactory {
  const { dorkHome, activityService, approvalService, roomBridges, notifyDm, roomService } = built;
  const deps: AgentToolDeps = {
    transcriptReader: {
      listSessions(projectDir) {
        // Keep the listing owner even when it returns zero rows or loses an account.
        // Session contents and raw listing errors stay on this side of the tool port.
        return Promise.all(
          runtimes.listRuntimes().map(async (runtime) => {
            try {
              const { sessions, warnings } = await aggregateSessionList({
                runtimes: [runtime],
                projectDir,
              });
              return { runtime: runtime.type, count: sessions.length, complete: !warnings.length };
            } catch {
              return { runtime: runtime.type, count: 0, complete: false };
            }
          })
        );
      },
    },
    defaultCwd: env.DORKOS_DEFAULT_CWD ?? process.cwd(),
    // Where `tasks_create` writes a global schedule's SKILL.md. Not optional:
    // a create that cannot find the skills root writes a row with no file
    // behind it, which is the orphan DOR-1568 closed.
    dorkHome,
    runtimeRegistry: runtimes,
    activityService,
    // The approval primitive the in-session hold (DOR-939) waits on, so a fresh
    // destructive capability call holds inline and resumes on the operator's yes.
    approvals: approvalService,
    ...(refs.taskStore && { taskStore: refs.taskStore }),
    // What the tasks tools reach in other domains, handed in (C9a).
    ...(refs.taskStore && { tasksReach: createTaskToolReach() }),
    // What `get_session_count` and `get_agent` read in other domains (C9b).
    coreReach: createCoreToolReach(),
    // What the chat-connection tools read in other domains (C9b).
    relayReach: createRelayToolReach(),
    // What the agent directory tools read in other domains (C9b).
    meshReach: createMeshToolReach(),
    // What create_extension reads in other domains: the deny helpers among them (C9b).
    extensionsReach: createBuilderToolReach(),
    // What update_agent_execution reaches to propose an agent's account (DOR-3591).
    accountReach: createAccountToolReach(),
    // The registrar is constructed later in boot. Resolve it at call time so
    // approved schedule changes reach the scheduler (DOR-1493).
    resolveTaskRegistrar: () => refs.taskRegistrar ?? null,
    // Read at call time for the same reason: the scheduler is built later.
    nextRunOf: (taskId) => refs.schedulerService?.getNextRun(taskId) ?? null,
    ...(refs.relayCore && { relayCore: refs.relayCore }),
    ...(refs.adapterManager && { adapterManager: refs.adapterManager }),
    ...(refs.adapterManager && { bindingStore: refs.adapterManager.getBindingStore() }),
    ...(refs.adapterManager && { bindingRouter: refs.adapterManager.getBindingRouter() }),
    bridgeStore: roomBridges,
    ...(refs.traceStore && { traceStore: refs.traceStore }),
    ...(refs.meshCore && { meshCore: refs.meshCore }),
    // `create_extension`, `reload_extensions`, `test_extension` and the rest:
    // without it an agent gets only `get_extension_api` in a chat, and every
    // extension tool on `/mcp` answers that the system is not available, so
    // no agent can build a mini app.
    ...(refs.extensionManager && { extensionManager: refs.extensionManager }),
    // What a reload tells every open app, so it loads the new bundle.
    announceExtensionsReloaded: broadcastExtensionReloaded,
    // The DorkOS-DM fallback, hoisted above so the notification pipeline's
    // relay channel shares this one seam rather than building a second.
    ...(notifyDm && { notifyDm }),
    // What the two sidebar-section capabilities check a room reference against
    // before they store one (DOR-2055). Scoped to the CALLER, resolved per
    // call, and failing closed — all three decisions live in the named unit,
    // with `rooms/__tests__/visible-rooms-for-caller.test.ts` driving it
    // against a real `RoomService`. It is a unit rather than a closure here
    // precisely so something executes it: as three lines of wiring, reverting
    // the caller resolution to the owner's left 712 tests green.
    listVisibleRooms: (caller) => visibleRoomsForCaller(roomService, caller),
  };
  refs.mcpToolDeps = deps;

  if (refs.claudeRuntime) {
    // Everything Claude Code's in-session server lists and calls, composed here so its glue
    // reaches nothing on the space side (C11). The registry and the marketplace are read
    // per query: both are populated later in boot.
    const reach = inSessionToolReach({
      deps,
      registry: () => refs.capabilityRegistry,
      marketplaceDeps: () => refs.marketplaceMcpDeps,
    });
    refs.claudeRuntime.setMcpServerFactory((session, sessionId, launch) =>
      // Managed servers first and `dorkos` last so it can never be shadowed —
      // the ordering guarantee lives in `mergeSessionMcpServers`
      // (spec `mcp-server-management` §6).
      mergeSessionMcpServers({
        // The agent's ENABLED managed servers, injected inline so no `.mcp.json`
        // is written. Keyed on the agent the session acts as — its own folder
        // even when it stands in a room worktree (DOR-2091) — so a non-agent or
        // refused session has no manifest and contributes nothing.
        managed: (() => {
          // None while the agent's own file waits for a person (DOR-3068).
          if (launch?.withholdAgentServers) return {};
          const agentDir = launch?.identity
            ? homeOf(launch.identity)
            : homeOf(resolveAgentHome(session.cwd));
          return agentDir && refs.agentMcpServerService
            ? toSdkMcpServers(refs.agentMcpServerService.injectableServersForCwd(agentDir))
            : {};
        })(),
        // Whose identity the tools act as, what is hidden and whether the
        // connection tools are listed, as the launch decided (defaults shared
        // with every other builder in `inSessionLaunchOf`).
        dorkos: createDorkOsToolServer(
          reach,
          inSessionLaunchOf(session, sessionId, {
            ...(launch?.identity ? { identity: launch.identity } : {}),
            ...(launch?.hiddenToolNames ? { hiddenToolNames: launch.hiddenToolNames } : {}),
            ...(launch?.connectorTools !== undefined
              ? { connectorTools: launch.connectorTools }
              : {}),
          })
        ),
      })
    );
  }

  return async (caller) => {
    // The server is rebuilt per request, so who is calling — the agent that
    // presented a token, the person the auth middleware verified, or neither
    // — is captured by the capability tool handlers it registers.
    //
    // What a Blocked permission hides from this caller (spec
    // `agent-permissions` D15): its own settings when it identified itself,
    // the install's defaults when it did not.
    // And what this caller's level refuses (member-checks §7.4), for the facts its calls carry.
    const visibility = await resolveToolVisibilityFor(
      caller.identity?.agentPath,
      { inactive: Boolean(caller.identity?.inactive) },
      externalMcpCallerFacts(caller)
    );
    return createExternalMcpServer(
      deps,
      refs.marketplaceMcpDeps,
      refs.capabilityRegistry,
      caller.identity,
      caller,
      caller.agentIdentityPresented,
      visibility.hiddenToolNames
    );
  };
}
