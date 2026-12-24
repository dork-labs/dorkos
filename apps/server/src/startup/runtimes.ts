/**
 * Registering the agent runtimes at startup: the test-mode runtimes on a test
 * server, otherwise Claude Code, then Codex, OpenCode and the DorkOS runtime as
 * the config turns them on (DOR-2821, moved out of `index.ts` unchanged).
 *
 * Every runtime registers here, before the session-list broadcaster starts:
 * one registered after it is never fanned into the global session-list
 * stream. `index.ts` keeps what it shuts down or hands on.
 *
 * @module startup/runtimes
 */
import { claimReplayIsolation } from '../lib/replay/isolation.js';
import { reconcileMountTargets } from '../services/runtimes/codex/policy/reconcile-mount-targets.js';
import { composeOpenCodeSidecarOwnership } from './runtimes/opencode-sidecar.js';
import { openCodeHelperTools } from './runtimes/opencode-helper-tools.js';
import { watchOpenCodeSetup } from './runtimes/opencode-setup.js';
import { watchCodexSetup } from './runtimes/codex-setup.js';
import { setLiveTaskProbe } from '../services/session/projector/running-tasks.js';
import type { RelayHeldRuntime } from '../services/relay/relay-turns/port-runtime.js';
import type { Db } from '@dorkos/db';
import { env } from '../env.js';
import { logger, logError } from '../lib/logger.js';
import { configManager } from '../services/core/config-manager.js';
import { initCloudLinkManager } from '../services/core/auth/cloud-link.js';
import { startCreditsRelay, type CreditsRelay } from '../services/core/cloud/credits-relay.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { writeNativeSession } from '../services/core/runtime-seam/native-session-write.js';
import { setTurnRulesAttach } from '../services/core/runtime-seam/attach-turn-rules.js';
import {
  buildTurnRules,
  TURN_RULES_LEASE_MS,
} from '../services/core/turn-power/turn-rules/builder.js';
import { setTurnRulesReader } from '../services/runtimes/shared/policy/turn-chosen-mode.js';
import {
  holdTurnRulesForRun,
  turnRulesOf,
} from '../services/session/turn-port/turn-rules/holder.js';
import {
  applyAndWatchConfiguredDefaultRuntime,
  registerOptionalRuntime,
} from '../services/core/runtime-seam/runtime-defaults.js';
import { ClaudeCodeRuntime } from '../services/runtimes/claude-code/claude-code-runtime.js';
import {
  CodexRuntime,
  CodexThreadMap,
  type CodexRuntimeOptions,
} from '../services/runtimes/codex/index.js';
import { resolveCodexTransport } from '../services/runtimes/codex/transport/index.js';
import { DoeRuntime } from '../services/runtimes/doe/index.js';
import {
  OpenCodeRuntime,
  OpenCodeSessionMap,
  openCodeServerManager,
  planOpenCodeSidecar,
  planOpenCodeTurn,
} from '../services/runtimes/opencode/index.js';
import {
  LocalSessionAttachmentStore,
  setSessionAttachmentStore,
} from '../services/session/attachments/index.js';
import { serverRolePolicy } from './compose/role-policy.js';

/** What registering the runtimes needs from the startup that came before it. */
export interface RuntimeStartupDeps {
  /** The consolidated database, already handed to `runtimeRegistry.setDb()`. */
  db: Db;
  /** The resolved DorkOS data directory. */
  dorkHome: string;
  /**
   * The credits relay as `index.ts` holds it now. Codex reads it per turn, so
   * it sees the relay go away at shutdown rather than a copy taken here.
   */
  currentCreditsRelay: () => CreditsRelay | null;
  /**
   * Registers the runtimes only the full server has: today the computer
   * runtime, which needs Mesh for the sealed VM's agent (`compose/space.ts`
   * `registerHostRuntimes`). A hook rather than an import, so this step never
   * reaches Mesh and the computer entry (C23) composes it by leaving the hook
   * out. It runs where the computer runtime always registered: after the
   * DorkOS runtime and before the configured default applies, so every runtime
   * is in the registry when the default is chosen and when the session-list
   * broadcaster subscribes, after this step.
   */
  registerHostRuntimes?: (
    dorkHome: string,
    sessionAttachmentStore: LocalSessionAttachmentStore
  ) => Promise<void>;
}

