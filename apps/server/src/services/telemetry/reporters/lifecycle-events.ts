/**
 * The lifecycle and onboarding events the install funnel sends (DOR-5002):
 *
 * - `app_updated` and `server_restarted`, once per start, from the funnel
 *   record (`./funnel-state`): the last version that started with sharing on,
 *   and how that run ended.
 * - `onboarding_step_completed` and `onboarding_completed`, from the settings
 *   the first-run flow writes: the client saves each step into
 *   `onboarding.completedSteps` and the finish into `onboarding.completedAt`,
 *   and the first-run route saves the Welcome pick into `firstRunPath`. Read
 *   from the settings change, so each is sent once, where it really lands.
 *
 * Every property is an enum or a plain `x.y.z` version.
 *
 * @module services/telemetry/reporters/lifecycle-events
 */
import type { UserConfig } from '@dorkos/shared/config-schema';
import {
  TELEMETRY_ONBOARDING_STEPS,
  TELEMETRY_SEMVER_PATTERN,
  type TELEMETRY_INSTALL_CHANNELS,
} from '@dorkos/shared/telemetry-product-events';

import { readFunnelState, updateFunnelState } from './funnel-state.js';
import { reportUsageEvent } from './usage-reporter.js';

/** How DorkOS was installed, as `app_updated` names it. */
export type InstallChannel = (typeof TELEMETRY_INSTALL_CHANNELS)[number];

/**
 * Map an install kind (`lib/distribution`) to the channel `app_updated` names.
 *
 * @param kind - The distribution kind.
 */
export function installChannelOf(kind: string): InstallChannel {
  if (kind === 'desktop-mac' || kind === 'desktop-windows') return 'desktop';
  if (kind === 'npm' || kind === 'homebrew' || kind === 'docker') return kind;
  return 'other';
}

/** What {@link reportStartLifecycle} reads. */
export interface StartLifecycleOptions {
  /** The funnel record's path. */
  statePath: string;
  /** The version starting now. */
  version: string;
  /** How DorkOS was installed. */
  channel: InstallChannel;
}

/**
 * At a start with sharing on: report `server_restarted` when the last run was
 * a requested restart or ended without shutting down, and `app_updated` when
 * the version moved. Then record this version and mark the run `running`.
 * A first start records only. A version that is not plain `x.y.z` (a dev
 * build) is never sent.
 *
 * @param options - The record, the version and the install channel.
 */
export function reportStartLifecycle(options: StartLifecycleOptions): void {
  const before = readFunnelState(options.statePath);
  if (before?.run === 'running' || before?.run === 'restarting') {
    reportUsageEvent({
      event: 'server_restarted',
      properties: { reason: before.run === 'running' ? 'unclean' : 'requested' },
    });
  }
  const from = before?.lastVersion;
  const to = options.version;
  if (
    from &&
    from !== to &&
    TELEMETRY_SEMVER_PATTERN.test(from) &&
    TELEMETRY_SEMVER_PATTERN.test(to)
  ) {
    reportUsageEvent({ event: 'app_updated', properties: { from, to, channel: options.channel } });
  }
  updateFunnelState(options.statePath, () => ({ lastVersion: to, run: 'running' }));
}

/** The onboarding fields the step events are read from. */
type OnboardingFacts = Pick<
  UserConfig['onboarding'],
  'completedSteps' | 'completedAt' | 'firstRunPath'
>;

/** Whether a step is one the event may name. */
function isTelemetryStep(step: string): step is (typeof TELEMETRY_ONBOARDING_STEPS)[number] {
  return (TELEMETRY_ONBOARDING_STEPS as readonly string[]).includes(step);
}

/**
 * Report the onboarding events a settings change made true: each newly
 * completed step, the Welcome pick (`welcome`) the first time a path is
 * chosen, and `onboarding_completed` the moment the flow is finished.
 *
 * @param before - The onboarding settings before the change.
 * @param after - The onboarding settings after it.
 */
export function reportOnboardingChange(before: OnboardingFacts, after: OnboardingFacts): void {
  if (before.firstRunPath === null && after.firstRunPath !== null) {
    reportUsageEvent({ event: 'onboarding_step_completed', properties: { step: 'welcome' } });
  }
  const done = new Set<string>(before.completedSteps ?? []);
  for (const step of after.completedSteps ?? []) {
    if (done.has(step) || !isTelemetryStep(step)) continue;
    done.add(step);
    reportUsageEvent({ event: 'onboarding_step_completed', properties: { step } });
  }
  if (!before.completedAt && after.completedAt) {
    reportUsageEvent({ event: 'onboarding_completed', properties: {} });
  }
}
