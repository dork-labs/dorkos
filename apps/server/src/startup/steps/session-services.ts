/**
 * Start chat, to-do, permission, notification and session services before
 * any runtime can take a turn.
 *
 * @module startup/steps/session-services
 */
import { createComputerTurnPort } from '../../services/session/turn-port/computer-turn-port.js';
import {
  getComputerTurnPort,
  setComputerTurnPort,
} from '../../services/session/turn-port/index.js';
import { setComputerReads } from '../../services/core/computer-reads/computer-reads.js';
import { setTurnPreparer } from '../../services/session/turn-port/preparers.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import {
  accountRoomSignals,
  agentChatMoveTarget,
  readTurnAccountFacts,
} from '../turn-account-facts.js';
import { predictLaunchBillsPerToken } from '../../services/runtimes/claude-code/messaging/per-token-billing.js';
import { resolveTurnRuntimeType } from '../../services/runtimes/shared/resolve-agent-runtime-type.js';
import { runRoomFilesStep } from '../../services/rooms/turn-door/room-files.js';
import { initSeenVersions } from '../../services/session/new-since/seen-versions.js';
import { IS_DEV_BUILD, SERVER_VERSION } from '../../lib/version.js';
import { connectedAppFacts } from '../../services/connectors/access/team-writes/unasked-writes-store.js';
import {
  SessionStartedByStore,
  setSessionStartedByStore,
  setChatBirths,
  startedByStarterRows,
} from '../../services/conversations/chat-origin/session-started-by-store.js';
import {
  setSessionTouchStore,
  SessionTouchStore,
} from '../../services/conversations/chat-origin/session-touch-store.js';
import {
  cancelChatStart,
  insertChatStart,
  setChatStarterRows,
} from '../../services/session/origin/chat-start-birth.js';
import { setStartWorkService, StartWorkService } from '../../services/extensions/start-work.js';
import { projectRegistry } from '../../services/projects/project-registry.js';
import {
  setAgentSendService,
  AgentSendService,
} from '../../services/extensions/agent-send/agent-send.js';
import { AgentSendStore } from '../../services/extensions/agent-send/agent-send-store.js';
import {
  canonicalChatId,
  emitChatActivity,
  wireChatMessaging,
} from '../../services/conversations/chat-messages/chat-message-wiring.js';
import { backgroundEndingWriter } from '../../services/conversations/chat-messages/stops/background-stop-record.js';
import {
  backgroundEndingReport,
  turnWorkStoppedReport,
} from '../../services/session/turn-cutoff/background-ended.js';
import {
  backgroundEndedWake,
  heldWorkGoneWake,
  type BackgroundWakeDeps,
} from '../../services/runs/effects/background-wake.js';
import { knownChatCwd } from '../../services/core/runtime-seam/live-runtime-cwd.js';
import { scheduledOriginStamp } from '../../services/tasks/agent-mode/agent-mode-run-origin.js';
import { ceilingForCarryOn } from '../../services/core/turn-power/carry-on-ceiling.js';
import { approvalStillOpen } from '../../services/core/approvals/index.js';
import { DEFAULT_CWD } from '../../lib/resolve-root.js';
import { peekProjector } from '../../services/session/session-state-projector.js';
import {
  connectBackgroundEndingReporter,
  connectTurnWorkStoppedReporter,
} from '../../services/runtimes/shared/background/background-endings.js';
import { setSpinOffTurnPort } from '../../services/conversations/chat-messages/startup/spin-off-startup.js';
import { getRunRecord, handOverTurn, turnPort, wakeChat } from '../../services/runs/index.js';
import { chatStaysOnNow } from '../computers/remote-hand-over.js';
import { localTodoStarts } from '../computers/todo-starts.js';
import { continuedRoomRunIsCurrent } from '../../services/runs/effects/move-waiting-run.js';
import { ChatMessageStore } from '../../services/conversations/chat-messages/chat-message-store.js';
import { wireChatRowsPort, wireRunLifecycle } from '../space-views.js';
import { wireTodoTurns } from './todos/todo-turn-boot.js';
import { wakeAccountWaits } from '../../services/runs/account-wake.js';
import { wireWorkClaims } from '../../services/conversations/claims/work-claim-wiring.js';
import { wireProgramClaims } from '../../services/conversations/claims/program-claim-wiring.js';
import { liveProgramIds } from '../../services/core/auth/programs/program-store.js';
import { onProgramKeyVerified } from '../../services/core/auth/session-gate.js';
import { recordAudit } from '../../services/record/audit/audit-trail.js';
import { wireOwnerMade } from './permissions/owner-made-wiring.js';
import { ownerMadeRecord } from '../../services/core/owner-made.js';
import { setTrustedSourcesPort } from '../../services/core/turn-power/mark-record/trusted-sources.js';
import {
  setOnEveryAgentEnded,
  createEveryAgentEndedRecorder,
} from '../../services/connectors/every-agent-activity.js';
import {
  ArrivalRecord,
  askForOldDefaultAllows,
  listTrustedSources,
  PersonSetPermissions,
  PermissionObserver,
  readAgentPermissionsFromManifest,
  permissionActions,
  narrowingReader,
  observedPermissionReader,
  narrowingContext,
  outsideTextStopAt,
} from '../../services/core/permissions/index.js';
import path from 'path';
import { logger, logError } from '../../lib/logger.js';
import type { PermissionAreaId } from '@dorkos/shared/permissions';
import { composeCapabilityRegistryForDocs } from '../../services/core/self-description/dorkos-registry.js';
import { initPermissionGate } from '../../services/core/capabilities/index.js';
import { configManager } from '../../services/core/config-manager.js';
import { env } from '../../env.js';
import { NotificationStore } from '../../services/notifications/notification-store.js';
import {
  NotificationService,
  setNotificationService,
} from '../../services/notifications/notification-service.js';
import { raiseInstallIdMissing } from '../../services/notifications/emitters/install-id-missing.js';
import { PushSubscriptionStore } from '../../services/notifications/push-subscription-store.js';
import { WebPushChannel } from '../../services/notifications/channels/web-push.js';
import {
  setEscalationService,
  EscalationService,
} from '../../services/notifications/escalation-service.js';
import { NOTIFICATION_PREFS_DEFAULTS } from '@dorkos/shared/config-schema';
import {
  startLimitPlanning,
  installContinueService,
  installResumeService,
  installAgentLimitMoves,
} from '../../services/session/index.js';
import {
  probeForReset,
  recheckSigninByProbe,
} from '../../services/runtimes/claude-code/accounts/account-probe.js';
import { startSigninCredentialWatch } from '../../services/runtimes/claude-code/accounts/signin-credential-watch.js';
import { setSigninRecheck } from '../../services/telemetry/index.js';
import { watchAskResolution } from '../../services/notifications/emitters/ask-resolution.js';
import { watchRuntimeSigninFailures } from '../../services/notifications/emitters/runtime-signin.js';
import { watchAccountSigninReviews } from '../../services/notifications/emitters/account-signin-review.js';
import { creditsCanBeHad } from '../../services/core/cloud/credits-availability.js';
import { creditsTurnedOnFor } from '../../services/core/cloud/credits-defaults.js';
import { watchCreditsRefusals } from '../../services/notifications/emitters/credits-refused.js';
import { announceInstalledVersion } from '../../services/notifications/emitters/update-installed.js';
import { warnAboutGitProtection } from '../../lib/git-safety.js';
import { watchShiftReport } from '../../services/notifications/emitters/shift-report.js';
import {
  DeclaredReaders,
  setDeclaredReaders,
} from '../../services/core/turn-power/declared-readers.js';
import { continueOnAccount } from '../../services/session/fleet/continue-on-runtime.js';
import { getChatLinkStore } from '../../services/session/fleet/chat-link-store.js';
import { followMovedChat } from '../../services/session/turn-port/follow-moved-chat.js';
import { recordChatAccountOut } from '../../services/session/turn-port/chat-account-out.js';
import { outAccountOf } from '../accounts/out-account.js';
import { localBirthGuard, pendingAgentRunBirth } from '../computers/agent-run-starts.js';
import { describeSessionFor } from '../../services/extensions/agent-send/agent-send-defaults.js';
import { isChatSendable } from '../../services/conversations/chat-messages/chat-target.js';
import { localExtensionDestination } from '../computers/extension-starts.js';
import type { OpenConfigAndDatabaseResult } from './config-and-database.js';
import { requireOutboxLeases, type WireCoreStoresResult } from './core-stores.js';
import type { ClaimDataDirectoryResult } from './data-directory.js';
import type { ServerRefs } from '../server-refs.js';
import type { ComputerRulesInputs } from '../compose/computer-rules.js';