/** The runtimes `index.ts` keeps for later startup steps and for shutdown. */
export interface RegisteredRuntimes {
  /** The Claude Code runtime, or `null` on a test server. */
  claudeRuntime: ClaudeCodeRuntime | null;
  /** The DorkOS runtime, when it is on (always on a test server's test Cloud). */
  doeRuntime: DoeRuntime | null;
  /** The runtime relay messages reach agents through. */
  relayAgentRuntime: (RelayHeldRuntime & { readonly type: string }) | null;
  /** The loopback credits relay, when Codex or OpenCode is on and it started. */
  creditsRelay: CreditsRelay | null;
}

function registerCodex(db: Db, options: Omit<CodexRuntimeOptions, 'threadMap'>): CodexRuntime {
  const runtime = new CodexRuntime({ ...options, threadMap: new CodexThreadMap(db) });
  runtime.setSessionSettings(runtimeRegistry);
  runtimeRegistry.register(runtime);
  // Hydrate saved bindings without delaying startup; discoveries reach the session list too.
  runtime.hydrateSessions().catch((err) => {
    logger.warn(
      '[Startup] Codex session hydration failed — past sessions stay off the list until their next turn',
      { err }
    );
  });
  logger.info('[Runtime] CodexRuntime registered');
  return runtime;
}

function registerOpenCode(
  db: Db,
  dorkHome: string,
  sessionAttachmentStore: LocalSessionAttachmentStore,
  creditsRelay?: CreditsRelay
): OpenCodeRuntime {
  // The sidecar plans each boot and turn with the live credits token
  // and model list (ADR 261001-000811); without these it fails closed.
  openCodeServerManager.useCustody(composeOpenCodeSidecarOwnership(dorkHome));
  openCodeServerManager.usePlanners({
    planSidecar: planOpenCodeSidecar,
    planTurn: planOpenCodeTurn,
    relay: creditsRelay,
  });
  const openCodeRuntime = new OpenCodeRuntime({
    provider: openCodeServerManager,
    helperTools: openCodeHelperTools,
    watchSetup: watchOpenCodeSetup,
    // Durable sessionId <-> OpenCode-session-id map on the shared Drizzle
    // handle, so DorkOS-facing ids survive a server restart (DOR-251).
    sessionMap: new OpenCodeSessionMap(db, writeNativeSession),
    // Where images a turn produces are kept. Wiring it here is what
    // makes the runtime declare `mediaOutput: 'attachments'` — the
    // composition root owns the deployment decision, and the adapter
    // reports what it was actually given (ADR 260901-135657).
    attachments: sessionAttachmentStore,
  });
  // Durable per-session settings hydrate/write-through (ADR-0260), same
  // port the Claude adapter uses.
  openCodeRuntime.setSessionSettings(runtimeRegistry);
  runtimeRegistry.register(openCodeRuntime);
  logger.info('[Runtime] OpenCodeRuntime registered');
  return openCodeRuntime;
}

/**
 * Register every runtime this server runs, and apply the configured default.
 *
 * @param deps - See {@link RuntimeStartupDeps}.
 * @returns See {@link RegisteredRuntimes}.
 */
