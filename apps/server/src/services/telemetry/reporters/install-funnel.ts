/**
 * The app half of the install funnel (DOR-2862): site visit → install → first
 * run → active.
 *
 * Three feature-usage events, all through the usage reporter, so they ride its
 * consent exactly, including its live check: turning usage off mid-run stops
 * them at once, with no restart:
 *
 * - `app_started` — once per boot.
 * - `first_run_completed` — once per install, the first time the usage channel
 *   is on after the first run is over (finished or dismissed, the same rule as
 *   `firstRunClosed`). It carries the install ref the dorkos.ai install command
 *   left in the data directory, when there is one (`@dorkos/shared/install-ref`),
 *   as plain properties a query can join to the site's copy event. Nothing here
 *   aliases or merges PostHog persons.
 * - `instance_active` — at most once per UTC day while DorkOS runs.
 * - `workspace_snapshot` — at most once per UTC day, bucketed counts of how the
 *   install is set up (`./workspace-snapshot`, DOR-5072). It waits for a later
 *   check while the services it counts are still starting.
 * - `app_updated`, `server_restarted` and the onboarding events
 *   (`./lifecycle-events`), and a choice `dorkos telemetry enable` left behind
 *   (`./telemetry-choice`), DOR-5002.
 *
 * **Consent.** Everything here goes through the usage reporter, which is only
 * registered when the channel's final consent is true: `telemetry.usage` on, no
 * env kill switch, and the Tier 1 notice gate captured before this boot's
 * notice. {@link startInstallFunnel} does nothing at all unless that reporter is
 * active, so nothing is sent on the boot that shows the notice, and an
 * install that has not opted in sends, reads and writes nothing here. "Sent" below means
 * handed to the reporter; like every usage event it is best-effort.
 *
 * What has already been reported is kept in `<dorkHome>/telemetry-funnel.json`
 * (written atomically) so a restart never repeats `first_run_completed` or a
 * day's `instance_active`. An install that upgrades into this code with its
 * first run long over has no such file; {@link startInstallFunnel} records its
 * first run as already reported rather than sending a late, misleading one.
 *
 * @module services/telemetry/reporters/install-funnel
 */
import type { UserConfig } from '@dorkos/shared/config-schema';
import { readInstallRef } from '@dorkos/shared/install-ref';

import type { ConfigManager } from '../../core/config-manager.js';
import { firstRunClosed } from '../../core/onboarding/first-run.js';
import {
  emptyFunnelState,
  funnelStatePath,
  readFunnelState as readState,
  updateFunnelState,
} from './funnel-state.js';
import {
  reportOnboardingChange,
  reportStartLifecycle,
  type InstallChannel,
} from './lifecycle-events.js';
import { configuredRuntimes } from './configured-runtimes.js';
import { reportCliChoice, usageAnsweredOn } from './telemetry-choice.js';
import { isUsageReporterActive, reportUsageEvent } from './usage-reporter.js';
import { buildWorkspaceSnapshot, type ReadWorkspaceCounts } from './workspace-snapshot.js';

/** How often a long-running server checks whether a new UTC day has begun. */
export const INSTANCE_ACTIVE_CHECK_MS = 60 * 60 * 1000;

/** How long after start the first snapshot check waits, so the services it counts are up. */
const SNAPSHOT_FIRST_CHECK_MS = 2 * 60 * 1000;

/**
 * How long ago a first run can have ended and still be reported when no funnel
 * state exists yet. Older means an install that upgraded into this code (or
 * opted in long after setup): its first run is recorded, not sent. Matches the
 * default 14-day window a funnel query would use.
 */
export const FIRST_RUN_REPORT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

/** The two config reads and the change feed the funnel needs. */
export type FunnelConfig = Pick<ConfigManager, 'get' | 'onChange'>;

/** Options for {@link startInstallFunnel}. */
export interface InstallFunnelOptions {
  /** Resolved data directory (holds the install ref and the funnel state). */
  dorkHome: string;
  /** Settings: `runtimes` (for `app_started`), `onboarding`, and the change feed. */
  config: FunnelConfig;
  /** Clock override (tests). */
  now?: () => Date;
  /** Day-check interval override (tests). Defaults to {@link INSTANCE_ACTIVE_CHECK_MS}. */
  checkIntervalMs?: number;
  /** Reads the counts for `workspace_snapshot`. Without it, no snapshot is sent. */
  readWorkspaceCounts?: ReadWorkspaceCounts;
  /** First snapshot check delay override (tests). Defaults to {@link SNAPSHOT_FIRST_CHECK_MS}. */
  snapshotFirstCheckMs?: number;
  /** The version starting now, for `app_updated`. Without it, no lifecycle events. */
  dorkosVersion?: string;
  /** How DorkOS was installed, for `app_updated`. Defaults to `other`. */
  installChannel?: InstallChannel;
  /** Whether this build asked for an explicit sharing choice. Defaults to no. */
  regionGated?: () => boolean;
  /**
   * Whether DorkOS's engine counts as on, by local state only (`doeCountsAsOn`
   * in the runtime's folder). Read at each send. Defaults to no.
   */
  doeOn?: () => boolean;
}

/** When the first run ended (finished or dismissed), or `null` while it is still open. */
function firstRunEndedAt(onboarding: UserConfig['onboarding']): number | null {
  if (!firstRunClosed(onboarding)) return null;
  const times = [onboarding.completedAt, onboarding.dismissedAt]
    .map((t) => (t ? Date.parse(t) : NaN))
    .filter((t) => !Number.isNaN(t));
  // Closed with no readable time: treat it as long over.
  return times.length > 0 ? Math.min(...times) : 0;
}

