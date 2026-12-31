/**
 * The durable stores and identity services everything later depends on:
 * connector identity, the session event and message stores, auth, agent
 * identity, the Activity feed, the audit log and agent pauses.
 *
 * Moved out of `index.ts` unchanged; it runs at the same point in `start()`.
 *
 * @module startup/steps/core-stores
 */
import { getOrCreateInstanceId } from '../../lib/instance-id.js';
import { loadLocalSpaceId } from '../../lib/identity/space-id.js';
import { ConnectorRegistry } from '../../services/connectors/registry.js';
import { ConnectorCatalogCache } from '../../services/connectors/resources/catalog-cache.js';
import path from 'path';
import { ConnectorAuthorityCleanupService } from '../../services/connectors/authority-cleanup-service.js';
import { randomUUID } from 'node:crypto';
import { SessionConnectorAttachmentStore } from '../../services/connectors/attachment-store.js';
import { logError, logger } from '../../lib/logger.js';
import { bootProgress } from '../boot-watch/boot-progress.js';
import { watchSessionStreamHealth } from '../../services/core/streams/session-stream-watch.js';
import {
  SessionEventStore,
  wireSessionEventStore,
  expireOrphanedAsks,
  MessageQueueStore,
  setMessageQueueStore,
  setStagedContextStore,
  StagedContextStore,
  SessionLimitStore,
  setSessionLimitStore,
} from '../../services/session/index.js';
import { installTurnContextStore } from '../../services/session/turn-context/index.js';
import { installWorkLinkStore } from '../../services/work-graph/index.js';
import {
  getRunRecord,
  handOverTurn,
  installRunRecord,
  turnPort,
} from '../../services/runs/index.js';
import { setRoomTurnDoor } from '../../services/rooms/turn-door/door.js';
import { reportLostChatMessage } from '../../services/conversations/chat-messages/chat-message-current.js';
import { knownChatCwd } from '../../services/core/runtime-seam/live-runtime-cwd.js';
import { resolveAgentIdForPath } from '../../services/mesh/agent-path-lookup.js';
import { ulid } from 'ulidx';
import { countBackgroundCallsInto, turnLevelAtEnd } from '../agent-tool-reach/background-calls.js';
import { chatTurnRunOf } from '../../services/session/turn-port/live-runs.js';
import {
  createBackgroundCalls,
  setBackgroundCalls,
} from '../agent-tool-reach/background-call-reads.js';
import {
  outboxLeases,
  setOutboxLeases,
} from '../../services/rooms/handoff/outbox/outbox-leases.js';
import { createRoomOutboxLeases } from '../../services/runs/effects/room-outbox-leases.js';
import { wireExtensionWakes } from './capability-wiring/extension-wakes.js';
import { refusedScheduleReads } from './capability-wiring/schedules/refused-schedules.js';
import { wireWakeFences } from './capability-wiring/wake-fences.js';
import { projectRegistry } from '../../services/projects/project-registry.js';
import { KnownProjectsStore } from '../../services/projects/known-projects-store.js';
import { accountRuleRoots } from '../../services/core/usage/account-eligibility.js';
import { configManager } from '../../services/core/config-manager.js';
import {
  setExtensionInbox,
  ExtensionInboxService,
  getExtensionInbox,
} from '../../services/extensions/inbox/extension-inbox.js';
import { getStartWorkService } from '../../services/extensions/start-work.js';
import {
  PersonRecordStore,
  setPersonRecordStore,
} from '../../services/extensions/person-record/person-record.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { scheduleCeilingOfChat } from '../../services/tasks/session/schedule-chat-ceiling.js';
import { HeartbeatStore } from '../../services/heartbeats/heartbeat-store.js';
import { isReportBeatRun } from '../../services/heartbeats/raises/cut-beat.js';
import { chatFolderById } from '../../services/core/agent-identity/session-agent.js';
import { setChatTurnRecordDb } from '../../services/core/turn-power/chat-row/chat-turn-record.js';
import { ceilingForCarryOn } from '../../services/core/turn-power/carry-on-ceiling.js';
import { setOutsideWordsDb } from '../../services/core/turn-power/outside-words.js';
import { setEverOutsideDb } from '../../services/core/turn-power/mark-record/ever-outside.js';
import { setSwitchReadsDb } from '../../services/core/turn-power/mark-record/switch-reads.js';
import { wireChainOrigins } from '../../services/core/turn-power/chain-origin/origin-seam.js';
import {
  createChatRiseFacts,
  setChatRiseFacts,
} from '../../services/core/turn-power/chat-rise-facts.js';
import { installSessionStatusHydration } from '../../services/session/fleet/session-status-hydration.js';
import { SessionContextStore } from '../../services/session/fleet/session-context-store.js';
import { ChatLinkStore, setChatLinkStore } from '../../services/session/fleet/chat-link-store.js';
import {
  chatLinks as chatLinkLines,
  continueOnRuntime,
  installRuntimeMove,
  runtimeMoveTargets,
} from '../../services/session/fleet/continue-on-runtime.js';
import { setRuntimeMove } from '../../services/core/runtime-doors/runtime-move-capabilities.js';
import { accountMoveInto } from '../../services/runs/account-move-of.js';
import { carryMovedChatMarks } from '../../services/core/turn-power/seat-marks.js';
import { writeContinuationSettings } from '../../services/core/runtime-seam/save-session-settings.js';
import { readableSessionIds } from '../../services/record/audit/session-visibility.js';
import { readerFor } from '../../services/record/audit/audit-capabilities.js';
import { auditTrail, recordAudit } from '../../services/record/audit/audit-trail.js';
import { DEFAULT_CWD } from '../../lib/resolve-root.js';
import { onSessionAccountLaunched } from '../../services/runtimes/claude-code/accounts/account-usage-feed.js';
import {
  initAuth,
  resolveMcpLocalToken,
  readOwnerAccount,
} from '../../services/core/auth/index.js';
import { getMcpLocalToken } from '../../services/core/auth/mcp-local-token.js';
import { setRemoteCommunityDb } from '../../services/communities/remote/state.js';
import { exposeDesktopSignInMint } from '../../services/core/auth/desktop-sign-in.js';
import { readGatePosture } from '../../services/core/auth/gate-policy.js';
import { startLiveConnectionSweep } from '../../services/core/auth/sessions/live-connections.js';
import { startProgramConnectionSweep } from '../../services/core/auth/programs/live-program-connections.js';
import { watchRemoteAccessSwitch } from '../../middleware/remote-access-switch.js';
import {
  endSetupSignIns,
  liveSessionIds,
} from '../../services/core/auth/sessions/signed-in-devices.js';
import { env } from '../../env.js';
import { initAgentIdentityService } from '../../services/core/agent-identity/index.js';
import {
  wireClaimLinks,
  wireProcessTokenPort,
  wireTodoLinks,
  wireWorktreeLinks,
} from './work-graph.js';
import { ActivityService } from '../../services/record/activity/activity-service.js';
import { wireAuditTrail } from '../../services/record/audit/index.js';
import { addPendingSettingsRecords } from '../../lib/command-line/pending-settings-records.js';
import { wireKeyAudit } from '../hub/key-audit.js';
import { wireAgentPause } from '../../services/mesh/pause/index.js';
import { agentPause } from '../../services/mesh/pause/agent-pause.js';
import { runCallerRevoked } from './permissions/run-sender.js';
import { isAgentLaunchCapFull } from '../../services/session/launch/launch-cap.js';
import type { ClaimDataDirectoryResult } from './data-directory.js';
import type { OpenConfigAndDatabaseResult } from './config-and-database.js';
import type { ServerRefs } from '../server-refs.js';
import { wireSpaceRecords } from '../space-views.js';
import { setCallerOwnerReader } from '../../routes/capability-caller.js';
import { startSpaceComputers } from '../space-computers.js';
import { startForwardingRuntimes } from '../reads/forwarding-runtimes.js';
import { chatStaysOnNow, runStartSources } from '../computers/remote-hand-over.js';
import { serverRolePolicy } from '../compose/role-policy.js';
import { wireAgentFiles } from '../records/agent-file-wiring.js';
import { wireRecordPorts } from '../records/record-ports.js';
import { wireTurnUsage } from './capability-wiring/turn-usage-wiring.js';
import { RoomTurnAnswers } from '../../services/rooms/turn-answers/turn-answers.js';
import { setStoredUsageLimitReader } from '../../services/rooms/notices/usage-limit.js';
import { exposeDesktopCardKeyMint } from '../../services/telemetry/desktop-card-key.js';

