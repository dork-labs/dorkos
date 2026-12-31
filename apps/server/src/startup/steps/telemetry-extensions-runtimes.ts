/**
 * Marketplace install recovery, the directory boundary, every telemetry
 * channel, the extension system and the agent runtimes, in that order.
 *
 * Moved out of `index.ts` unchanged; it runs at the same point in `start()`.
 *
 * @module startup/steps/telemetry-extensions-runtimes
 */
import { currentRecordOwner } from '../../services/marketplace/lib/records/record-owner.js';
import {
  recoverInterruptedInstalls,
  globalSweepDirs,
} from '../../services/marketplace/recovery/backup-janitor.js';
import { logger, logError } from '../../lib/logger.js';
import { bootProgress } from '../boot-watch/boot-progress.js';
import { scanInstallationsAcrossScopes } from '../../services/marketplace/installed-scanner.js';
import { migrateSavedCopies } from '../../services/marketplace/lib/saved-copies/migrate-saved-copies.js';
import { withInstallTargetLock } from '../../services/marketplace/transaction.js';
import { globalApprovalCarryOver } from '../../services/marketplace/lib/saved-copies/saved-copies-consent.js';
import { env } from '../../env.js';
import { initBoundary } from '../../lib/boundary.js';
import {
  isTelemetryDebugEnabled,
  isTelemetryDisabledByEnv,
  resolveAccountLinkConsent,
  resolveChannelDefault,
  resolveTelemetryConsent,
  resolveTier1ChannelConsent,
} from '@dorkos/shared/telemetry-consent';
import { channelDefaultFacts } from '../../lib/distribution/channel-default.js';
import { configManager } from '../../services/core/config-manager.js';
import {
  decideTier1Boot,
  noticeReachesPerson,
  printTier1Notice,
  startedInAgentShell,
  telemetryAfterNotice,
} from '../../services/telemetry/reporters/telemetry-first-run.js';
import { SERVER_VERSION } from '../../lib/version.js';
import { registerDorkosCommunityTelemetry } from '../../services/marketplace/telemetry/telemetry-reporter.js';
import { logConfigWrite } from '../../services/core/operator/config-write.js';
import {
  registerUsageReporter,
  reportUsageEvent,
} from '../../services/telemetry/reporters/usage-reporter.js';
import { setProductEventSink } from '../../lib/telemetry-events/product-events.js';
import { getCloudLinkManager } from '../../services/core/auth/cloud-link.js';
import { isAnalyticsLinkedToAccount } from '../../services/core/auth/link-telemetry.js';
import { startInstallFunnel } from '../../services/telemetry/reporters/install-funnel.js';
import { installChannelOf } from '../../services/telemetry/reporters/lifecycle-events.js';
import { doeOnNow, liveInstallGroupFacts } from './capability-wiring/usage-install-facts.js';
import { choiceWasRegionGated } from '../../services/telemetry/reporters/telemetry-choice.js';
import { currentDistribution } from '../../lib/distribution/index.js';
import { workspaceSnapshotSources } from './capability-wiring/workspace-snapshot-sources.js';
import { startUsageChannel } from '../../services/telemetry/reporters/usage-channel.js';
import { registerServerErrorReporting } from '../../services/telemetry/reporters/error-reporter.js';
import { registerAiMetadataReporter } from '../../services/telemetry/reporters/ai-metadata-reporter.js';
import {
  checkTelemetrySinkAtBoot,
  deliverTelemetry,
  setTelemetryConsentReader,
  setTelemetryDestinationSource,
  setTelemetryInstallFacts,
  telemetryConsentReader,
} from '../../services/telemetry/sink/telemetry-dispatch.js';
import { recordTelemetryDropsIn } from '../../services/telemetry/sink/drop-record.js';
import { telemetryInstallOs } from '@dorkos/shared/telemetry-envelope';
import { isHub } from './capability-wiring/telemetry-destination-deps.js';
import { TelemetryDestinationStore } from '../../services/telemetry/sink/destination-store.js';
import { credentialStore } from '../../services/core/credential-provider.js';
import type { CoreExtensionInfo } from '../../services/extensions/extension-enable-resolution.js';
import { ensureCoreExtensions } from '../../services/core-extensions/ensure-core-extensions.js';
import { warnRedundantEnabledEntries } from '../../services/core-extensions/warn-redundant-enabled.js';
import { startExtensions } from '../extensions.js';
import { pendingFirstStart } from '../../services/extensions/boot/extension-readiness.js';
import { setTurnToolsWait } from '../../services/core/runtime-seam/wait-for-turn-tools.js';
import { onPermissionsChanged } from '../../services/core/permissions/permission-history.js';
import { registerRuntimes, type RuntimeStartupDeps } from '../runtimes.js';
import { computerReader, wireRuntimeSettingsDoors } from '../../routes/runtime-settings-reader.js';
import { setComputerReader } from '../../services/core/runtime-doors/computer-read-capabilities.js';
import { setRuntimeMenuReader } from '../../services/core/runtime-doors/runtime-menu-capabilities.js';
import { runtimeMenuReader } from './capability-wiring/runtime-menu-reader.js';
import { sessionLocationStore } from '../../services/core/runtime-seam/session-location-store.js';
import { setFileLister } from '../../services/core/directory/file-list-capabilities.js';
import { fileLister } from '../../services/core/file-lister.js';
import { getAgentSendService } from '../../services/extensions/agent-send/agent-send.js';
import type { ClaimDataDirectoryResult } from './data-directory.js';
import type { OpenConfigAndDatabaseResult } from './config-and-database.js';
import { dataUpdateSteps } from '../boot-watch/migration-phase.js';
import type { ServerRefs } from '../server-refs.js';
import type { installSweepLogger } from '../../services/marketplace/recovery/install-sweep-log.js';

