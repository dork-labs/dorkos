import { wireLocalBrowserProfiles } from './local-browser-wiring.js';
import type { OpenConfigAndDatabaseResult } from './config-and-database.js';
/**
 * Managed MCP servers, the external MCP server, the route dependency bag,
 * Tasks, and the skills projection watcher.
 *
 * Moved out of `index.ts` unchanged; it runs at the same point in `start()`.
 *
 * @module startup/steps/mcp-tasks-skills
 */
import { createPluginReloadActivityWriter } from '../../services/record/activity/plugin-reload-activity.js';
import { setProjectConfigActivity } from '../../services/runtimes/codex/app-server/project-config-activity.js';
import {
  createPluginRestartActivityWriter,
  createProjectConfigActivityWriter,
} from '../../services/record/activity/runtime-config-activity.js';
import { setCodexAccountFolderActivity } from '../../services/runtimes/codex/transport/account-folder-notice.js';
import { setRecordPorts } from '../../services/runs/records/index.js';
import { setPluginRestartActivity } from '../../services/runtimes/opencode/messaging/project-plugin-recheck.js';
import { AgentMcpOAuthService } from '../../services/mesh/agent-mcp-oauth-service.js';
import { localDialHost } from '@dorkos/shared/local-dial-host';
import { env } from '../../env.js';
import { logger } from '../../lib/logger.js';
import { notify } from '../../services/notifications/notification-service.js';
import { resumeAfterMcpSignin } from '../../services/mesh/mcp-signin-resume.js';
import { wakeChat } from '../../services/runs/index.js';
import { AgentMcpServerService } from '../../services/mesh/agent-mcp-server-service.js';
import { scrubAgentBrowserStateAtStartup } from '../../services/browser/agent-browser-guard.js';
import {
  claudeConfigFilesForThisServer,
  warnRiskyAgentBrowsers,
} from '../../services/browser/agent-browser-lint.js';
import { createMcpRevocationWatch } from '../../services/mesh/mcp-revocation.js';
import { coolDownMcpEvidence } from '../records/mcp-evidence-cooldown.js';
import { warmMcpOAuthTokens } from '../../services/mesh/warm-mcp-oauth-tokens.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { configManager } from '../../services/core/config-manager.js';
import type { HonoApiDeps } from '../../http/hono-api.js';
import { wireMcpToolSurfaces } from '../agent-tool-reach/mcp-tool-surfaces.js';
import { startTasks } from '../tasks.js';
import {
  startSkillsWatcher,
  startTurnEndReprojection,
} from '../../services/harness/skills-watcher.js';
import { DEFAULT_CWD } from '../../lib/resolve-root.js';
import { onProjectorTurnBoundary } from '../../services/session/session-state-projector.js';
import type { WireCoreStoresResult } from './core-stores.js';
import type { ClaimDataDirectoryResult } from './data-directory.js';
import type { WireConnectorEventsAndApprovalsResult } from './connector-events-approvals.js';
import type { WireRoomsResult } from './rooms.js';
import type { WireDocDeliveryResult } from './doc-delivery.js';
import type { WireTeamRoomAndRelayAdaptersResult } from './team-room-relay-adapters.js';
import type { StartSearchRelayAndMeshResult } from './search-relay-mesh.js';
import type { ServerRefs } from '../server-refs.js';
import { GlobalMcpStore } from '../../services/mesh/global-mcp/global-mcp-store.js';
import { sayReservedNameServers } from '../../services/mesh/global-mcp/global-mcp-reserved-name-notice.js';
import { GlobalMcpToolLedger } from '../../services/mesh/global-mcp/global-mcp-tools.js';
import { setGlobalMcpServerLookup } from '../../services/runtimes/claude-code/tool-gate/global-server-always-allow.js';
import { setMcpCandidateSources } from '../../services/core/permissions/mcp-trust/trusted-mcp-candidates.js';
import {
  mcpEndpointOf,
  recentMcpEndpoints,
} from '../../services/runtimes/shared/mcp-endpoints/mcp-endpoint-capture.js';
import { setMcpCaptureSessionKeys } from '../../services/runtimes/shared/tools/outside-text-tools.js';
import { primaryOf } from '../../services/session/resolution/session-key-registry.js';
import { setManagedServerNames } from '../../services/runtimes/claude-code/tool-gate/managed-server-deny.js';
import { credentialStore } from '../../services/core/credential-provider.js';