export async function registerRuntimes(deps: RuntimeStartupDeps): Promise<RegisteredRuntimes> {
  // Every send holds its turn's rules object, built on the space side (C16).
  // A run record's object is renewed while the run is live; either way it is let go
  // when the run's stream ends, so nothing outlives its run.
  setTurnRulesAttach((request) =>
    holdTurnRulesForRun(buildTurnRules(request), TURN_RULES_LEASE_MS)
  );
  setTurnRulesReader(turnRulesOf);
  // The silence sweep spares a quiet task its runtime still runs (DOR-2065).
  setLiveTaskProbe((sessionId) =>
    runtimeRegistry.listRuntimes().flatMap((runtime) => runtime.liveHelperIds?.(sessionId) ?? [])
  );
  if (claimReplayIsolation(deps.dorkHome)) {
    const { registerReplayRuntimes } = await import('./replay-runtimes.js');
    return registerReplayRuntimes(deps);
  }
  // A hub runs no agents (ADR 261015-042933): its agents work on agent
  // computers it asks Cloud to start. It registers nothing, so nothing on it
  // can start a turn, and a route that needs a runtime refuses as it does for
  // any runtime that is not registered. It still talks to DorkOS Cloud.
  if (serverRolePolicy().isHub) {
    initCloudLinkManager();
    logger.info('[DorkOS] Hub mode: no agent runtimes on this server');
    return { claudeRuntime: null, doeRuntime: null, relayAgentRuntime: null, creditsRelay: null };
  }
  // Validate observations even if Codex is now disabled. Neither an observed
  // missing path nor a native marker proves ownership of the current file.
  await reconcileMountTargets(deps.dorkHome).catch((err: unknown) =>
    logger.warn('[CodexAppServer] startup cleanup refused', logError(err))
  );
  if (serverRolePolicy().isAgentComputer) return registerAgentComputerRuntimes(deps);
  const { db, dorkHome } = deps;
  let claudeRuntime: ClaudeCodeRuntime | null = null;
  let doeRuntime: DoeRuntime | null = null;
  let relayAgentRuntime: RegisteredRuntimes['relayAgentRuntime'];
  let creditsRelay: CreditsRelay | null = null;
  if (env.DORKOS_TEST_RUNTIME) {
    const { takeCodexBrowserFixture } = await import('./test-composition/codex-browser-fixture.js');
    const codexBrowser = takeCodexBrowserFixture(dorkHome);
    const { takeOpenCodeHostFixture } = await import('./test-composition/opencode-host-fixture.js');
    const openCodeHost = takeOpenCodeHostFixture(dorkHome);
    const [{ TestModeRuntime }, { composeScenarioWorld }] = await Promise.all([
      import('../services/runtimes/test-mode/test-mode-runtime.js'),
      import('./test-composition/scenario-world.js'),
    ]);
    // What every scenario runs against: rooms, registries, canvas, heartbeat.
    const world = composeScenarioWorld();
    const testRuntime = new TestModeRuntime();
    testRuntime.setSessionSettings(runtimeRegistry);
    testRuntime.useScenarioWorld(world);
    runtimeRegistry.register(testRuntime);
    relayAgentRuntime = testRuntime;
    // Optional SECOND instance under a distinct type — gives e2e a server with
    // more than one registered runtime (status-bar picker, ?runtime= launch
    // binding, session-list runtime marks) with zero real agent binaries.
    // Test branch only; the production path never registers test runtimes.
    if (env.DORKOS_TEST_RUNTIME_SECONDARY) {
      const secondaryRuntime = new TestModeRuntime('test-mode-b');
      secondaryRuntime.setSessionSettings(runtimeRegistry);
      secondaryRuntime.useScenarioWorld(world);
      runtimeRegistry.register(secondaryRuntime);
      logger.info('[TestMode] Secondary TestModeRuntime registered as test-mode-b');
    }
    // Optional claude-code-typed alias (DOR-952): a seeded agent's manifest can
    // only declare a real runtime enum (claude-code/codex/opencode), so the
    // managed-MCP OAuth e2e needs a runtime registered under 'claude-code' for
    // `GET /api/mcp-config?runtime=claude-code` to resolve `getMcpStatus` instead
    // of 400ing. Same TestModeRuntime class; the resolver injection below reaches
    // it too. Test branch only.
    if (env.DORKOS_TEST_RUNTIME_CLAUDE_ALIAS) {
      const aliasRuntime = new TestModeRuntime('claude-code');
      aliasRuntime.setSessionSettings(runtimeRegistry);
      aliasRuntime.useScenarioWorld(world);
      runtimeRegistry.register(aliasRuntime);
      logger.info('[TestMode] TestModeRuntime alias registered as claude-code (DOR-952)');
    }
    runtimeRegistry.setDefault('test-mode');
    if (codexBrowser) {
      if (
        env.DORKOS_HOST !== '127.0.0.1' ||
        env.DORKOS_DEFAULT_CWD !== codexBrowser.project ||
        configManager.get('runtimes').codex.binaryPath !== codexBrowser.binaryPath
      )
        throw new Error('Codex browser fixture settings do not match the test server.');
      registerCodex(db, {
        defaultCwd: codexBrowser.project,
        transport: 'app-server',
        resolveBinary: async () => codexBrowser.binaryPath,
      });
    }
    if (openCodeHost) {
      const config = configManager.get('runtimes').opencode;
      if (
        env.DORKOS_HOST !== '127.0.0.1' ||
        env.DORKOS_DEFAULT_CWD !== openCodeHost.project ||
        !config.enabled ||
        config.binaryPath !== openCodeHost.binaryPath ||
        config.provider !== null ||
        config.baseURL !== null ||
        config.port !== openCodeHost.sidecarPort
      ) {
        throw new Error('OpenCode host fixture settings do not match the test server.');
      }
      const sessionAttachmentStore = new LocalSessionAttachmentStore(dorkHome);
      setSessionAttachmentStore(sessionAttachmentStore);
      registerOpenCode(db, dorkHome, sessionAttachmentStore);
    }
    logger.info('[TestMode] TestModeRuntime registered — no real Claude API calls will be made');
    // The test-mode Cloud: the device link, every /v1 call, a local approval
    // page and a fake inference stream, all in-process, plus the DorkOS runtime
    // under DORKOS_TEST_RUNTIME_DOE (DOR-2783). Dynamic import keeps all of it
    // out of the production module graph — same pattern as TestModeRuntime above.
    const [{ addTestControlGroup }, { createTestHeartbeatRoutes }, { createTestWakeRoutes }] =
      await Promise.all([
        import('../routes/test-control.js'),
        import('../routes/test-heartbeat.js'),
        import('../routes/test-wakes.js'),
      ]);
    const { composeTestModeCloud } = await import('./test-composition/compose-test-cloud.js');
    doeRuntime = composeTestModeCloud(runtimeRegistry, addTestControlGroup);
    // A beat on demand for seeded installs (`routes/test-heartbeat.ts`).
    addTestControlGroup('/heartbeat', createTestHeartbeatRoutes());
    // A watcher's watch, fired or ended on demand (`routes/test-wakes.ts`, one-wake §8).
    addTestControlGroup('/wakes', createTestWakeRoutes());
  } else {
    // Where images a turn produces live is chosen HERE and nowhere else: the
    // adapters and the serving route depend on the `SessionAttachmentStore`
    // interface and never build a path, so the day those bytes live somewhere
    // other than this machine, this line is what changes. Same doctrine as the
    // room attachment store below. Registered for the route, and handed to
    // every adapter that can produce media — an adapter given none declares
    // `mediaOutput: 'none'` rather than promising something it cannot keep.
    const sessionAttachmentStore = new LocalSessionAttachmentStore(dorkHome);
    setSessionAttachmentStore(sessionAttachmentStore);

    claudeRuntime = new ClaudeCodeRuntime(dorkHome, env.DORKOS_DEFAULT_CWD, sessionAttachmentStore);
    relayAgentRuntime = claudeRuntime;
    runtimeRegistry.register(claudeRuntime);
    // Inject the core session-settings store (ADR-0260). The registry implements
    // SessionSettingsPort structurally over session_metadata; setDb() ran above.
    claudeRuntime.setSessionSettings(runtimeRegistry);
    logger.info('[Runtime] ClaudeCodeRuntime registered as default');

    // Non-blocking warm-up — populates model cache without delaying server listen
    claudeRuntime.warmup().catch((err) => {
      logger.warn('[Startup] Model warm-up failed (will retry on first API call)', { err });
    });

    // Non-blocking plugin scan — populates activatedPlugins cache so the first
    // session picks up any previously installed marketplace plugins (ADR-0239).
    claudeRuntime.refreshActivatedPlugins().catch((err) => {
      logger.warn('[Startup] Plugin activation scan failed (will retry on next install)', { err });
    });

    // --- Codex runtime (spec additional-agent-runtimes, ADR-0309) ---
    // Gated on `runtimes.codex.enabled` config. Must register BEFORE
    // sessionListBroadcaster.start() below — runtimes registered after
    // start() are not fanned into the global session-list stream.
    const codexConfig = configManager.get('runtimes').codex;
    const openCodeConfig = configManager.get('runtimes').opencode;
    // The loopback relay a backend's credits provider is pointed at, so the
    // credits token never enters that backend's process (ADR 261002-221210,
    // amended by 261005-113107: Codex on app-server goes through it too).
    // Started where Codex or OpenCode runs; if it cannot start, a credits turn
    // on either can pay for nothing and refuses, never falls back.
    if (codexConfig.enabled || openCodeConfig.enabled) {
      creditsRelay = await startCreditsRelay().catch((err: unknown) => {
        logger.warn('[Cloud] Could not start the credits relay', logError(err));
        return null;
      });
    }
    if (codexConfig.enabled) {
      // Construction no longer depends on a resolvable `codex` binary: the
      // runtime resolves one lazily, per turn, so a machine with no Codex still
      // registers it and reports an honest `missing` with an install hint
      // (DOR-1334 / F9). registerOptionalRuntime stays as the last-resort guard
      // against any OTHER synchronous construction failure taking start() —
      // and the whole server process — down with it.
      registerOptionalRuntime(
        'CodexRuntime',
        'install the Codex CLI or set runtimes.codex.enabled to false in config to silence this',
        () =>
          registerCodex(db, {
            attachments: sessionAttachmentStore,
            watchSetup: watchCodexSetup,
            // The transport remains fixed for this server boot.
            transport: resolveCodexTransport(codexConfig.transport),
            creditsRelay: () => deps.currentCreditsRelay() ?? undefined,
          })
      );
    }

    // --- OpenCode runtime (spec additional-agent-runtimes, ADR-0308) ---
    // Gated on `runtimes.opencode.enabled` config. Must register BEFORE
    // sessionListBroadcaster.start() below, same as Codex. The sidecar spawns
    // lazily on first use; its shutdown is wired into shutdownServices().
    if (openCodeConfig.enabled) {
      // Same construct-can-throw exposure as Codex above — the sidecar's
      // binary discovery can throw synchronously if it isn't installed.
      // registerOptionalRuntime isolates the failure so it can't take the
      // server down with it.
      registerOptionalRuntime(
        'OpenCodeRuntime',
        'install the OpenCode CLI or set runtimes.opencode.enabled to false in config to silence this',
        () => {
          return registerOpenCode(db, dorkHome, sessionAttachmentStore, creditsRelay ?? undefined);
        }
      );
    }

    // Register before the broadcaster subscribes; construction performs no inference.
    if (configManager.get('runtimes').doe.enabled) {
      registerOptionalRuntime('DorkOS', 'check the DorkOS data directory permissions', () => {
        doeRuntime = new DoeRuntime();
        doeRuntime.setSessionSettings(runtimeRegistry);
        runtimeRegistry.register(doeRuntime);
        return doeRuntime;
      });
    }

    // Apply the user's configured default runtime (runtimes.default) once all
    // production runtimes are registered — and keep applying it, so changing it
    // in Settings takes effect on the next session rather than the next restart.
    // An unregistered value (disabled runtime, typo) keeps the built-in default
    // rather than failing boot. The full server's host runtimes register first,
    // so one of them can be that default.
    await deps.registerHostRuntimes?.(dorkHome, sessionAttachmentStore);
    applyAndWatchConfiguredDefaultRuntime(runtimeRegistry, {
      read: () => configManager.get('runtimes').default,
      onChange: (listener) => configManager.onChange(listener),
    });
    initCloudLinkManager(); // real fetch, real defaults — behavior-preserving
  }
  return { claudeRuntime, doeRuntime, relayAgentRuntime, creditsRelay };
}