/** What {@link startTelemetryExtensionsAndRuntimes} reads from the startup steps before it. */
export interface StartTelemetryExtensionsAndRuntimesInput {
  logInstallSweep: ReturnType<typeof installSweepLogger>;
  dorkHome: ClaimDataDirectoryResult['dorkHome'];
  db: OpenConfigAndDatabaseResult['db'];
  /** The full server's own runtimes, registered inside the runtimes step (see {@link RuntimeStartupDeps}). */
  registerHostRuntimes?: RuntimeStartupDeps['registerHostRuntimes'];
}

/**
 * Recover installs, set the boundary, register telemetry, then start extensions and runtimes.
 *
 * @param refs - The server's live references, which shutdown reads.
 * @param built - What the steps before this one built.
 */
export async function startTelemetryExtensionsAndRuntimes(
  refs: ServerRefs,
  built: StartTelemetryExtensionsAndRuntimesInput
) {
  const { logInstallSweep, dorkHome, db } = built;
  // A data update's step 3, the open chats (the session stores and services before
  // this), is over; step 4, starting DorkOS, runs from here until the server listens.
  dataUpdateSteps.starting();
  // Settle marketplace installs a crash interrupted (DOR-2273): restore the
  // previous version of a package whose reinstall never finished, remove a
  // half-written fresh install, and delete leftovers of finished ones. Runs
  // before the app serves anything, so nothing lists a half-written package.
  // Project installs are swept once Mesh knows the projects (below); see
  // services/marketplace/recovery/install-recovery.ts for the rules.
  try {
    // Read this process's own start time now, as close to its real start as
    // possible: records it writes carry it, and a wall-clock step between
    // start and a late first read would misstate it (record-owner.ts).
    currentRecordOwner();
    logInstallSweep(
      'global installs',
      await recoverInterruptedInstalls(globalSweepDirs(dorkHome), logger)
    );
  } catch (err) {
    logger.warn('[Marketplace] Startup install recovery failed', logError(err));
  }
  // Copies an earlier version saved aside in a global install stop running
  // and loading (DOR-2340), before anything loads the global packages. Once
  // per install (a marker), and an approved package stays approved.
  try {
    const globalInstalls = await scanInstallationsAcrossScopes(dorkHome, []);
    await migrateSavedCopies(
      globalInstalls.map((i) => i.installPath),
      withInstallTargetLock,
      logger,
      globalApprovalCarryOver(dorkHome)
    );
  } catch (err) {
    logger.warn('[Marketplace] Could not check saved copies in global installs', logError(err));
  }

  // Initialize directory boundary (must happen before app creation)
  const boundaryConfig = env.DORKOS_BOUNDARY;
  const resolvedBoundary = await initBoundary(boundaryConfig, (checkout) =>
    refs.managedWorkspaces?.isReadyCheckout(checkout)
  );
  logger.info(`[Boundary] Directory boundary: ${resolvedBoundary}`);

  // Env kill switches (DOR-312) fold into every channel's consent: DO_NOT_TRACK
  // or DORKOS_TELEMETRY_DISABLED force all outbound telemetry off regardless of
  // config (precedence: env > config). `DORKOS_TELEMETRY_DEBUG` makes the
  // telemetry dispatcher print to stderr instead of sending. Parsing lives in the
  // shared helper so the CLI and server agree. Read from the parsed `env` (the
  // sole place process.env is touched on the server).
  const telemetryEnv = {
    DO_NOT_TRACK: env.DO_NOT_TRACK,
    DORKOS_TELEMETRY_DISABLED: env.DORKOS_TELEMETRY_DISABLED,
    DORKOS_TELEMETRY_DEBUG: env.DORKOS_TELEMETRY_DEBUG,
  };
  const telemetryDebug = isTelemetryDebugEnabled(telemetryEnv);

  // Anonymous telemetry (ADR 260713-143958, posture revised by 260727-182651).
  // The heartbeat, install, and feature-usage channels default OFF; on top of
  // that the Homebrew ordering rule requires a first-run notice before anything
  // sends, so the gate below is a second lock, not the only one.
  // `decideTier1Boot` reads the consent snapshot ONCE, here, and captures the
  // send gate BEFORE the notice writes `lastPromptedVersion` — so nothing sends
  // on the boot that first shows the notice, and the install reporter (below),
  // the usage reporter (below), and the heartbeat (registered later, in the
  // `server.listen` callback) all share this one captured `tier1SendGate`.
  // Sends begin on the next boot at the earliest.
  //
  // The per-build default (ADR 261122-133041, behind
  // `CHANNEL_DEFAULTS_ACTIVE`) reads this same pre-notice snapshot: a notice
  // or card recorded on THIS boot stands in for an answer from the next boot.
  const telemetryConfig = configManager.get('telemetry');
  const channelFacts = channelDefaultFacts();
  const channelDefault = resolveChannelDefault(channelFacts);
  const tier1Boot = decideTier1Boot(telemetryConfig, SERVER_VERSION, {
    channelDefault,
    noticeReachesPerson: noticeReachesPerson(
      channelFacts.installKind,
      process.stdout.isTTY === true,
      // eslint-disable-next-line no-restricted-syntax -- DORKOS_SESSION_ID and DORKOS_AGENT_TOKEN mark an agent's shell; they are not server config
      startedInAgentShell(process.env)
    ),
    docker: channelFacts.installKind === 'docker',
    killSwitch: isTelemetryDisabledByEnv(telemetryEnv),
  });
  const tier1SendGate = tier1Boot.sendGate;

  // Register the marketplace install reporter. No-op unless
  // `config.telemetry.install` is on (default false), no env kill switch is set,
  // AND the Tier 1 notice gate is open. The reporter hands `InstallEvent`s
  // emitted by the marketplace install pipeline, with a stable per-machine
  // install ID stored in dorkHome, to the telemetry dispatcher, which sends them
  // where DORKOS_TELEMETRY_SINK says (dorkos.ai by default; DOR-5000).
  // Privacy contract: https://dorkos.ai/marketplace/privacy
  // `installOn` re-reads the setting before each send, so turning install
  // telemetry off mid-run stops it at once (DOR-4406). It reads the per-build
  // default too; read here, before the notice below records anything, it is
  // the pre-notice snapshot, so a notice shown this boot sends nothing.
  const installOn = () =>
    resolveTier1ChannelConsent(
      configManager.get('telemetry'),
      'install',
      telemetryEnv,
      channelDefault
    );
  const installConsent = installOn() && tier1SendGate;
  registerDorkosCommunityTelemetry({
    consent: installConsent,
    isConsentLive: installOn,
    dorkHome,
    dorkosVersion: SERVER_VERSION,
    debug: telemetryDebug,
    deliver: deliverTelemetry,
  });
  if (installConsent) {
    logger.info('[Telemetry] Marketplace install reporter registered (Tier 1, anonymous)');
  }

  // The heartbeat registers later, in `server.listen`. Its boot consent is read
  // here, from the same pre-notice snapshot and gate as install and usage, so a
  // notice recorded below never sends on this boot. `heartbeatOn` is the live
  // reader the reporter re-checks before each send (DOR-4406).
  const heartbeatOn = () =>
    resolveTier1ChannelConsent(
      configManager.get('telemetry'),
      'heartbeat',
      telemetryEnv,
      channelDefault
    );
  const heartbeatConsent =
    resolveTier1ChannelConsent(telemetryConfig, 'heartbeat', telemetryEnv, channelDefault) &&
    tier1SendGate;

  // First-run notice: print the plain-language disclosure and record
  // `lastPromptedVersion` so the next boot's gate opens. The gate above was
  // snapshotted BEFORE this write, guaranteeing this boot sends nothing.
  // The `channelNotice` record is written here and nowhere a config door
  // reaches (ADR 261122-133041), and only when the notice reached a person.
  if (tier1Boot.showNotice) {
    printTier1Notice(tier1Boot);
    const current = configManager.get('telemetry');
    configManager.set('telemetry', telemetryAfterNotice(current, tier1Boot));
    logConfigWrite(
      'the first-run telemetry notice',
      'telemetry',
      current,
      configManager.get('telemetry')
    );
  }

  // Register the anonymous feature-usage reporter (DOR-315, ADR 260713-143958
  // Phase 3). `telemetry.usage` defaults OFF, and sends only when no env
  // kill switch is set (`resolveTelemetryConsent`) AND the CAPTURED pre-notice
  // `tier1SendGate` above is open — the same snapshotted gate the install and
  // heartbeat senders use, never re-read after the notice writes
  // `lastPromptedVersion`, so a never-prompted install sends nothing this boot.
  // No-op (no timer, no network) unless all three hold, until the person's own
  // answer turns usage on (see `startUsageChannel` below). Curated events go
  // through the telemetry dispatcher (dorkos.ai by default; DOR-5000).
  // `?? false`, matching the install and heartbeat gates above and below. A
  // config block that is present but missing this key is not a person saying
  // yes to it, and absence is never read as consent.
  // `isConsentLive` re-reads the setting on every send, so turning usage off
  // mid-run stops the reporter at once (DOR-2862).
  // Consent is read from the person's answer, never from a migration (DOR-4400).
  // `usageOn` starts the channel mid-run, so it reads the person's answer
  // alone: a per-build default recorded this boot starts sending next boot.
  // `usageLive` keeps a running reporter going, and reads the default too.
  const usageOn = () =>
    resolveTier1ChannelConsent(configManager.get('telemetry'), 'usage', telemetryEnv);
  const usageLive = () =>
    resolveTier1ChannelConsent(
      configManager.get('telemetry'),
      'usage',
      telemetryEnv,
      channelDefault
    );
  const usageConsent =
    resolveTier1ChannelConsent(telemetryConfig, 'usage', telemetryEnv, channelDefault) &&
    tier1SendGate;
  // Usage events stay anonymous in PostHog (`$process_person_profile: false`)
  // unless this computer is linked to an account AND the person opted into
  // linking analytics to it (DOR-4989). Read on every flush, from live config.
  // The per-build default's account-link rule lives in `resolveAccountLinkConsent`.
  const analyticsLinkedToAccount = () =>
    isAnalyticsLinkedToAccount({
      linkAnalyticsToAccount: resolveAccountLinkConsent(
        configManager.get('telemetry'),
        telemetryEnv,
        channelDefault
      ),
      env: telemetryEnv,
      getLinkManager: getCloudLinkManager,
    });
  // Starts now when consent held at boot, or the moment the person's own answer
  // turns usage on mid-run (DOR-5018): a fresh install's first run happens on
  // its first boot, so a boot-only start never sent `first_run_completed`.
  // Product events from every service reach the reporter through this one
  // sink; the reporter's own consent check decides whether any leaves.
  setProductEventSink(reportUsageEvent);
  startUsageChannel({
    consentedAtBoot: usageConsent,
    usageOn,
    onChange: (listener) => configManager.onChange(listener),
    start: () => {
      registerUsageReporter({
        enabled: true,
        isConsentLive: usageLive,
        isAnalyticsLinkedToAccount: analyticsLinkedToAccount,
        // A linked install's group facts, for `$groupidentify` (DOR-5009).
        installGroupFacts: liveInstallGroupFacts,
        dorkHome,
        dorkosVersion: SERVER_VERSION,
      });
      // `app_started` now, `first_run_completed` once per install (with the
      // dorkos.ai install ref, if any) and `instance_active` once a day (DOR-2862),
      // and `workspace_snapshot` once a day, read from `refs` when it runs (DOR-5072).
      startInstallFunnel({
        dorkHome,
        config: configManager,
        readWorkspaceCounts: workspaceSnapshotSources({ refs, db, dorkHome }),
        dorkosVersion: SERVER_VERSION,
        installChannel: installChannelOf(currentDistribution().kind),
        regionGated: () => choiceWasRegionGated(channelDefault, configManager.get('telemetry')),
        doeOn: doeOnNow,
      });
      logger.info('[Telemetry] Usage reporter active (consent: opt-in, notice-gated)');
    },
  });

  // Opt-in error reporting (DOR-293, consolidated in DOR-318). A SEPARATE
  // explicit opt-in (Tier 2) from the anonymous-data channels: fires only when
  // `telemetry.errorReporting` is true AND no kill switch is set. Crash reports
  // map to a PostHog `$exception` event and go through the telemetry dispatcher
  // (dorkos.ai by default) — no `SENTRY_DSN`. Off → the process handlers below
  // (and `POST /api/errors`) send nothing. Scrubbing + message omission live in
  // the shared error-report core.
  // Re-read before each report, so turning it off mid-run stops it at once (DOR-4406).
  const errorReportingOn = () =>
    resolveTelemetryConsent(configManager.get('telemetry')?.errorReporting ?? false, telemetryEnv);
  registerServerErrorReporting({
    consent: errorReportingOn(),
    isConsentLive: errorReportingOn,
    version: SERVER_VERSION,
    environment: env.NODE_ENV,
    cwd: process.cwd(),
    dorkHome,
  });

  // Opt-in AI-run metadata bridge (DOR-319, ADR 260713-143958 Phase 7). A
  // SEPARATE Tier 2 opt-in from every other channel: fires only when
  // `telemetry.aiMetadata` is true (default FALSE) AND no kill switch is set. The
  // notice gate does NOT apply — turning it on IS the explicit consent. When on,
  // this installs the observability bridge so the runtime-wrap seam (registered
  // BELOW — hence this must run first) emits one `$ai_generation` metadata event
  // per completed turn to the telemetry dispatcher. Off → the bridge stays uninstalled
  // and no turn is ever harvested for it. Metadata only: model, tokens, timing,
  // cost — never prompts, code, paths, or content.
  // Re-read on every report and flush, so turning it off mid-run stops it at once (DOR-4406).
  const aiMetadataOn = () =>
    resolveTelemetryConsent(configManager.get('telemetry')?.aiMetadata ?? false, telemetryEnv);
  registerAiMetadataReporter({
    enabled: aiMetadataOn(),
    isConsentLive: aiMetadataOn,
    dorkHome,
    dorkosVersion: SERVER_VERSION,
  });

  // The telemetry dispatcher asks each payload's own channel, live, right before
  // anything leaves (DOR-5000): a second lock behind each sender's own check.
  // Until this runs, the dispatcher sends nothing.
  setTelemetryConsentReader(
    telemetryConsentReader({ heartbeatOn, installOn, usageLive, errorReportingOn, aiMetadataOn })
  );
  // Every enveloped event names the OS and install kind that sent it, from
  // these fixed facts only (DOR-5730).
  setTelemetryInstallFacts({
    installOs: telemetryInstallOs(process.platform),
    installChannel: installChannelOf(currentDistribution().kind),
  });
  // Say a sink setting that sends nowhere, or unencrypted, in the log now, not
  // only after the first consented event. Count dropped payloads for `status`.
  checkTelemetrySinkAtBoot();
  recordTelemetryDropsIn(dorkHome);
  // The owner's own destinations, and whether dorkos.ai stays one, read before
  // every send from here on (DOR-5000). The capability step serves its doors.
  // It writes `telemetry.destinations` alone, and only for the destination doors.
  const telemetryDestinations = new TelemetryDestinationStore({
    read: () => configManager.get('telemetry').destinations,
    write: (destinations) => {
      const before = configManager.get('telemetry');
      configManager.set('telemetry', { ...before, destinations });
      logConfigWrite('where usage data goes', 'telemetry', before, configManager.get('telemetry'));
    },
    secrets: credentialStore,
    hub: isHub,
    warn: (message) => logger.warn(`[Telemetry] ${message}`),
  });
  setTelemetryDestinationSource(() => telemetryDestinations.configured());

  // Stage the bundled core extensions on disk before the discovery pipeline
  // runs, and capture their tier metadata (default-on/off, disableability) to
  // hand to the ExtensionManager. Non-fatal: a missing or malformed bundle must
  // not block server boot — it just means that core extension is absent.
  let coreExtensions: CoreExtensionInfo[] = [];
  try {
    coreExtensions = await ensureCoreExtensions(dorkHome);
  } catch (err) {
    logger.warn('[CoreExtensions] Failed to stage core extensions', logError(err));
  }
  // Honest-by-design guardrail: warn if a hand-editor listed a default-on core
  // extension in `extensions.enabled` (a no-op — use `extensions.disabled`).
  warnRedundantEnabledEntries(coreExtensions, configManager.get('extensions').enabled);

  // Initialize Extension System. Its first scan runs behind the open port.
  refs.extensionManager = startExtensions(
    dorkHome,
    coreExtensions,
    env.DORKOS_DEFAULT_CWD ?? null,
    // Agents' own folders hold the mini apps they made (DOR-3068).
    () => refs.meshCore?.listWithPaths().map((agent) => agent.projectPath) ?? []
  );

  // A turn that starts while the first scan runs waits for it, briefly, so the
  // tool list its runtime builds at launch has the mini apps' tools.
  setTurnToolsWait(() => pendingFirstStart(refs.extensionManager));

  // The runtime setup doors and this computer's own reads, on the capability mount (DOR-4978).
  wireRuntimeSettingsDoors();
  setComputerReader(computerReader());
  // A person's own chat lists its installed package commands, read at call time (DOR-4440).
  const personChats = sessionLocationStore(db);
  setRuntimeMenuReader(
    runtimeMenuReader(() => ({
      personBirth: personChats,
      meshCore: refs.meshCore,
      roomSessionPlace: refs.roomSessionPlacePort,
    }))
  );
  setFileLister(fileLister);

  // --- Register runtime: TestModeRuntime in test mode, ClaudeCodeRuntime otherwise ---
  ({
    claudeRuntime: refs.claudeRuntime,
    doeRuntime: refs.doeRuntime,
    relayAgentRuntime: refs.relayAgentRuntime,
    creditsRelay: refs.creditsRelay,
  } = await registerRuntimes({
    db,
    dorkHome,
    currentCreditsRelay: () => refs.creditsRelay,
    registerHostRuntimes: built.registerHostRuntimes,
  }));

  // The first scan started before any runtime could say an agent's level, so it held every copy
  // that follows its agent (`path-trust-edits.ts`). Look again now; this waits behind it.
  refs.extensionManager?.requestRefresh();
  // Not awaited: it waits for every scan asked for so far, the first included.
  void refs.extensionManager
    ?.startFileWatcher()
    .catch((err: unknown) =>
      logger.warn('[Extensions] Could not follow the extensions’ source folders', logError(err))
    );
  // And whenever a person changes a level, so a lowered agent's next edit finds its copy held.
  onPermissionsChanged(() => refs.extensionManager?.requestRefresh());

  // Every runtime is registered, so the messages extensions sent before a
  // restart can be settled and re-armed, and held ones retried.
  await getAgentSendService()
    ?.start()
    .catch((err: unknown) =>
      logger.warn('[DorkOS] could not resume extension messages', { err: String(err) })
    );
  bootProgress.mark('extensions and runtimes started');
  return {
    resolvedBoundary,
    telemetryDebug,
    heartbeatConsent,
    heartbeatOn,
    telemetryDestinations,
  };
}

/**
 * Store the owner's account-link choice, `telemetry.linkAnalyticsToAccount` alone, for the
 * person-only, front-door `telemetry.set_account_link` door only (DOR-5723). It records the
 * choice; nothing is sent here.
 *
 * @param on - Whether the next account link also ties usage data.
 */
export function writeAccountLinkChoice(on: boolean): void {
  const before = configManager.get('telemetry');
  configManager.set('telemetry', { ...before, linkAnalyticsToAccount: on });
  logConfigWrite(
    'linking usage data to your account',
    'telemetry',
    before,
    configManager.get('telemetry')
  );
}

/** What {@link startTelemetryExtensionsAndRuntimes} hands the steps after it. */
export type StartTelemetryExtensionsAndRuntimesResult = Awaited<
  ReturnType<typeof startTelemetryExtensionsAndRuntimes>
>;
