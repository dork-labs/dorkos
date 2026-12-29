/**
 * Work that starts once the server is listening: canvas sweeps, recovery of
 * interrupted work, the health and snapshot timers, managed connector recovery,
 * remote access and DorkOS credits.
 *
 * Moved out of `index.ts` unchanged; it runs at the same point in `start()`.
 *
 * @module startup/steps/after-listen
 */
import { isReplayIsolated } from '../../lib/replay/isolation.js';
import { sweepOrphanedCanvases } from '../../services/canvas/sweep-orphaned-canvases.js';
import { peekCanvasService } from '../../services/canvas/index.js';
import { aggregateSessionList } from '../../services/session/catalog/aggregate-session-list.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { env } from '../../env.js';
import { DEFAULT_CWD } from '../../lib/resolve-root.js';
import { logger, logError } from '../../lib/logger.js';
import { startUpdateNotices } from '../marketplace-notices/start-update-notices.js';
import { sharedBackgroundWorkLedger } from '../../services/runtimes/claude-code/messaging/background-work-ledger.js';
import { sweepOrphanedMessageQueues } from '../../services/session/index.js';
import { resumeStrandedChatQueues } from '../../services/extensions/agent-send/agent-send-defaults.js';
import { agentPause } from '../../services/mesh/pause/agent-pause.js';
import { getRunRecord, recoverRuns, startRunEffects } from '../../services/runs/index.js';
import { startTurnUsageRetention } from '../../services/runs/turn-usage/turn-usage-retention.js';
import {
  getChatMessageService,
  getChatReportBack,
  recoverChatReports,
} from '../../services/conversations/chat-messages/chat-message-current.js';
import { reportLeaseOwner } from '../../services/conversations/chat-messages/report-back/report-lease-owner.js';
import { setRoomOutboxOwner } from '../../services/runs/effects/handlers/room-outboxes.js';
import { sweepExpiredTurnContext } from '../../services/session/turn-context/record-turn-context.js';
import { INTERVALS } from '../../config/constants.js';
import { clearKeptSnapshotDetails, takeDailySnapshot } from '@dorkos/db';
import {
  sweepSessionAttachments,
  SESSION_ATTACHMENT_SWEEP_INTERVAL_MS,
} from '../../services/session/attachments/index.js';
import { scheduleJittered } from '../../lib/jittered-schedule.js';
import { getCloudLinkManager } from '../../services/core/auth/cloud-link.js';
import {
  autostartOwnTunnel,
  currentRemoteBootPlan,
} from '../../services/core/remote/remote-boot.js';
import { configManager } from '../../services/core/config-manager.js';
import { getLocalCockpitPort } from '../../lib/trusted-origins.js';
import { canExpose } from '../../services/core/auth/exposure-guard.js';
import { tunnelManager } from '../../services/core/tunnel-manager.js';
import { eventFanOut } from '../../services/core/event-fan-out.js';
import { ensureCreditsClaudeRoot } from '../../services/runtimes/claude-code/credits-root.js';
import {
  startCreditsLifecycle,
  revokeHeldCreditsToken,
} from '../../services/core/cloud/credits-inference.js';
import { managedRemoteCoordinator } from '../../services/core/remote/live/managed-remote.js';
import {
  stopCodexCreditsTurns,
  fillCreditsGapsOnNewLink,
} from '../../services/core/cloud/credits-runtimes.js';
import { openCodeServerManager } from '../../services/runtimes/opencode/index.js';
import { readCloudAccountKey } from '../../services/core/cloud/v1-client.js';
import type { ClaimDataDirectoryResult } from './data-directory.js';
import type { WireRoomsResult } from './rooms.js';
import type { WireDocDeliveryResult } from './doc-delivery.js';
import type { OpenConfigAndDatabaseResult } from './config-and-database.js';
import type { WireConnectorEventsAndApprovalsResult } from './connector-events-approvals.js';
import type { WireConnectorServicesResult } from './connector-services.js';
import type { ServerRefs } from '../server-refs.js';
import { serverRolePolicy } from '../compose/role-policy.js';
import { frontDoorReadAudience } from '../../lib/caller-principal.js';
import { getLatestVersion } from '../../services/core/update-checker.js';
import {
  liveHubDeps,
  startHubAssignmentSync,
} from '../../services/core/hub/hub-assignment-runner.js';
import { liveHubSessionsEndDeps, noteConfigSecretWrites } from '../hub/hub-sessions-end.js';
import {
  hubSigningPublicKey,
  signRelayTranscriptWithHubKey,
  signRulesCopyWithHubKey,
} from '../../services/core/hub/hub-signing-key.js';
import {
  setHubRelaySigner,
  setHubRelayWaker,
  setRemoteComputersExperiment,
  setRulesCopySigner,
} from '../../services/core/hub-relay/index.js';
import { hubRelayWake } from '../../services/core/hub/hub-relay-wake.js';
import { keepSessionRelayUp } from '../../services/core/session-relay/index.js';
import { readRelayPin } from '../../services/core/session-relay/pin-store.js';
import { setEnvComputerName } from '../../services/runtimes/shared/source/agent-context-source.js';
import { remoteComputersOn, startMacHome } from '../mac-home/mac-home.js';

