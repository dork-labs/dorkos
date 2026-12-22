/**
 * The `workspace_snapshot` usage event (DOR-5072): once a UTC day, how this
 * install is set up, as coarse buckets.
 *
 * The install funnel ({@link ./install-funnel}) owns the once-a-day check and
 * the "already sent today" record; this module only turns raw counts and a few
 * settings into the event's properties. Every count leaves as a bucket
 * (`bucketCount`), never as itself. The usage reporter adds
 * `$process_person_profile: false`, or for a linked install a `$set` copy of
 * these same values, when it sends.
 *
 * @module services/telemetry/reporters/workspace-snapshot
 */
import type { UserConfig } from '@dorkos/shared/config-schema';
import { bucketCount, type WorkspaceSnapshot } from '@dorkos/shared/telemetry-snapshot';

import { configuredRuntimes } from './configured-runtimes.js';

/** The raw counts and facts a snapshot is built from, read live from each service. */
export interface WorkspaceCounts {
  /** Agents, the system agent left out. */
  agents: number;
  /** Agents registered in the last 7 days, the system agent left out. */
  agentsCreated7d: number;
  /** Rooms that are channels. */
  rooms: number;
  /** Rooms that are direct messages. */
  directChats: number;
  /** Distinct people (never agents) who belong to any room. */
  roomPeople: number;
  /** Telegram and Slack chat connections. */
  chatConnections: number;
  /** Connected apps, the test provider left out. */
  connectedApps: number;
  /** Schedules that would run: on, active and not declined. */
  schedules: number;
  /** Agents with a heartbeat scheduled. */
  beatsOn: number;
  /** Agents whose work queue is on. */
  workQueues: number;
  /** Mini apps a person or agent added (not the ones DorkOS ships). */
  miniApps: number;
  /** Marketplace installations, for all agents and in each agent's own folder. */
  packages: number;
  /** Workspaces. */
  workspaces: number;
  /** Whether this computer is linked to a DorkOS account. */
  cloudLinked: boolean;
  /** Whether a tunnel (own or managed) is running. */
  tunnelRunning: boolean;
  /** Whether any browser is subscribed to push notifications. */
  pushOn: boolean;
}

/**
 * Read the counts now. Resolves `null` while a source is not ready yet (early
 * in boot), so the snapshot waits for a later check instead of sending zeros.
 */
export type ReadWorkspaceCounts = () => Promise<WorkspaceCounts | null>;

/** The settings a snapshot reads beside the counts. */
type SnapshotSettings = Pick<UserConfig, 'runtimes' | 'onboarding'> & {
  /** Whether DorkOS's engine counts as on, by local state only. */
  doeOn: boolean;
};

/**
 * The snapshot's properties: every count bucketed, the runtimes that are on
 * ({@link configuredRuntimes}, the rule `app_started` and the install group
 * share), and the default autonomy preset.
 *
 * @param counts - Raw counts from {@link ReadWorkspaceCounts}.
 * @param settings - The `runtimes` and `onboarding` settings, and `doeOn`, read now.
 */
export function buildWorkspaceSnapshot(
  counts: WorkspaceCounts,
  settings: SnapshotSettings
): WorkspaceSnapshot {
  const { runtimes, onboarding, doeOn } = settings;
  return {
    agents: bucketCount(counts.agents),
    agentsCreated7d: bucketCount(counts.agentsCreated7d),
    rooms: bucketCount(counts.rooms),
    directChats: bucketCount(counts.directChats),
    roomPeople: bucketCount(counts.roomPeople),
    chatConnections: bucketCount(counts.chatConnections),
    connectedApps: bucketCount(counts.connectedApps),
    schedules: bucketCount(counts.schedules),
    beatsOn: bucketCount(counts.beatsOn),
    workQueues: bucketCount(counts.workQueues),
    miniApps: bucketCount(counts.miniApps),
    packages: bucketCount(counts.packages),
    workspaces: bucketCount(counts.workspaces),
    runtimesConfigured: configuredRuntimes(runtimes, doeOn),
    cloudLinked: counts.cloudLinked,
    tunnelRunning: counts.tunnelRunning,
    pushOn: counts.pushOn,
    onboardingFinished: onboarding.completedAt != null,
    // No answer of its own means the shipped default, Full autonomy.
    autonomyPreset: runtimes.defaultTrustStop ?? 'autonomy',
  };
}