/** A copy of the onboarding fields the step events compare, so a later change cannot alter it. */
function onboardingFacts(onboarding: UserConfig['onboarding']) {
  return {
    completedSteps: [...(onboarding.completedSteps ?? [])],
    completedAt: onboarding.completedAt ?? null,
    firstRunPath: onboarding.firstRunPath ?? null,
  };
}

/** Read a yes/no option; a reader that is missing or throws counts as no. */
function readFlag(read: (() => boolean) | undefined): boolean {
  try {
    return read?.() === true;
  } catch {
    return false;
  }
}

/**
 * Report `app_started`, then `first_run_completed` and `instance_active` when
 * they are due, and keep watching: a first run that ends reports straight away,
 * and a new UTC day reports `instance_active` again.
 *
 * A no-op, reading and writing nothing, while the usage reporter is not active
 * (registered with consent on, and consent still on now). Each send re-checks.
 *
 * @param options - Data directory, settings, and clock overrides.
 * @returns A function that stops watching.
 */
export function startInstallFunnel(options: InstallFunnelOptions): () => void {
  if (!isUsageReporterActive()) return () => {};
  const { config } = options;
  const now = options.now ?? (() => new Date());
  const statePath = funnelStatePath(options.dorkHome);

  // Read before anything below writes the record (the cap's count, the run).
  const hadState = readState(statePath) !== null;
  const runtimes = config.get('runtimes');
  reportUsageEvent({
    event: 'app_started',
    properties: {
      os: `${process.platform}-${process.arch}`,
      runtimesConfigured: configuredRuntimes(runtimes, readFlag(options.doeOn)).length,
    },
  });

  if (options.dorkosVersion) {
    reportStartLifecycle({
      statePath,
      version: options.dorkosVersion,
      channel: options.installChannel ?? 'other',
    });
  }
  reportCliChoice(
    options.dorkHome,
    usageAnsweredOn(config.get('telemetry')),
    readFlag(options.regionGated)
  );

  // Upgrade guard: no state yet, and the first run ended outside the window.
  const endedAtBoot = firstRunEndedAt(config.get('onboarding'));
  if (
    !hadState &&
    endedAtBoot !== null &&
    now().getTime() - endedAtBoot > FIRST_RUN_REPORT_WINDOW_MS
  ) {
    updateFunnelState(statePath, () => ({ firstRunReportedAt: now().toISOString() }));
  }

  const reportFirstRunIfDue = (): void => {
    // Re-checked on every call: consent withdrawn since boot must stop this
    // before anything is sent or marked sent.
    if (!isUsageReporterActive()) return;
    const state = readState(statePath) ?? emptyFunnelState();
    if (state.firstRunReportedAt || firstRunEndedAt(config.get('onboarding')) === null) return;
    const ref = readInstallRef(options.dorkHome);
    reportUsageEvent({
      event: 'first_run_completed',
      properties: ref
        ? {
            installRef: ref.token,
            ...(ref.utmSource ? { utmSource: ref.utmSource } : {}),
            ...(ref.utmCampaign ? { utmCampaign: ref.utmCampaign } : {}),
          }
        : {},
    });
    updateFunnelState(statePath, () => ({ firstRunReportedAt: now().toISOString() }));
  };

  const reportActiveIfDue = (): void => {
    if (!isUsageReporterActive()) return;
    const state = readState(statePath) ?? emptyFunnelState();
    const today = now().toISOString().slice(0, 10);
    if (state.lastActiveDay === today) return;
    reportUsageEvent({ event: 'instance_active', properties: {} });
    updateFunnelState(statePath, () => ({ lastActiveDay: today }));
  };

  const readCounts = options.readWorkspaceCounts;
  let snapshotRunning = false;
  const reportSnapshotIfDue = async (): Promise<void> => {
    if (!readCounts || snapshotRunning || !isUsageReporterActive()) return;
    const today = now().toISOString().slice(0, 10);
    if ((readState(statePath) ?? emptyFunnelState()).lastSnapshotDay === today) return;
    snapshotRunning = true;
    try {
      const counts = await readCounts();
      // Not ready yet, or consent withdrawn while counting: try again later.
      if (!counts || !isUsageReporterActive()) return;
      const properties = buildWorkspaceSnapshot(counts, {
        runtimes: config.get('runtimes'),
        onboarding: config.get('onboarding'),
        doeOn: readFlag(options.doeOn),
      });
      // A dropped snapshot (refused by the registry, or usage turned off just
      // now) is tried again at the next check, so only a queued one marks the day.
      if (reportUsageEvent({ event: 'workspace_snapshot', properties })) {
        updateFunnelState(statePath, () => ({ lastSnapshotDay: today }));
      }
    } catch {
      // Telemetry must never surface to the user; the next check tries again.
    } finally {
      snapshotRunning = false;
    }
  };

  reportFirstRunIfDue();
  reportActiveIfDue();

  let onboarding = onboardingFacts(config.get('onboarding'));
  const unsubscribe = config.onChange((change) => {
    if (!change.sections.includes('onboarding')) return;
    const next = onboardingFacts(config.get('onboarding'));
    try {
      if (isUsageReporterActive()) reportOnboardingChange(onboarding, next);
    } catch {
      // Telemetry must never surface to the user.
    }
    onboarding = next;
    reportFirstRunIfDue();
  });
  const timer = setInterval(() => {
    reportActiveIfDue();
    void reportSnapshotIfDue();
  }, options.checkIntervalMs ?? INSTANCE_ACTIVE_CHECK_MS);
  timer.unref();
  const firstSnapshot = setTimeout(
    () => void reportSnapshotIfDue(),
    options.snapshotFirstCheckMs ?? SNAPSHOT_FIRST_CHECK_MS
  );
  firstSnapshot.unref();

  return () => {
    unsubscribe();
    clearInterval(timer);
    clearTimeout(firstSnapshot);
  };
}