/** What {@link startAfterListen} reads from the startup steps before it. */
export interface StartAfterListenInput {
  backgroundWorkCutShort: ClaimDataDirectoryResult['backgroundWorkCutShort'];
  roomStore: WireRoomsResult['roomStore'];
  recoverAcceptedPrivateSessions: WireDocDeliveryResult['recoverAcceptedPrivateSessions'];
  db: OpenConfigAndDatabaseResult['db'];
  backupsDir: OpenConfigAndDatabaseResult['backupsDir'];
  firstBoot: OpenConfigAndDatabaseResult['firstBoot'];
  dorkHome: ClaimDataDirectoryResult['dorkHome'];
  connectorEventInbox: WireConnectorEventsAndApprovalsResult['connectorEventInbox'];
  connectorEventSessionSource: WireConnectorServicesResult['connectorEventSessionSource'];
  connectorAuthenticationFlows: WireConnectorServicesResult['connectorAuthenticationFlows'];
  recoverConnectorEventDelivery: WireConnectorEventsAndApprovalsResult['recoverConnectorEventDelivery'];
  connectorEventGrants: WireConnectorServicesResult['connectorEventGrants'];
  connectorEventService: WireConnectorServicesResult['connectorEventService'];
  connectorEventPull: WireConnectorServicesResult['connectorEventPull'];
  managedConnectorAuthority: WireConnectorEventsAndApprovalsResult['managedConnectorAuthority'];
  connectorLifecycle: WireConnectorServicesResult['connectorLifecycle'];
  managedUsageMirrors: WireConnectorServicesResult['managedUsageMirrors'];
  PORT: number;
  docDeliveryRunner: WireDocDeliveryResult['docDeliveryRunner'];
}

/**
 * Start the work that waits for the server to be listening.
 *
 * @param refs - The server's live references, which shutdown reads.
 * @param built - What the steps before this one built.
 */