/** What {@link wireMcpTasksAndSkills} reads from the startup steps before it. */
export interface WireMcpTasksAndSkillsInput {
  db: OpenConfigAndDatabaseResult['db'];
  activityService: WireCoreStoresResult['activityService'];
  dorkHome: ClaimDataDirectoryResult['dorkHome'];
  PORT: number;
  approvalService: WireConnectorEventsAndApprovalsResult['approvalService'];
  roomBridges: WireRoomsResult['roomBridges'];
  notifyDm: WireTeamRoomAndRelayAdaptersResult['notifyDm'];
  roomService: WireRoomsResult['roomService'];
  connectorSignedIngress: WireConnectorEventsAndApprovalsResult['connectorSignedIngress'];
  docChannelHttp: WireConnectorEventsAndApprovalsResult['docChannelHttp'];
  docChannelMetrics: WireConnectorEventsAndApprovalsResult['docChannelMetrics'];
  docWorkReview: WireDocDeliveryResult['docWorkReview'];
  tasksEnabled: StartSearchRelayAndMeshResult['tasksEnabled'];
  schedulerConfig: StartSearchRelayAndMeshResult['schedulerConfig'];
  firing: StartSearchRelayAndMeshResult['firing'];
  agentPauses: WireCoreStoresResult['agentPauses'];
  mountedRouters: string[];
  connectorAccess: WireDocDeliveryResult['connectorAccess'];
  connectorOwner: WireCoreStoresResult['connectorOwner'];
}

/**
 * Wire the MCP servers, create the route dependencies, and start Tasks and the skills watcher.
 *
 * @param refs - The server's live references, which shutdown reads.
 * @param built - What the steps before this one built.
 */