/** What {@link wireSessionServices} reads from the startup steps before it. */
export interface WireSessionServicesInput {
  db: OpenConfigAndDatabaseResult['db'];
  activityService: WireCoreStoresResult['activityService'];
  dorkHome: ClaimDataDirectoryResult['dorkHome'];
  /** Agents the boot fold holds pending in memory this run (DOR-5604). */
  heldAgentIds?: readonly string[];
  /** What the permission gate reads from the space side (`compose/computer.ts`). */
  rules: ComputerRulesInputs;
}

/**
 * Wire the session services, permission gate and notification pipeline.
 *
 * @param refs - The server's live references, which shutdown reads.
 * @param built - What the steps before this one built.
 */
export async function wireSessionServices(refs: ServerRefs, built: WireSessionServicesInput) {
  const { db, activityService, dorkHome, rules } = built;
  const { todoLaunch, reserveChat } = localTodoStarts(db) ?? {};
  // Report-back carries out outbox rows: only under the run record's leases (DOR-5217).
  requireOutboxLeases('report-back');
  // Who started a chat that no person typed into, and the seam that starts
  // one for an extension (`api.startWork`, `ctx.sessions.start`, spec
  // `flow-multiproject` §7.7). Before extensions start, so a `register()` that
  // starts work finds it; the name lookup reads the manager at call time.
  const sessionStartedByStore = new SessionStartedByStore(db);
  setSessionStartedByStore(sessionStartedByStore);
  // A new chat's birth writes its starter row through this, inside its own transaction.
  // Only this Mac's composition registers it; it is never a wire operation (C13 S1).
  setChatStarterRows(startedByStarterRows);
  setChatBirths({ insert: insertChatStart, cancel: cancelChatStart });
  // When you opened or wrote in each chat (spec `your-activity-first` D1),
  // written by the session routes for a person at the app and read by the
  // fourth origin overlay below.
  setSessionTouchStore(new SessionTouchStore(db));
  setStartWorkService(
    new StartWorkService({
      store: sessionStartedByStore,
      projects: projectRegistry,
      extensionName: (id) => refs.extensionManager?.get(id)?.manifest.name ?? id,
      activity: activityService,
      taskStore: () => refs.taskStore,
    })
  );
  setComputerTurnPort(
    createComputerTurnPort({
      extensionStart: localExtensionDestination(db),
      meshCore: () => refs.meshCore,
      roomSessionPlace: () => refs.roomSessionPlacePort,
      agentRunBirth: (request, home) => pendingAgentRunBirth(db, request, home),
      todoLaunch,
      // What the space side asks this computer about a start (T17c).
      registry: runtimeRegistry,
      // A room's turn launches on its own path (T10): the registry and the runtime ladder.
      roomLaunch: {
        runtimes: runtimeRegistry,
        runtimeTypeOf: resolveTurnRuntimeType,
        // Read at call time: the room's binding port is wired later in boot.
        pendingSeatBirth: (sessionId) => refs.roomSessionPlacePort?.pendingSeatBirth?.(sessionId),
        continuedRoomRunIsCurrent: (tx, request) =>
          continuedRoomRunIsCurrent(tx, getRunRecord()?.store, request),
      },
      // The runtime a chat is bound to, never a default: a protected start's binding (T11b).
      boundRuntimeOf: (sessionId) =>
        runtimeRegistry.getSessionBindings([sessionId]).get(sessionId)?.runtime,
      // The accounts a run could use, read here for the space side's account rule (DOR-5190).
      accountFacts: readTurnAccountFacts,
      // A stored or inherited API key bills every launch per token: then no move is safe.
      billsPerToken: () => predictLaunchBillsPerToken(),
      // An agent's chat whose account is out goes on in a new chat (DOR-5190, `continue`).
      continueChat: ({ sessionId, why, resetsAt }) => continueOnAccount(sessionId, why, resetsAt),
      // A run sent to a chat that already moved runs where the move went, bounded.
      followChat: (request) =>
        followMovedChat(request, {
          links: getChatLinkStore,
          describe: describeSessionFor(() => refs.roomSessionPlacePort),
          isChatSendable,
        }),
      // A person's chat whose account is out gets the composer's continue choices.
      chatAccountOut: (request) => recordChatAccountOut(request, outAccountOf),
      // "Stop all background work" and a task stop reach the chat's own runtime (DOR-3844).
      runtimeOf: (sessionId) => runtimeRegistry.resolveForSession(sessionId),
      chatOfRun: (runId) => getRunRecord()?.port.get(runId)?.sessionId,
    })
  );
  // The space side reads how a turn would start here (T17c), through the port the domains share.
  setComputerReads(getComputerTurnPort);
  // A room turn's worktree refresh, run when the turn launches, by name (`room-files`).
  setTurnPreparer('room-files', (preparation, sessionId) =>
    runRoomFilesStep(preparation, sessionId)
  );
  // The seam behind `ctx.agent.send` (DOR-2683): an extension sending one of
  // the person's agents a message. Built before extensions start, beside the
  // start-work seam it opens kept chats through; Mesh is read at call time,
  // since it starts later. Started once the runtimes are registered.
  setAgentSendService(
    new AgentSendService({
      store: new AgentSendStore(db, undefined, localBirthGuard()),
      extensionName: (id) => refs.extensionManager?.get(id)?.manifest.name ?? id,
      meshCore: () => refs.meshCore,
      // Wired later in boot; read at call time, like Mesh.
      roomSessionPlace: () => refs.roomSessionPlacePort,
      staysOn: chatStaysOnNow,
    })
  );
  // Chats messaging chats (spec `spin-off-chats`): `chat_send`, `chat_read`
  // and `chat_stop`, the sender stamp, and the ceiling a chat-sent queue row
  // launches under. Wired before any runtime turn can run, so a row adopted
  // after a restart already finds its ceiling.
  const chatMessageStore = new ChatMessageStore(db);
  // A chat whose background work ended with no turn after it is woken once, through the run
  // record; never twice in a row for work a wake's own turn set going.
  const backgroundWakes: BackgroundWakeDeps = {
    wake: wakeChat,
    canonicalId: canonicalChatId,
    latestRun: (sessionId) => getRunRecord()?.store.listForChat(sessionId).at(-1),
    // Never stronger than the chat's latest turn: its hold and any teammate's limit.
    ceilingOf: ceilingForCarryOn,
    // Where the chat runs, else the default folder, as the sign-in resume does: the wake then
    // starts only a chat still stored there.
    cwdOf: (sessionId) => peekProjector(sessionId)?.cwd ?? DEFAULT_CWD,
  };
  const chatMessaging = wireChatMessaging({
    db,
    store: chatMessageStore,
    meshCore: () => refs.meshCore,
    roomSessionPlace: () => refs.roomSessionPlacePort,
    // A chat message starts its turn through the turn port (T6b).
    turns: { handOver: handOverTurn, port: turnPort, staysOn: chatStaysOnNow },
    wakeHeld: heldWorkGoneWake(backgroundWakes),
    cardOpen: (cardId) => approvalStillOpen(db, cardId),
    scheduledOriginOf: (sessionId) => scheduledOriginStamp(sessionId, refs.taskStore),
    // A message given up after a day with every agent program busy tells the chat that sent it.
    undelivered: {
      wake: (request) => {
        // Undoes the message's own ending, which the dispatcher then tries again.
        if (!getRunRecord()) throw new Error('The run record is not built yet.');
        wakeChat(request);
      },
      cwdOf: (sessionId) => knownChatCwd(db, sessionId),
      ceilingOf: ceilingForCarryOn,
    },
  });
  // The computer side's view of those rows: a rekey carries them, a history reads stops.
  wireChatRowsPort(chatMessageStore);
  // When DorkOS itself ends a chat's background work, the chat keeps a line saying why (DOR-3844),
  // and the ceiling wakes it once so its agent hears.
  // A line saved before its close whose outcome a stop cut off says some may still run.
  chatMessageStore.settlePendingBackgroundStops();
  connectBackgroundEndingReporter(
    backgroundEndingReport(
      backgroundEndingWriter({
        store: chatMessageStore,
        canonicalId: canonicalChatId,
        announce: emitChatActivity,
      }),
      backgroundEndedWake(backgroundWakes)
    )
  );
  // A Stop that ended its own turn's background jobs tells the chat's next turn (DOR-3285).
  connectTurnWorkStoppedReporter(turnWorkStoppedReport());
  // A spin-off's first turn starts through the turn port (T6).
  setSpinOffTurnPort({ handOver: handOverTurn, port: turnPort });
  // What agents promised (spec `heartbeats` §12). The due timers are rebuilt
  // from the table here, so a restart loses no wake and no missed mark.
  // An agent's to-dos start on their own when it has a free slot, in list order (ADR 261214-165920).
  const meshCore = () => refs.meshCore;
  const { todos: todoPromises, workQueue } = wireTodoTurns({ db, meshCore, reserveChat });
  refs.todoWiring = todoPromises;
  refs.workQueueWiring = workQueue;
  // One agent's chats claiming work so two never take the same job (DOR-4019).
  const workClaims = (refs.workClaimWiring = wireWorkClaims({
    db,
    meshCore: () => refs.meshCore,
    liveKeys: (keyIds) => liveProgramIds(db, keyIds),
  }));
  // A session outside DorkOS claiming work by its own API key (DOR-5463): any call its key
  // makes keeps its claims alive, and a key that stops working ends them.
  const programClaims = wireProgramClaims({
    db,
    liveKeys: (keyIds) => liveProgramIds(db, keyIds),
    audit: recordAudit,
  });
  const stopRenewing = onProgramKeyVerified((keyId) => programClaims.service.renew(keyId));
  refs.programClaimWiring = {
    ...programClaims,
    stop: () => {
      stopRenewing();
      programClaims.stop();
    },
  };
  // Sharing with every agent that ends as a side effect (a disconnect, a move
  // to a DorkOS account) is recorded too, so every change to it leaves a
  // trace. Set here, before any provider registers, so boot-time changes count.
  setOnEveryAgentEnded(createEveryAgentEndedRecorder(activityService));
  // Records a change to an agent's permissions that was made by editing its
  // settings file rather than through DorkOS. The last-seen values live in
  // DorkOS's own data directory, never the agent's.
  // Agents that arrived and whose folder's settings have not been screened yet
  // (review D1). Built with the observer so both exist before any agent does.
  const arrivalRecord = new ArrivalRecord({
    file: path.join(dorkHome, 'permissions', 'pending-arrivals.json'),
    logger,
    held: built.heldAgentIds,
  });
  // What a person set for each agent, kept where no agent can write: the floor
  // its own settings file can tighten but never loosen (DOR-3107).
  const personSetPermissions = new PersonSetPermissions({
    file: path.join(dorkHome, 'permissions', 'person-set-agent-permissions.json'),
    logger,
    // An entry the agent id fold can't vouch for, or one for an agent it
    // holds, only narrows against these (DOR-5632).
    defaults: () => narrowingContext(configManager, refs.capabilityRegistry),
    held: (agentId) => arrivalRecord.isHeld(agentId),
  });
  // Everyone's Allows from before one could count become Ask, once, before the gate reads them.
  const oldDefaultAllows = askForOldDefaultAllows(
    {
      get: () => configManager.get('permissions'),
      set: (next) =>
        configManager.set('permissions', { ...configManager.get('permissions'), ...next }),
    },
    personSetPermissions
  );
  // Which agents the owner made, and a person's marks (spec `fewer-asks` §7.3).
  wireOwnerMade(refs, dorkHome, activityService);
  // The owner's trusted sources, read fresh, for agents the owner made (`fewer-asks` §7.2, §7.3).
  setTrustedSourcesPort({
    list: listTrustedSources,
    ownerMadeAt: (agentPath) => {
      const id = refs.meshCore?.getByPath(agentPath)?.id;
      return id !== undefined && ownerMadeRecord()?.isOwnerMade(id) === true;
    },
    ...connectedAppFacts(db),
    // The "Outside text" switch (§7.1): the stop already applies §7.3.
    outsideTextOff: (agentPath) => outsideTextStopAt(agentPath) === 'off',
  });
  // The tasks and agents that said they read outside text, kept where no agent
  // can write: a file edited back to false never clears one (DOR-3969).
  setDeclaredReaders(
    new DeclaredReaders({
      file: path.join(dorkHome, 'permissions', 'declared-outside-readers.json'),
      logger,
    })
  );
  const permissionObserver = new PermissionObserver({
    snapshotFile: path.join(dorkHome, 'permissions', 'observed-agent-permissions.json'),
    agentAt: (agentPath) => {
      const agent = refs.meshCore?.listWithPaths().find((a) => a.projectPath === agentPath);
      return agent ? { id: agent.id, name: agent.displayName || agent.name } : undefined;
    },
    // The whole static catalog, not the live registry: this is built before the
    // live registry is composed, and every action's area is fixed in code.
    read: readAgentPermissionsFromManifest,
    areaOfAction: (() => {
      let areas: Map<string, PermissionAreaId | null> | undefined;
      return (actionId: string) => {
        areas ??= new Map(
          permissionActions(composeCapabilityRegistryForDocs()).map((a) => [a.id, a.area])
        );
        return areas.get(actionId);
      };
    })(),
    activity: activityService,
    logger,
  });

  // The permission gate's sources, wired right after the observer and the arrival record
  // exist, before anything that can start a session, a scheduled run or a room turn (relay
  // connections, community subscriptions, the task scheduler): all of them read an agent's
  // own settings through this reader, the one place an arriving agent's unscreened folder
  // settings are narrowed (review D1). `rules` reads Mesh and the registry lazily; until
  // the gate is wired its default reader reads no agent's own settings at all.
  initPermissionGate({
    readConfig: () => configManager.get('permissions'),
    // Fresh off the manifest on every call, and compared with the last value
    // DorkOS saw, so an edit made outside DorkOS is recorded (not blocked).
    readAgentPermissions: narrowingReader(observedPermissionReader(permissionObserver), {
      arrivals: arrivalRecord,
      personSet: personSetPermissions,
      agentAt: rules.agentIdAt,
      context: () => narrowingContext(configManager, rules.capabilityRegistry()),
    }),
    // The tool-list builders hide an action whose permission is Blocked; they
    // read this catalog, per build, off the composed registry.
    listActions: () => permissionActions(rules.capabilityRegistry()),
    // What `session_start` holds an inherited level to (DOR-3147): unknown
    // until the record is seeded, so a broken record can only make it stricter.
    personSetFilesAndCommands: (agentPath) => {
      if (!personSetPermissions.isSeeded()) return 'unknown';
      const agentId = rules.agentIdAt(agentPath);
      if (!agentId) return 'unknown';
      return personSetPermissions.get(agentId)?.filesAndCommands ?? null;
    },
    // Whether an agent is still an unscreened arrival (DOR-5746): a Full it only
    // inherits opens its own folder once it is screened. No registered agent reads as held.
    arrivalPending: (agentPath) => {
      const agentId = rules.agentIdAt(agentPath);
      return agentId === undefined || arrivalRecord.isPending(agentId);
    },
  });
  // The environment variable wins when set; otherwise the setting (default 365).
  const retentionDays =
    env.DORKOS_ACTIVITY_RETENTION_DAYS ?? configManager.get('activity').retentionDays;
  try {
    const pruned = await activityService.prune(retentionDays);
    if (pruned > 0) {
      logger.info(`[Activity] Pruned ${pruned} events older than ${retentionDays} days`);
    }
  } catch (err) {
    logger.warn('[Activity] Startup prune failed', logError(err));
  }

  // The notification pipeline (spec `notification-system`), built EARLY and
  // deliberately: the dead-letter hook and the mesh liveness observer both
  // subscribe further down, and a notification raised between their
  // subscription and this line would be lost. The only thing it needs now is
  // the database; its out-of-app leg is read per send from `relayChannelDeps`,
  // which the relay wiring assigns once the adapters exist.
  //
  // Every seam that RAISES a notification calls the module-level `notify`
  // rather than holding this, so a projector, an MCP tool and a route do not
  // each grow a dependency on the inbox in order to say one sentence.
  const notificationStore = new NotificationStore(db);
  const notificationService = new NotificationService(notificationStore, {
    relay: () => refs.relayChannelDeps,
  });
  setNotificationService(notificationService);
  // The install's id file went missing after agents were folded from it: say so once (DOR-5604).
  raiseInstallIdMissing();

  // The escalation ladder (spec `notification-system` task 4.3,
  // ADR 260819-234829): what happens when nobody answers. Built beside the
  // pipeline for the same boot-order reason — a session that errors during
  // startup arms a timer through the module-level `armEscalation`, which is a
  // no-op until this line runs.
  const pushSubscriptions = new PushSubscriptionStore(db);
  const webPushChannel = new WebPushChannel({ dorkHome, subscriptions: pushSubscriptions });
  setEscalationService(
    new EscalationService({
      store: notificationStore,
      push: webPushChannel,
      relay: () => refs.relayChannelDeps,
      // Read live, never cached: turning the knob to `never` has to silence a
      // timer that is already running, not only the next one.
      readDelay: () =>
        configManager.get('notifications')?.escalation?.phoneAfterMinutes ??
        NOTIFICATION_PREFS_DEFAULTS.escalation.phoneAfterMinutes,
    })
  );

  // What a run's ending tells the person, and a computer's notices, rendered here.
  wireRunLifecycle(db, todoPromises.runEndAsksPerson);
  // What happens next when a session's account runs out: its plan and state,
  // the advisor's claims, and the recorder behind `accounts.markContinued`
  // (spec claude-account-fleet D9 and §X). After the usage store, which it
  // watches, and the Activity feed, which records each move.
  {
    const stopPlanning = startLimitPlanning();
    // Read when an automatic handoff or resume fires, long after boot: the app and its
    // Mesh and room ports exist by then (the app is created further down).
    const launchDeps = () => ({
      meshCore: refs.meshCore,
      roomSessionPlace: refs.roomSessionPlacePort,
      // The automatic move starts its new chat through the turn port (T6e).
      turns: { handOver: handOverTurn, port: turnPort, staysOn: chatStaysOnNow },
    });
    const uninstallContinue = installContinueService({ activity: activityService, launchDeps });
    // Waits for an account's reset, confirms it with a reading and resumes the
    // session by itself. After the planner, which settles pre-restart `auto`
    // plans before this re-arms the stored waits.
    const uninstallResume = installResumeService({
      launchDeps,
      // A resume is saved as a run through the turn port, and waits for a slot (T6e).
      port: turnPort,
      // Task 2.2's idle probe, for an account the store cannot confirm on its
      // own. An account it cannot probe is still confirmed from store readings.
      probe: probeForReset,
    });
    // An agent's chat whose account ran out moves to another by itself, now
    // and whenever an account may have room again. After the continue
    // service, whose automatic handoff fires the move.
    const stopAgentMoves = installAgentLimitMoves({
      pickTarget: agentChatMoveTarget,
      triggers: accountRoomSignals(),
    });
    refs.stopSessionContinuation = () => {
      stopAgentMoves();
      uninstallResume();
      stopPlanning();
      uninstallContinue();
    };
  }
  // How every Ask ended — including the ones nobody answered.
  watchAskResolution();
  // A runtime whose sign-in stopped working, noticed at whichever turn trips
  // over it first — including the 3am ones nobody is watching (DOR-1654).
  watchRuntimeSigninFailures({
    onSignedInAgain: wakeAccountWaits,
    creditsTurnedOnFor: (runtime) => creditsTurnedOnFor(runtime, creditsCanBeHad),
  });
  // One failed sign-in is re-checked before anybody is told (DOR-4424). Not
  // under the test runtime, whose accounts are not real folders to probe.
  if (!env.DORKOS_TEST_RUNTIME) {
    setSigninRecheck((runtime, accountRoot) =>
      runtime === 'claude-code'
        ? recheckSigninByProbe(accountRoot)
        : Promise.resolve('unknown' as const)
    );
  }
  // A signed-out Claude account signed in again from the command line is
  // probed and cleared (DOR-4425). Off under the test runtime, inside the call.
  refs.stopSigninCredentialWatch = startSigninCredentialWatch({
    testRuntime: Boolean(env.DORKOS_TEST_RUNTIME),
  });
  // A new or changed Claude sign-in, said once as a notice; it never holds a turn (DOR-3245).
  watchAccountSigninReviews(activityService);
  // A turn DorkOS credits refused, told whoever started it, so a refused
  // scheduled task or room turn is never silent (ADR 261001-000811).
  watchCreditsRefusals();
  // Nothing tells the server it was updated, so it compares versions on boot.
  initSeenVersions(dorkHome, { version: SERVER_VERSION, dev: IS_DEV_BUILD });
  void announceInstalledVersion(dorkHome);
  // Git older than 2.38 cannot refuse a folder set up to look like a git
  // repository; say so once, in plain words (DOR-2326).
  void warnAboutGitProtection();
  // "While you were away" — composed once the day's first activity arrives.
  watchShiftReport(notificationStore, () => configManager.get('onboarding'));
  return {
    chatMessaging,
    todoPromises,
    workQueue,
    workClaims,
    programClaims,
    arrivalRecord,
    personSetPermissions,
    oldDefaultAllows,
    permissionObserver,
    notificationService,
    pushSubscriptions,
    webPushChannel,
  };
}

/** What {@link wireSessionServices} hands the steps after it. */
export type WireSessionServicesResult = Awaited<ReturnType<typeof wireSessionServices>>;