/**
 * The runtimes of a sealed agent computer (DOR-2940): OpenCode, and nothing
 * else, whatever the config says. Claude Code and Codex never register there:
 * both sign in with a person's own account, and an agent computer holds none.
 * OpenCode's model access will come from the hub; until then its sidecar plans
 * with no credits relay, so a turn that needs one fails closed. No relay
 * adapter is handed a runtime, so no chat app connection starts.
 *
 * @param deps - See {@link RuntimeStartupDeps}.
 * @returns See {@link RegisteredRuntimes}.
 */
function registerAgentComputerRuntimes(deps: RuntimeStartupDeps): RegisteredRuntimes {
  const sessionAttachmentStore = new LocalSessionAttachmentStore(deps.dorkHome);
  setSessionAttachmentStore(sessionAttachmentStore);
  openCodeServerManager.usePlanners({
    planSidecar: planOpenCodeSidecar,
    planTurn: planOpenCodeTurn,
  });
  const openCodeRuntime = new OpenCodeRuntime({
    provider: openCodeServerManager,
    sessionMap: new OpenCodeSessionMap(deps.db, writeNativeSession),
    attachments: sessionAttachmentStore,
  });
  openCodeRuntime.setSessionSettings(runtimeRegistry);
  runtimeRegistry.register(openCodeRuntime);
  runtimeRegistry.setDefault(openCodeRuntime.type);
  // The cloud routes refuse here, but their manager must exist to answer.
  initCloudLinkManager();
  logger.info('[DorkOS] Agent computer: OpenCode is the only agent runtime on this server');
  return { claudeRuntime: null, doeRuntime: null, relayAgentRuntime: null, creditsRelay: null };
}