export async function wireMcpTasksAndSkills(refs: ServerRefs, built: WireMcpTasksAndSkillsInput) {
  const {
    activityService,
    dorkHome,
    PORT,
    approvalService,
    connectorSignedIngress,
    docChannelHttp,
    docChannelMetrics,
    docWorkReview,
    tasksEnabled,
    schedulerConfig,
    firing,
    agentPauses,
    mountedRouters,
  } = built;
  // The MCP servers a person added for every agent (DOR-3213). Loaded before
  // any runtime asks for its servers; an unreadable file leaves the list empty
  // and says so, rather than keeping the server from starting.
  // Nothing they run may live where agents write: the data directory or any
  // agent's folder, read fresh at each check (Security's T7).
  const globalMcpServers = new GlobalMcpStore(dorkHome, credentialStore, {
    agentRoots: () => refs.meshCore?.agentRegistry.list().map((agent) => agent.projectPath) ?? [],
    logger,
  });
  await globalMcpServers.load().catch((err: unknown) => {
    logger.warn('[mcp-servers] could not read the MCP servers for every agent', {
      error: err instanceof Error ? err.message : String(err),
    });
  });
  // A server saved before its name was reserved no longer reaches agents
  // (DOR-3600): say so once in the Inbox, so the person can rename it (DOR-4262).
  sayReservedNameServers(globalMcpServers.list(), (server) => {
    void notify('mcp-server.reserved_name', { server });
  });
  // An "Always allow" on one of their tools stays with the agent that was
  // asked, never every agent (Security's T9).
  setGlobalMcpServerLookup((name) => globalMcpServers.has(name));
  // A running Claude Code chat refuses a server the agent no longer gets at its
  // next call, read fresh each time (DOR-3872).
  setManagedServerNames((agentDir) =>
    Object.keys(refs.agentMcpServerService?.injectableServersForCwd(agentDir) ?? {})
  );
  // A plugin reload that threw a conversation's prompt cache away leaves a line
  // in the feed — with what it cost and whether it waited first. Free reloads
  // stay silent (spec `plugin-reload-cache-cost`). Outside the mesh block below
  // on purpose: plugins reload on a host with no mesh too.
  if (refs.claudeRuntime) {
    refs.claudeRuntime.setPluginReloadActivity(createPluginReloadActivityWriter(activityService));
  }
  // A folder's own Codex settings that loaded at Full, by name (DOR-4408).
  setProjectConfigActivity(createProjectConfigActivityWriter(activityService));
  setCodexAccountFolderActivity((summary) => {
    void activityService.emit({
      actorType: 'system',
      actorLabel: 'DorkOS',
      category: 'system',
      eventType: 'codex_account_folder.nested',
      summary,
    });
  });
  // A computer's `activity` records (a secret file that appeared during a Codex
  // turn on macOS, DOR-4358; repo hooks, local settings or MCP servers a launch
  // paused, DOR-3298) are written to this feed by the run record's writers.
  setRecordPorts({ activity: activityService });
  // OpenCode restarted because a folder gained its own plugins in a turn (DOR-4412).
  setPluginRestartActivity(createPluginRestartActivityWriter(activityService));
  // Managed per-agent MCP servers (spec `mcp-server-management`). Constructed
  // once meshCore exists — the service resolves an agent id to its workspace
  // path through the mesh registry (the single instance, shared, ADR-0043) and
  // owns every read/write of `AgentManifest.mcpServers`. Wired into both the
  // claude-code injection factory below and the `mcp.*` capability domain.
  if (refs.meshCore) {
    // Managed-MCP OAuth engine (DOR-942): owns the OAuth lifecycle for an agent's
    // OAuth-protected servers and holds the synchronous access-token cache the
    // injection path reads. The loopback callback lands on this host, so its
    // `redirect_uri` is the bound loopback host at the listen port — see the
    // `callbackBaseUrl` note just below for why that is not a literal 127.0.0.1.
    refs.agentMcpOAuthService = new AgentMcpOAuthService({
      dorkHome,
      // The loopback callback is opened by the operator's own browser (the OAuth
      // provider 302s to it), so its host must be one the browser can actually
      // dial — the bind host, not a hardcoded `127.0.0.1`. When `DORKOS_HOST` is
      // `localhost` and resolves to `::1` (macOS), a `127.0.0.1` callback is
      // refused. `localDialHost` is the same binding-vs-dialing fix the connector
      // `localOrigin` above already applies (the connections browser spec proved
      // it matters); the callback route still enforces loopback-only.
      callbackBaseUrl: `http://${localDialHost(env.DORKOS_HOST)}:${PORT}`,
      logger,
      // Dial the server with the token a sign-in just produced (DOR-1003). It
      // answers both "how many tools did the operator just unlock?" and "does the
      // token DorkOS holds actually work?" — the second is what stops a stale
      // stored grant reporting "already connected". Resolved through the closure
      // rather than passed by value because the service that probes is
      // constructed on the next statement, with THIS engine as its token
      // provider; before then there is nothing to ask, and no opinion is the
      // right answer.
      probe: async (target) => {
        if (!refs.agentMcpServerService) return { ok: false };
        return refs.agentMcpServerService.test(target.agentId, target.serverName);
      },
      // Bring the agent back the moment a sign-in it asked for lands (DOR-1004).
      // Only flows that BEGAN inside a session carry one to resume, so a sign-in
      // started from the settings panel or the external `/mcp` server triggers
      // nothing. Detached deliberately: the caller is the loopback callback the
      // operator's browser is waiting on, and their "you can close this tab" page
      // must not wait on a model — or turn into an error because a turn could not
      // start. `resumeAfterMcpSignin` only saves a wake, and never throws.
      onSigninConnected: (event) => resumeAfterMcpSignin(event, wakeChat),
    });
    // A saved browser session from before DOR-3196 or DOR-3957 loses any Cloud
    // or DorkOS sign-in now, not only when an agent browser next loads it.
    if (scrubAgentBrowserStateAtStartup() === 'scrubbed')
      logger.info(
        '[agent-browser] removed DorkOS and DorkOS Cloud sign-ins from the saved browser session'
      );
    // Browser servers Claude Code loads by itself get none of that (DOR-3957): say
    // so. A warning only, so nothing here may stop the server starting.
    try {
      warnRiskyAgentBrowsers(
        {
          agentPaths: refs.meshCore.agentRegistry.list().map((agent) => agent.projectPath),
          claudeConfigFiles: claudeConfigFilesForThisServer(),
        },
        logger
      );
    } catch {
      // No account list or registry yet: the mesh scan still warns per folder.
    }
    refs.agentMcpServerService = new AgentMcpServerService({
      agents: refs.meshCore.agentRegistry,
      logger,
      // The servers a person added for every agent (DOR-3213), merged under each
      // agent's own at injection.
      globalServers: globalMcpServers,
      // The injection path merges `Authorization: Bearer <token>` into http/sse
      // entries iff this returns a live token — withholds otherwise (needs-auth).
      tokenProvider: refs.agentMcpOAuthService,
    });
    // The MCP servers a person can trust (spec `fewer-asks` §7.2): the configs DorkOS holds, as
    // each agent gets them. Read when the Permissions page asks.
    setMcpCaptureSessionKeys(primaryOf);
    const injectedServers = refs.agentMcpServerService;
    const agentList = refs.meshCore.agentRegistry;
    setMcpCandidateSources({
      endpointOf: mcpEndpointOf,
      recent: recentMcpEndpoints,
      globalServers: () =>
        globalMcpServers.list().flatMap(({ name }) => {
          const connection = globalMcpServers.connectionToCheck(name);
          return connection ? [{ name, connection }] : [];
        }),
      agentServers: () =>
        agentList.list().map((agent) => ({
          cwd: agent.projectPath,
          servers: injectedServers.injectableServersForCwd(agent.projectPath),
        })),
    });
    // A managed server that refuses the token DorkOS injected flips its row back
    // to needs-auth and draws the sign-in card in the conversation the person hit
    // it in (DOR-981). Wired only for claude-code, because its per-turn MCP status
    // snapshot is the only place a runtime tells DorkOS a server did not come up;
    // the other runtimes report no such thing yet, so nothing is claimed for them.
    const oauthForRevocation = refs.agentMcpOAuthService;
    const serversForRevocation = refs.agentMcpServerService;
    const revocationWatch = createMcpRevocationWatch({
      oauth: oauthForRevocation,
      servers: serversForRevocation,
      // The SAME probe the sign-in engine and the settings panel's Test button
      // use: it dials the server through the connection a turn would use,
      // bearer included. It is the arbiter here — the runtime's report only
      // decides whether to run it (DOR-981).
      probe: (target) => serversForRevocation.test(target.agentId, target.serverName),
      logger,
    });
    refs.claudeRuntime?.setMcpAuthEvidence(revocationWatch);
    // Another computer's evidence starts the same probe, on its run's own agent, at most
    // once a minute per agent and server (W14), whether or not this home runs Claude Code.
    setRecordPorts({ mcpEvidence: coolDownMcpEvidence(revocationWatch) });
    // Deleting an agent takes its MCP sign-ins with it (DOR-986): stored tokens,
    // dynamic client registrations, cached bearers and their refresh timers. The
    // manifest is already gone when this fires, so the sweep is by agent id.
    const oauthForAgentDeletion = refs.agentMcpOAuthService;
    refs.meshCore.onUnregister((agentId) => {
      oauthForAgentDeletion.forgetAgent(agentId).catch((err: unknown) => {
        logger.warn('[mcp-oauth] could not clear sign-ins for an unregistered agent', {
          agentId,
          reason: err instanceof Error ? err.message : String(err),
        });
      });
    });
    // Re-prime the cache from disk for every enabled OAuth server so a token
    // survives a restart. Non-blocking: injection withholds until warm completes.
    warmMcpOAuthTokens(refs.agentMcpOAuthService, refs.agentMcpServerService, refs.meshCore).catch(
      (err: unknown) => {
        logger.warn('[mcp-oauth] token warm failed', {
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    );
    // Inject the resolver into every runtime that folds managed servers in via
    // the DI setter (codex, DOR-892; opencode later, DOR-893). Claude-code uses
    // its own `setMcpServerFactory` seam below and does not implement this, so
    // the optional call is a no-op there — no double injection.
    for (const runtime of runtimeRegistry.listRuntimes()) {
      runtime.setManagedMcpServers?.(refs.agentMcpServerService);
    }
  }
  const mcpServerFactory = wireMcpToolSurfaces(refs, built);

  // `/mcp` is always served — `requireMcpEnabled` answers the disabled case with
  // a clean 503. The routes, their gates and the transport are on the Hono
  // chain (`routes/mcp.ts`); this is the tool server behind them, built per
  // request. Auth is resolved per request by `decideMcpAuth` (env override →
  // per-user Better Auth key / session → legacy compat key → per-instance local
  // token, with the read-only carve-out in login-off mode). This is only a
  // startup log hint.
  const mcpAuthMode = env.MCP_API_KEY?.trim()
    ? 'auth: MCP_API_KEY override'
    : configManager.get('auth')?.enabled
      ? 'auth: login gate + per-user keys'
      : 'auth: local token (read-only tools tokenless)';
  logger.info(`[MCP] External MCP server mounted at /mcp (stateless, ${mcpAuthMode})`);

  // `deps` is what the route groups read (`http/hono-api.ts`), each set where
  // the service it hands over is ready.
  const { service: localBrowserService, profiles: localBrowserProfiles } = wireLocalBrowserProfiles(
    refs,
    built.db,
    dorkHome
  );
  const deps: HonoApiDeps = {
    localBrowser: localBrowserService,
    localBrowserProfiles,
    mcpServers: globalMcpServers,
    mcpServerTools: new GlobalMcpToolLedger(dorkHome),
    connectorEventIngress: connectorSignedIngress,
    mcp: mcpServerFactory,
    docChannel: { ...docChannelHttp, metrics: docChannelMetrics, workReview: docWorkReview },
  };
  // The test-control routes' reads, on a test-mode server only: handing them
  // over is what mounts the routes. The managed-MCP resolver is what the probe
  // seam (DOR-952) dials a managed server through, to prove the bearer gate.
  if (env.DORKOS_TEST_RUNTIME) {
    deps.testControl = {
      localBrowser: () => localBrowserService,
      meshCore: () => refs.meshCore,
      approvals: () => approvalService,
      agentMcpServers: () => refs.agentMcpServerService,
    };
  }

  // Hand the Tasks routes their deps if enabled (`startup/tasks.ts`).
  ({
    schedulerService: refs.schedulerService,
    taskRegistrar: refs.taskRegistrar,
    taskFileWatcher: refs.taskFileWatcher,
    taskReconciler: refs.taskReconciler,
    attachAgentTaskRoots: refs.attachAgentTaskRoots,
  } = await startTasks({
    honoDeps: deps,
    tasksEnabled,
    taskStore: refs.taskStore,
    dorkHome,
    meshCore: refs.meshCore,
    activityService,
    relayCore: refs.relayCore,
    schedulerConfig,
    firing,
    agentPauses,
    currentAdapterManager: () => refs.adapterManager,
    mountedRouters,
    // A schedule's connector reads resolve against the owner's own grants (DOR-4832).
    connectorReads: { access: built.connectorAccess, owner: () => built.connectorOwner },
  }));
  // A skill an agent writes into `.agents/skills` reaches Claude Code within
  // seconds instead of at the next manual sync or the next boot (DOR-1850).
  //
  // Deliberately outside the tasks block above: the two watch the same directory
  // for unrelated reasons — one turns a `schedule:` block into a cron job, this
  // one projects the skill to the harnesses that cannot read it where it sits —
  // and switching schedules off must not switch projection off with it.
  //
  // The root list is re-read on every rescan rather than captured, so an agent
  // registered after boot is picked up without a subscription of its own. The
  // default project is in it because that is where a session with no better
  // answer runs; `harness.autoSync` off means no watcher at all.
  refs.skillsWatcher = startSkillsWatcher({
    dorkHome,
    roots: () => [DEFAULT_CWD, ...(refs.meshCore?.listWithPaths().map((a) => a.projectPath) ?? [])],
  });
  if (refs.skillsWatcher) {
    refs.turnEndReprojection = startTurnEndReprojection({
      watcher: refs.skillsWatcher,
      subscribe: onProjectorTurnBoundary,
      // The runtime's own live binding is the only cheap, authoritative answer
      // to "where did this turn run". Resolved through the session's OWN runtime
      // (ADR-0255's per-session binding, the same `resolveForSession` +
      // `getInternalSessionId` pair `lib/transcript-excerpt.ts` uses) rather
      // than by asking every registered runtime in turn: that shortcut would
      // hand one runtime a session id belonging to another, and the first
      // non-empty answer would win whether or not it was about this session.
      // `getSessionCwd` is optional on the contract and implemented by
      // claude-code alone, so this answers for the default runtime and nothing
      // for the others — which the watcher covers for the roots it watches.
      //
      // Whatever it answers is still judged against the boundary before a single
      // file is written: a session's directory is not a checked input.
      rootForSession: async (sessionId) => {
        const runtime = await runtimeRegistry.resolveForSession(sessionId);
        return runtime.getSessionCwd?.(runtime.getInternalSessionId(sessionId) ?? sessionId);
      },
    });
    // Logged once the first root pass has actually finished. Read synchronously
    // it was always `0`: taking a root on means asking the boundary about it,
    // which resolves the path on disk, so nothing is watched yet in the tick
    // `startSkillsWatcher` returns. Not awaited either — boot does not wait on a
    // log line — so this rides the same promise the watcher already had.
    //
    // The count is WATCHES, not roots, and the difference is real: a project
    // whose `.agents/skills` does not exist yet cannot be watched at all
    // (chokidar silently watches an ancestor instead), so it is covered by the
    // re-arm until the directory appears. Calling it a watched root would be a
    // number that says nothing went wrong when the watch is not there.
    const watcher = refs.skillsWatcher;
    void watcher
      .ready()
      .then(() => {
        logger.info('[HarnessSync] Watching for skills agents write', {
          watching: watcher.watchedRoots().length,
        });
      })
      .catch(() => {
        // `ready()` settles either way; a rejection here would be a defect in it
        // rather than anything a person can act on.
      });
  }
  return { deps, localBrowserService };
}

/** What {@link wireMcpTasksAndSkills} hands the steps after it. */
export type WireMcpTasksAndSkillsResult = Awaited<ReturnType<typeof wireMcpTasksAndSkills>>;