/** What {@link wireCoreStores} reads from the startup steps before it. */
export interface WireCoreStoresInput {
  dorkHome: ClaimDataDirectoryResult['dorkHome'];
  db: OpenConfigAndDatabaseResult['db'];
}

/**
 * Wire the durable stores and identity services over the migrated database.
 *
 * @param refs - The server's live references, which shutdown reads.
 * @param built - What the steps before this one built.
 */
export async function wireCoreStores(refs: ServerRefs, built: WireCoreStoresInput) {
  const { dorkHome, db } = built;
  // Construct canonical connector identity and attachment services before Mesh
  // can reconcile any agent away. The unregister callback is installed as soon
  // as MeshCore exists below, before its first startup pass. Provider bootstrap
  // and connector routes remain later in startup, after their other dependencies.
  const connectorInstallationId = await getOrCreateInstanceId(dorkHome);
  // Beside the install id, the local space's id: read, or minted on the first
  // boot, then held for every turn's signature references (ADR 261122-124821).
  await loadLocalSpaceId(dorkHome);
  const connectorOwner = {
    kind: 'local_install',
    installationId: connectorInstallationId,
  } as const;
  const connectorRegistry = new ConnectorRegistry({
    db,
    configuredOwner: { ownerKind: 'local_install', ownerId: connectorInstallationId },
    catalogCache: new ConnectorCatalogCache({
      dir: path.join(dorkHome, 'cache', 'connectors', 'catalog'),
    }),
  });
  await startSpaceComputers({ db, dorkHome, role: serverRolePolicy().role });
  startForwardingRuntimes({ dorkHome, role: serverRolePolicy().role });
  const connectorAuthorityCleanup = new ConnectorAuthorityCleanupService({ db });
  const connectorBootEpoch = randomUUID();
  const sessionConnectorAttachmentStore = new SessionConnectorAttachmentStore(db);

  // Durable session-event store for LOG-BACKED runtimes (codex/opencode/
  // test-mode), injected once here so their completed-turn history survives a
  // server restart (DOR-189). Wired before any runtime registers so the first
  // turn/subscribe of a log-backed session persists and hydrates. With the store
  // holding their history, their idle in-memory copies are swept (DOR-2897).
  const sessionEventStore = new SessionEventStore(db);
  wireSessionEventStore(sessionEventStore);
  // Warn when a turn starts that no open window will see — the trail a chat
  // that "only showed the reply after a refresh" leaves in the log.
  watchSessionStreamHealth();

  // An agent that was waiting on a person when the last process stopped is not
  // waiting any more — its turn died with that process, and nothing can hand it
  // an answer now (DOR-1439). Recorded as unanswered here, before anything can
  // raise a new ask, so the conversation says so when it is reopened instead of
  // showing a tool nobody was apparently ever asked about.
  expireOrphanedAsks(sessionEventStore);

  // The durable message queue, wired on the same beat and for the same reason:
  // a message somebody typed and was told was accepted must outlive the request
  // that accepted it, a second window, a failed turn and a restart.
  const messageQueueStore = new MessageQueueStore(db);
  setMessageQueueStore(messageQueueStore);

  // The run record, and this boot's epoch: the owner of every run this process
  // starts (spec `turns-survive-restarts` §6.1). Before anything can launch a turn.
  // Its outbox names a chat by the folder it runs in, when the emitter's own
  // naming did not travel with the notice.
  // A move saves its seed here (ADR 261130-135004); its lines read the run record (DOR-5190).
  const chatLinks = new ChatLinkStore(db);
  setChatLinkStore(chatLinks);
  installRuntimeMove({
    carryMarks: carryMovedChatMarks,
    registry: runtimeRegistry,
    writeSettings: writeContinuationSettings,
  });
  setRuntimeMove({
    // The session read guard's rule, as the turn controls fold it in.
    mayReadChat: (context, chatId) =>
      readableSessionIds(readerFor({ accounts: auditTrail()?.accounts }, context), [chatId]).has(
        chatId
      ),
    targets: runtimeMoveTargets,
    move: continueOnRuntime,
    links: (chatId) => chatLinkLines(chatId, accountMoveInto),
  });
  // The turn usage ledger's pieces get what they read from other domains (DOR-5015).
  wireTurnUsage();
  // Read-only here: which chats are beats', for a watcher's fire (one-wake §10.4 gap 4).
  const beatChats = new HeartbeatStore(db);
  const runs = installRunRecord(db, {
    epoch: ulid(),
    // The level and marks a run's turn ended at, frozen for its background work (C11-3).
    turnLevelAtEnd,
    // The run a chat's ended-run marker names: where a stop after the turn lands (C11-3).
    endedRunOf: (chatKey) => {
      const marker = chatTurnRunOf(chatKey);
      return marker?.ended ? marker.runId : undefined;
    },
    ...runStartSources(db, refs),
    takeSeed: (sessionId, runId) => chatLinks.takeSeed(sessionId, runId),
    // A run whose sender's key or token no longer works never starts (send-to-an-agent §8.6).
    callerRevoked: runCallerRevoked(db),
    returnSeed: (sessionId, runId, seed) => chatLinks.returnSeed(sessionId, runId, seed),
    // Mesh and the pause service start later, so the turn port reads them at call time.
    agentHome: () => {
      const mesh = refs.meshCore;
      return mesh ? (agentId) => mesh.getProjectPath(agentId) : undefined;
    },
    admission: {
      admission: {
        pausedAgent: (agentId, cwd, sessionId) =>
          agentPause()?.pausedAgentOfStart(agentId, cwd, sessionId, () =>
            knownChatCwd(db, sessionId)
          ),
        machineFull: isAgentLaunchCapFull,
        // Read at each start, so a change in Settings applies to the next one (DOR-5190).
        mainForAgents: () => configManager.get('runtimes')?.agentsUseMainSignIn === true,
      },
    },
    onResumed: (listener) => agentPause()?.onResumed(listener) ?? (() => {}),
    // What recovery reads after a restart (spec §7.2, §7.3): each runtime's own declaration, and
    // the bound a turn that picks a chat up on its own carries: the chat's hold (DOR-3037) and
    // the limit of a teammate whose room turn started its chain.
    recovery: {
      capabilitiesOf: (type) =>
        runtimeRegistry.has(type) ? runtimeRegistry.get(type).getCapabilities() : undefined,
      ceilingOf: ceilingForCarryOn,
      cwdOf: (sessionId) => knownChatCwd(db, sessionId),
      // A room turn that already answered is history after a restart, never carried on.
      chainAnswered: (chainId) => new RoomTurnAnswers(db).answered(chainId),
      startsAgain: (run) => isReportBeatRun(db, run),
      reportLost: reportLostChatMessage,
    },
    handlers: {
      placeOf: (sessionId) => {
        const cwd = knownChatCwd(db, sessionId);
        const agentId = resolveAgentIdForPath(cwd);
        return { ...(cwd ? { cwd } : {}), ...(agentId ? { agentId } : {}) };
      },
      // A wake starts its turn only in a chat stored somewhere (T7): live here, or in its runtime's.
      chatExists: async (sessionId, cwd) => {
        const runtime = await runtimeRegistry.resolveForSession(sessionId);
        return runtime.hasSession(sessionId) || (await runtime.getSession(cwd, sessionId)) != null;
      },
      // A watcher's wake into a room's chat is dropped by the space side (one-wake §5.3). Read at
      // call time: the room binding port is wired later in boot.
      roomForSession: (sessionId) => refs.roomSessionPlacePort?.roomFor(sessionId)?.roomId,
      // A watcher's wake into a scheduled run's chat keeps its schedule's mode (one-wake §4.6, O14).
      scheduleCeilingOf: (sessionId) => scheduleCeilingOfChat(db, sessionId, runtimeRegistry),
      // A watcher's fire for a beat's chat is kept for the beat's next tick (one-wake §10.4 gap 4).
      beatOfChat: (sessionId) => beatChats.beatOfChat(sessionId, runtimeRegistry),
      // A watch whose chat stays on the computer its agent left ends, and the person is told (W18).
      staysOn: chatStaysOnNow,
      // A watcher's notices name its app (one-wake §5.4, §6.5). Read at call time: apps load later.
      appNameOf: (extensionId) => refs.extensionManager?.get(extensionId)?.manifest.name,
      // The line in a chat says when a watch's app is off (one-wake §8.4).
      appOf: (extensionId) => {
        // Before mini apps load nothing is known: say so, so a beat keeps their watch items.
        if (!refs.extensionManager) throw new Error('Mini apps are not loaded yet.');
        const record = refs.extensionManager.get(extensionId);
        return record && { name: record.manifest.name, on: record.status !== 'disabled' };
      },
      audit: (line) => void recordAudit(line),
      // What an agent, or the person, is told when a schedule keeps being refused (DOR-4545).
      refusedSchedules: refusedScheduleReads(db, refs),
    },
  });
  // Which boot carries out a room hand-off or a report is the outbox worker's lease on the
  // row's effect (spec §6.5, DOR-5217): registered before any room or report is written.
  setOutboxLeases(createRoomOutboxLeases(getRunRecord()!.effects, runs.epoch));
  // Mini apps reach watches through one port, set once here (one-wake §7).
  wireExtensionWakes(getRunRecord()!);
  // A wake's message names its app where its fence matches a fire of that chat (one-wake §8.4).
  wireWakeFences(getRunRecord()!.wakeView);
  // The door a room's turns start through (T10): the space face, as rooms reach it.
  setRoomTurnDoor({
    handOver: (input, handOpts) =>
      handOverTurn(input, handOpts) ??
      Promise.reject(new Error('DorkOS is still starting. The room will try again.')),
    watchSessionEvents: (runId, hear, ended) =>
      turnPort()?.watchSessionEvents(runId, hear, ended) ?? (() => undefined),
    stopTurn: (runId) => turnPort()?.stopTurn(runId) ?? Promise.resolve(undefined),
    withdraw: (runId, why) => turnPort()?.withdraw(runId, why) ?? false,
    waitsOnPerson: (runId) => turnPort()?.waitsOnPerson(runId) ?? false,
  });

  // The durable hold for staged words, on the same beat again: the server tells
  // the person "Added context for the next reply" on a stream that survives a
  // restart, so what that receipt points at has to survive one too (DOR-1324).
  setStagedContextStore(new StagedContextStore(db));

  // What each turn actually handed its runtime, recorded per turn and private
  // to the person (spec "Agent context viewer", phase 1). Before any runtime
  // registers, so the first turn is recorded; text past 30 days is swept here
  // and on the hourly tick.
  // The local `/mcp` token is the space side's; the record is handed it to sweep.
  installTurnContextStore(db, () => {
    const token = getMcpLocalToken();
    return token !== null ? [token] : [];
  });

  // The work graph's edges (DOR-4968), on the same beat: a first turn's re-key
  // is recorded as it happens, so the first turn must find the store in place.
  // A worktree made for a chat (DOR-5265), a to-do an agent makes in a chat
  // (DOR-5266) and a claim and its end (DOR-4972) are recorded the same way.
  installWorkLinkStore(db);
  wireWorktreeLinks();
  wireTodoLinks();
  wireClaimLinks();

  // The project registry's saved names (spec `flow-multiproject` §6.1). Loaded
  // here, before extensions start, because a name handed out earlier could
  // belong to a saved project and would change on the next read.
  projectRegistry.attachStore(new KnownProjectsStore(db));
  // A root an account rule names is never forgotten by the lookup cap.
  projectRegistry.protectRoots(() => accountRuleRoots(configManager.get('runtimes')?.claudeCode));

  // The inbox extensions ask a person through (`ctx.inbox`, spec
  // `flow-multiproject` §7). Before extensions start, so an extension that
  // raises from its `register()` finds it, and so starting one can show its
  // open decisions again and fire a deadline that passed while it was down.
  //
  // A `watch` on a decision may point only at a chat this extension started,
  // or one started from its chats (§7.3), which the start-work seam wired
  // below answers.
  setExtensionInbox(
    new ExtensionInboxService({
      db,
      projects: projectRegistry,
      dorkHome,
      watchAllowed: (extensionId, sessionId) =>
        getStartWorkService()?.startedBy(extensionId, sessionId) ?? false,
    })
  );
  getExtensionInbox()?.prune();
  // What extensions recorded during a signed-in person's request (DOR-4301).
  setPersonRecordStore(new PersonRecordStore(db));

  // A session's usage limit, kept so a restart or an idle eviction does not
  // turn a limited session back into a merely failed one (spec
  // claude-account-fleet D4).
  const sessionLimitStore = new SessionLimitStore(db);
  setSessionLimitStore(sessionLimitStore);
  // Rooms read a chat's stored limit through this, never the store itself.
  setStoredUsageLimitReader((sessionId) => {
    const stored = sessionLimitStore.get(sessionId);
    if (!stored || stored.state === 'reset-ready' || stored.state === 'moved') return null;
    return { resetsAt: stored.limit.resetsAt ?? null };
  });
  // How past limits ended is kept for 30 days (spec claude-account-ui §7.1).
  try {
    sessionLimitStore.sweepHistory();
  } catch (err) {
    logger.warn('[session-limits] could not sweep the limit history', {
      err: err instanceof Error ? err.message : String(err),
    });
  }

  // Inject the DB handle into the runtime registry so session-scoped resolution
  // (resolveForSession / persistSessionRuntime / getSessionRuntimeType) can read
  // and write the `session_metadata` table. Must happen before any route or
  // service uses these methods. See ADR 0255.
  runtimeRegistry.setDb(db);
  // Re-keys move space rows by record; another computer's reports are written once (W14).
  wireSpaceRecords(db);
  // Whether each chat's latest turn was held, for the turns that pick it up on their own (DOR-3037).
  setChatTurnRecordDb(db);
  // Whether each chat's latest turn read outside words, so a restart cannot clear it (DOR-4148).
  setOutsideWordsDb(db);
  // Reads the "Outside text" switch let through, so a restart cannot clear them (fewer asks §7.1).
  setSwitchReadsDb(db);
  // Every place a chat ever took outside words from, so a restart cannot clear it.
  setEverOutsideDb(db);
  // Who started the chain each chat's latest turn belongs to, so a restart keeps it (DOR-5645).
  wireChainOrigins(db);
  // Whether each chat may follow its agent's level up at a turn's start (DOR-3175).
  setChatRiseFacts(createChatRiseFacts(db));

  // Usage and context shown the moment a session opens, before any turn (spec
  // `claude-account-fleet` §6 U): every new projector is stamped from the usage
  // store and `session_context`, live ones follow the store in memory (never
  // through a session's event log), and a launch re-stamps the account it
  // settled on.
  const sessionStatusHydration = installSessionStatusHydration({
    usageStore: () => refs.accountUsageStore,
    contextStore: new SessionContextStore(db),
    resolveRuntime: async (sessionId) => {
      try {
        return await runtimeRegistry.resolveForSession(sessionId);
      } catch {
        return undefined;
      }
    },
    // A chat that recorded no agent runs in its own folder, not the default (DOR-5038).
    resolveCwd: async (sessionId) => {
      let folder: string | undefined;
      try {
        folder = chatFolderById(sessionId);
      } catch {
        folder = undefined; // An unreadable folder falls back like a missing one.
      }
      return (
        (await runtimeRegistry.getSessionAgentPath(sessionId).catch(() => null)) ??
        folder ??
        DEFAULT_CWD
      );
    },
  });
  onSessionAccountLaunched((sessionId, root, perToken) =>
    sessionStatusHydration.noteAccountLaunched(sessionId, root, perToken)
  );

  // Initialize the Better Auth identity core over the consolidated DB. Mounted
  // by createHonoApi() at /api/auth/* regardless of `config.auth.enabled` (the gate
  // is a later task) so the enable-login flow can create the owner account
  // before the flag flips. See services/core/auth/.
  // dorkHome is threaded through so the session-signing secret resolves from
  // (and, on first boot, persists into) a 0600 file there — a fresh install
  // signs in with zero manual `BETTER_AUTH_SECRET` setup (DOR-242).
  const auth = initAuth(db, dorkHome);
  // A sign-in ended outside this process (`dorkos auth reset-password` writes
  // the database directly) still closes what it had open, within a sweep.
  startLiveConnectionSweep((ids) => liveSessionIds(auth, ids));
  startProgramConnectionSweep(db); // the same, for programs' keys
  // Turning Remote Access off closes every stream another device holds (DOR-3650).
  watchRemoteAccessSwitch();
  // The sign-in `dorkos auth enable` made while signing up is held by no
  // device; end it rather than list it (DOR-3097).
  const ownerAtStart = readOwnerAccount();
  if (ownerAtStart) {
    void endSetupSignIns(auth, ownerAtStart.id).catch((error: unknown) =>
      logger.warn('[auth] could not end the sign-in made during setup', logError(error))
    );
  }
  // The desktop window signs in by itself (F3): its shell mints a code here
  // over the process channel (`services/core/auth/desktop-sign-in.ts`).
  // The owner's account id, read once here and handed on: the desktop sign-in,
  // and the capability caller's person (`routes/capability-caller.ts`, DOR-5313).
  const ownerAccountId = () => readOwnerAccount()?.id ?? null;
  setCallerOwnerReader(ownerAccountId);
  exposeDesktopSignInMint({
    ownerId: ownerAccountId,
    asksOnThisComputer: () => readGatePosture().askOnThisComputer,
  });
  // Its per-launch sharing-card key, the same way (`services/telemetry/desktop-card-key.ts`).
  exposeDesktopCardKeyMint();
  setRemoteCommunityDb(db);

  // Resolve the per-instance local MCP token once (DOR-278) — but only in
  // login-off mode with no MCP_API_KEY override. In that mode this generates and
  // persists the 0600 <dorkHome>/mcp-local-token file on first boot and populates
  // the getMcpLocalToken() cache the /mcp + /a2a auth middleware compares against.
  // When MCP_API_KEY is set (the env override is the bearer) or login is on
  // (per-user keys, ADR-0320), leave the cache null so the middleware's
  // local-token acceptor stays inert. resolveMcpLocalToken logs only the file
  // path, never the token value.
  // (Trim-for-presence: a whitespace-only MCP_API_KEY counts as unset.)
  if (configManager.get('auth')?.enabled !== true && !env.MCP_API_KEY?.trim()) {
    resolveMcpLocalToken(dorkHome);
  }

  // Agent identity (spec `agent-trust` §3.1) — must be initialized before the
  // first request, whose agent-identity step in the chain reaches this
  // singleton lazily (it has no database handle in scope, same as `getAuth`).
  initAgentIdentityService(db);
  // The runtimes report the processes that hold its tokens through a port (DOR-5264).
  wireProcessTokenPort();

  // Initialize Activity Service and prune stale events
  const activityService = new ActivityService(db);

  // The audit log (spec `audit-trail`): one append-only, hash-chained record of
  // every action. Every Activity event is copied in, so the log is the
  // superset; actors are keyed on stable ids, the owner on this install's id
  // until an account exists. The startup check walks the recent end of the
  // chain and only warns: a broken chain is evidence to keep, not a reason to
  // refuse to start.
  const { log: auditLog, accounts: auditAccounts } = wireAuditTrail({
    db,
    activity: activityService,
    installId: connectorInstallationId,
    readOwnerAccount,
  });
  // What settings commands saved while the database could not take their rows.
  addPendingSettingsRecords(dorkHome, db, auditAccounts);
  // The signing keys' rows (made, loaded), by fingerprint, before either key is read.
  wireKeyAudit();
  // A run's background calls are counted from their audit records as they land (C11-3).
  auditLog.observe(countBackgroundCallsInto());
  // What the run rule reads for a call from a run's background work, at the call (C11-3).
  setBackgroundCalls(
    createBackgroundCalls({ db, homeOf: (agentId) => refs.meshCore?.getProjectPath(agentId) })
  );
  // The record writers' ports, then a sink for each kind a producer reports, before turns (R4).
  wireRecordPorts(db, () => refs.meshCore);
  // Changes to each agent's own instruction files, noticed as turns run, before any turn does.
  wireAgentFiles(db, () => refs.meshCore);

  // Pausing an agent everywhere (spec `audit-trail` PR5). Read before any
  // runtime registers, so the hold at the runtime seam sees a pause that
  // outlived a restart from the first turn on.
  const agentPauses = wireAgentPause(db, () => refs.schedulerService);
  bootProgress.mark('core stores wired');
  return {
    connectorInstallationId,
    connectorOwner,
    connectorRegistry,
    connectorAuthorityCleanup,
    connectorBootEpoch,
    sessionConnectorAttachmentStore,
    messageQueueStore,
    activityService,
    auditLog,
    auditAccounts,
    agentPauses,
  };
}

/** What {@link wireCoreStores} hands the steps after it. */
export type WireCoreStoresResult = Awaited<ReturnType<typeof wireCoreStores>>;

/**
 * Refuse to go on booting without the room outbox leases. An empty slot lets every boot write
 * every hand-off and report row (`heldHere` answers yes), which is meant for unit tests only;
 * a server that forgot to register them would let two boots carry out one row. A boot error
 * says why at once instead (DOR-5217).
 *
 * @param step - The startup step about to build rooms or report-back, for the error.
 * @throws {Error} When no leases are registered.
 */
export function requireOutboxLeases(step: string): void {
  if (!outboxLeases()) {
    throw new Error(
      `Startup: the room outbox leases are not registered before ${step}. wireCoreStores() registers them.`
    );
  }
}