export async function startAfterListen(refs: ServerRefs, built: StartAfterListenInput) {
  const {
    backgroundWorkCutShort,
    roomStore,
    recoverAcceptedPrivateSessions,
    db,
    backupsDir,
    firstBoot,
    dorkHome,
    connectorEventInbox,
    connectorEventSessionSource,
    connectorAuthenticationFlows,
    recoverConnectorEventDelivery,
    connectorEventGrants,
    connectorEventService,
    connectorEventPull,
    managedConnectorAuthority,
    connectorLifecycle,
    managedUsageMirrors,
    PORT,
    docDeliveryRunner,
  } = built;
  const rolePolicy = serverRolePolicy();

  // An agent computer's agents' `<env>` block names this computer (W12): set before any turn can
  // start or resume here, so the block is the same for every turn of this process.
  if (rolePolicy.isAgentComputer) setEnvComputerName(readRelayPin()?.computerName);

  // Recovery, first (spec `turns-survive-restarts` §7.3): every run a restart
  // ended is decided, and what follows it saved, before the worker carries
  // anything out and before any chat's queue resumes. Background work a
  // restart stopped wakes its chat through it (DOR-2065), as it always has: a
  // room's chat and a scheduled task's have no person waiting on the work.
  // The records are Claude Code's ledger's, so they name it as their runtime;
  // whether it wakes is that runtime's own declaration.
  const leftoverLedger = sharedBackgroundWorkLedger();
  // The report outbox's owner, before recovery: a dead boot's claimed report ends `interrupted`
  // in recovery's own pass (DOR-5217). Saved reports it hands back resume only once the worker
  // runs, below, after the rooms link is wired (DOR-3753).
  setRoomOutboxOwner(
    'report_to_parent',
    reportLeaseOwner(getChatReportBack, () => roomStore.handoffOutbox?.reports)
  );
  recoverRuns({
    lostWork: backgroundWorkCutShort.map((record) => ({ ...record, runtime: 'claude-code' })),
    release: (record) => leftoverLedger.release(record.key, record.since),
    drivenElsewhere: (sessionIds) =>
      new Set([
        ...roomStore.resolveRoomOrigins(sessionIds).keys(),
        ...(refs.taskStore?.resolveTaskOrigins(sessionIds).keys() ?? []),
      ]),
  });
  // The outbox's worker, next: the follow-ups runs saved are carried out from
  // here on, whatever below throws, and before any chat's queue resumes. Until
  // it runs, the "finished" emitter tells every turn itself.
  startRunEffects();
  // Chat messages' words for their waiting runs, and the messages an earlier
  // version held for a launch slot, started through the turn port (T6b).
  void getChatMessageService()
    ?.startTurns()
    .catch((error: unknown) => {
      logger.warn('[chat_send] could not adopt held messages', logError(error));
    });

  // The daily safety net, under everything a migration cannot see coming: once
  // per UTC day, now and on the hourly tick below. Here, not before listen(): its
  // scrub of the copy is synchronous and holds the event loop for a minute or
  // more on a big install, and before listen() that silence looked like a hung
  // start to the desktop app (`boot-progress.ts`). Before any await, so nothing
  // below can skip it. A failure is logged and survived: unlike the
  // pre-migration snapshot, nothing irreversible follows it.
  //
  // Skipped on a first boot so a brand-new install is not handed a `backups`
  // folder holding a copy of an empty database. The hourly tick picks the day up
  // later, by which time there may be something in it worth copying.
  if (!firstBoot) {
    // Then the copies already kept, so no two passes ever hold one file. Neither rejects.
    void takeDailySnapshot(db, backupsDir, logger).then(() =>
      clearKeptSnapshotDetails(backupsDir, logger)
    );
  }

  // Saved spin-off reports resume now, once the rooms link is wired (`mountCoreRoutes`): a report
  // into a room's old chat is refused before it (DOR-3753). The health tick asks again through
  // `recoverAcceptedPrivateSessions`, which finds nothing more to recover.
  void recoverChatReports().catch((error: unknown) => {
    logger.warn('[reports] startup recovery remains durable', logError(error));
  });

  // A hub reads who it belongs to and refuses everybody until it serves them
  // (DOR-2934). The server is listening, so Cloud's health check answers
  // while the first read is in flight.
  if (rolePolicy.isHub) {
    // Signing everyone out when Cloud asks, and noting each secret saved, so
    // the hub can say which ones to rotate.
    startHubAssignmentSync(
      dorkHome,
      liveHubDeps(dorkHome, undefined, liveHubSessionsEndDeps(dorkHome))
    );
    noteConfigSecretWrites(dorkHome);
    // The relay signs each computer's handshake with the hub's own key, which
    // signs only while the hub serves; the relay's signer signs relay
    // transcripts only, never a rules copy. Linking a computer also hands it
    // the key's public half, to pin.
    setHubRelaySigner(signRelayTranscriptWithHubKey, hubSigningPublicKey);
    // A chat opened on a computer that is not connected asks Cloud to wake
    // it; a hub with no Cloud key wakes nobody.
    setHubRelayWaker(hubRelayWake());
  }
  if (!rolePolicy.isAgentComputer) {
    // Agent computers' hello and calls, behind their experiment (spec
    // `space-computer-contract` W1); read once per connection. A Mac home
    // also ends its pipes' live connections when it is turned off (W6).
    setRemoteComputersExperiment(remoteComputersOn);
    // A home signs its runs' rules copies with the same key, under the rules
    // label only (W10); the signer refuses where this computer has no key.
    setRulesCopySigner(signRulesCopyWithHubKey);
  }
  // A person's Mac is a home other computers attach to through its own pipes
  // (spec `space-computer-contract` §4.6, W6): its key, its pipes' listeners.
  if (rolePolicy.isPersonalComputer) {
    await startMacHome(dorkHome).catch((error: unknown) => {
      logger.warn('[MacHome] could not start', logError(error));
    });
  }
  // An agent computer dials its home at boot and stays connected (spec
  // `space-computer-contract` §4.3). It reads the same facts as every other
  // dial, so a `computer` pin, no pin, a pause or a switch off dials nothing.
  keepSessionRelayUp();
  // Start the npm update check now, in the background, so the first settings
  // read already knows the latest version without waiting on it (DOR-3226).
  void getLatestVersion();
  /** The canvas sweep, listing the default folder only when a session is marked gone. */
  const sweepCanvases = (): Promise<number> =>
    sweepOrphanedCanvases(peekCanvasService(), async () => {
      const listing = await aggregateSessionList({
        runtimes: runtimeRegistry.listRuntimes(),
        projectDir: env.DORKOS_DEFAULT_CWD ?? DEFAULT_CWD,
      });
      return {
        sessions: listing.sessions.map((session) => ({ id: session.id, runtime: session.runtime })),
        degradedRuntimes: [...new Set(listing.warnings.map((w) => w.runtime))],
      };
    });

  // Start Tasks scheduler after server is listening; never on an agent
  // computer, which works only when its hub sends it something (DOR-2940).
  if (refs.schedulerService && rolePolicy.runsSchedules) {
    await refs.schedulerService.start();
    logger.info('[Tasks] Scheduler started');
  }

  // Messages other chats queued survive a restart, but nothing ran them until a
  // newer message reached the same chat, sometimes days later (DOR-3287). Resume
  // those chats now, and on the health tick for any row left with nothing to run it.
  // Mini apps' rows too: a pause holds them like any other (DOR-5232). So is every
  // row of a chat that was waiting for a free agent program, a person's words too.
  const resumeChatQueues = (): void => {
    void resumeStrandedChatQueues({
      meshCore: () => refs.meshCore,
      waitReasonOf: (id) => getRunRecord()?.port.runOfQueueRow(id)?.waitReason,
    }).catch((err: unknown) => {
      logger.warn('[DorkOS] could not resume chats’ queued messages', logError(err));
    });
  };
  resumeChatQueues();
  // A pause holds the messages queued for its agent (DOR-4327); lifting it runs
  // them now rather than at the next health tick.
  agentPause()?.onResumed(resumeChatQueues);

  // Run session health check periodically. Only ClaudeCodeRuntime needs the
  // eviction half, but the queue sweep is runtime-neutral and rides the same
  // cadence rather than adding a second timer, so it runs either way.
  refs.healthCheckInterval = setInterval(() => {
    refs.claudeRuntime?.checkSessionHealth();
    sweepOrphanedMessageQueues();
    resumeChatQueues();
    void sweepCanvases();
    void refs.connectorAgentRequests?.reconcile().catch((error: unknown) => {
      logger.warn('[Connections] Agent request recovery failed', logError(error));
    });
    recoverAcceptedPrivateSessions();
  }, INTERVALS.HEALTH_CHECK_MS);

  // Keep the daily snapshot honest on a server that is never restarted. The
  // check is cheap and idempotent (one file per UTC day), so it runs on a plain
  // hourly tick rather than trying to compute when midnight is — which is the
  // sort of arithmetic that quietly stops working across a DST change.
  //
  // The tick that takes a snapshot copies the database a few pages at a time
  // with SQLite's online backup, handing the event loop back between steps. It
  // used to be one `VACUUM INTO`, which held the thread for the whole copy:
  // 0.35 s for a 131 MB database (DOR-2906). Never rejects.
  refs.dailySnapshotInterval = setInterval(() => {
    void takeDailySnapshot(db, backupsDir, logger);
    // Turn-context text is kept 30 days at most (Security, Nov 8); the hourly
    // tick is fine-grained enough for a limit counted in days.
    void sweepExpiredTurnContext();
  }, INTERVALS.DAILY_SNAPSHOT_CHECK_MS);
  // And once now, in batches, rather than before listen, where a cold page
  // cache made it hold the boot for 50 s (DOR-5687).
  void sweepExpiredTurnContext();

  // Somebody has to own the disk that session images sit on. Once at boot, so a
  // server that is restarted daily still collects, then daily for one that is
  // never restarted. Never awaited and never allowed to reject: a sweep is
  // housekeeping, and housekeeping does not get to delay a boot or take a
  // process down (`session-attachment-sweep.ts`).
  const sweepImages = () => {
    void sweepSessionAttachments({ dorkHome }).catch((err: unknown) => {
      logger.warn('[session-attachments] sweep failed', { err });
    });
  };
  sweepImages();
  refs.sessionAttachmentSweepInterval = setInterval(
    sweepImages,
    SESSION_ATTACHMENT_SWEEP_INTERVAL_MS
  );

  // The turn usage ledger keeps `turnUsage.retentionMonths` of history
  // (DOR-5017): pruned now, then daily, a batch at a time. Never throws.
  startTurnUsageRetention({
    ledger: () => getRunRecord()?.usage,
    retentionMonths: () => configManager.get('turnUsage').retentionMonths,
  });

  const recoverManagedAuthority = () => {
    // All-state payload expiry also runs without a cloud link or live vendor.
    const now = new Date().toISOString();
    connectorEventInbox.sweepRetention(now);
    connectorEventInbox.sweepMetadata(now);
    connectorEventSessionSource.sweepPreparations(now);
    connectorAuthenticationFlows.expireAbandoned();
    const pendingDelivery = recoverConnectorEventDelivery();
    // Settles when every part has, so the jittered beat never overlaps a run.
    return Promise.allSettled([
      pendingDelivery,
      connectorEventGrants.recoverPending(AbortSignal.timeout(25_000)).catch(() => {
        logger.warn('[Connectors] Notification setup deferred');
      }),
      connectorEventService.recoverCleanup(AbortSignal.timeout(25_000)).catch(() => {
        logger.warn('[Connectors] Notification cleanup deferred');
      }),
      connectorEventPull
        .recover(AbortSignal.timeout(25_000))
        .then(async () => {
          // The pull can commit new inbox rows while a prior delivery pass is in
          // flight. Wait for that pass, then start another so newly pulled rows do
          // not wait for the next maintenance tick.
          await pendingDelivery;
          await recoverConnectorEventDelivery();
        })
        .catch(() => {
          logger.warn('[Connectors] Notification handoff deferred');
        }),
      managedConnectorAuthority
        .recoverPending(new AbortController().signal)
        .catch((error: unknown) => {
          logger.warn('[Connectors] Managed authority recovery failed', logError(error));
        }),
      // Removing an own-key account's access at the service is DorkOS's job
      // after a disconnect; a sign-in again nobody finished gives its account back.
      connectorLifecycle.finishOwedCleanups(AbortSignal.timeout(25_000)).catch((error: unknown) => {
        logger.warn('[Connectors] Account cleanup at the service deferred', logError(error));
      }),
    ]);
  };
  void recoverManagedAuthority();
  refs.managedAuthorityRecoveryInterval = scheduleJittered(recoverManagedAuthority, 30_000);
  const recoverManagedUsageMirrors = async () => {
    if (!getCloudLinkManager().getSummary().linked) return;
    await managedUsageMirrors.recover(50, new AbortController().signal).catch((error: unknown) => {
      logger.warn('[Connectors] Managed receipt recovery failed', logError(error));
    });
  };
  void recoverManagedUsageMirrors();
  refs.managedUsageMirrorRecoveryInterval = scheduleJittered(recoverManagedUsageMirrors, 60_000);

  // A sealed agent computer (DOR-2940) stops here: no tunnel, no DorkOS
  // account link and no credits, since its accounts will come from its hub.
  // Retained document work still runs: it is this machine's own agents' work.
  if (rolePolicy.isAgentComputer) {
    docDeliveryRunner.start();
    return;
  }

  // Start the person's own tunnel if this process or the saved config says so,
  // behind the exposure guard — unless a saved DorkOS remote access choice
  // outranks the saved flag (DOR-1738, DOR-2086: the boot rule in `remote-boot.ts`).
  await autostartOwnTunnel({
    env,
    stored: configManager.get('tunnel'),
    fallbackPort: getLocalCockpitPort(),
    apiPort: PORT,
    plan: currentRemoteBootPlan(env),
    canExpose,
    tunnel: tunnelManager,
  });

  // Tunnel status changes go out on GET /api/events, refused to agents as
  // GET /api/tunnel/status refuses them (DOR-3650).
  tunnelManager.on('status_change', (status) => {
    eventFanOut.broadcast('tunnel_status', status, frontDoorReadAudience);
  });

  // Dispatch retained document work only after every runtime and capability is ready.
  docDeliveryRunner.start();

  if (isReplayIsolated()) return;

  // The background marketplace update check (DOR-3069, DOR-3829): only where
  // DorkOS's own update check runs, and never while the person turned it off.
  refs.marketplaceUpdateNotices = startUpdateNotices(refs.marketplaceMcpDeps);

  // Cloud link (accounts-and-auth P2): if this instance is device-linked to a
  // DorkOS account, heartbeat now and every 15 minutes. Non-blocking and
  // best-effort — independent of local login (config.auth.enabled). A 401 marks
  // the instance unlinked and clears the local token (never retry-loops).
  getCloudLinkManager()
    .initOnStartup()
    .catch((err) => {
      logger.warn('[CloudLink] Startup heartbeat failed', logError(err));
    });

  // DorkOS credits (ADR 261001-000811): keep a live inference token while this
  // computer is linked, minted now and again before each one expires, so a
  // restart never quietly drops a session set to credits. The credits folder
  // exists from boot so a credits session's transcript is always listed. A new
  // link (and only a new link) fills the gaps: a runtime with no sign-in at all
  // defaults to credits, and the person is told. A link to a different DorkOS
  // account starts the choices over; a relink to the same one keeps them. An
  // unlink revokes the held token and stops every credits session's process.
  ensureCreditsClaudeRoot();
  startCreditsLifecycle();
  getCloudLinkManager().setOnUnlink(async () => {
    // First, while the link still stands: managed remote access withdraws
    // locally at once and sends its Cloud calls under the old key (DOR-2086).
    void managedRemoteCoordinator.withdrawOnUnlink();
    await revokeHeldCreditsToken();
    await refs.claudeRuntime?.stopCreditsSessions();
    stopCodexCreditsTurns();
    refs.doeRuntime?.stopCreditsTurns();
    refs.creditsRelay?.abortAll();
    await openCodeServerManager.recycleIfOnCredits();
  });
  // OpenCode's credits are a mode of its one sidecar: a change of its Runs on
  // choice recycles a sidecar left on the other side at once.
  configManager.onChange((change) => {
    if (!change.paths.some((path) => path === 'cloud' || path.startsWith('cloud.credits'))) return;
    void openCodeServerManager.syncToChoice().catch((err) => {
      logger.warn('[OpenCode] could not follow the Runs on choice', logError(err));
    });
  });
  getCloudLinkManager().setOnNewLink(async () => {
    // A new link's token belongs to the account just linked.
    await openCodeServerManager.recycleIfOnCredits();
    const switched = await fillCreditsGapsOnNewLink(await readCloudAccountKey());
    if (switched.length > 0) {
      logger.info('[Cloud] New link: these runtimes now run on DorkOS credits by default', {
        runtimes: switched,
      });
    }
  });
}
