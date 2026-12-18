/**
 * The PostHog `install` group for a computer linked to an account (DOR-5009).
 *
 * While linked, the usage reporter names this install as a group on every
 * event (`$groups: { install: <instanceId> }`), and now and then sends one
 * `$groupidentify` with the install's facts: enums and a plain version, never
 * a name, a path, a space id or an org id. That event goes when the computer
 * is first linked and whenever a fact changes, and never more than once a UTC
 * day. The funnel record (`./funnel-state`) remembers the day and the facts it
 * last sent. Unlinked, neither is sent. A new usage-data id (`lib/identity/telemetry-id`)
 * clears that memory, so the new group is identified fresh.
 *
 * @module services/telemetry/reporters/install-group
 */
import {
  GROUP_IDENTIFY_EVENT,
  INSTALL_GROUP_ARCH,
  INSTALL_GROUP_TYPE,
  installGroupSet,
  type InstallGroupSet,
} from '@dorkos/shared/telemetry-group-identify';
import { telemetryInstallOs } from '@dorkos/shared/telemetry-envelope';
import { TELEMETRY_SEMVER_PATTERN } from '@dorkos/shared/telemetry-product-events';

import type { InstallChannel } from './lifecycle-events.js';
import { readFunnelState, updateFunnelState } from './funnel-state.js';

/** What {@link installGroupFacts} reads. */
export interface InstallGroupInputs {
  /** `process.platform`. */
  platform: string;
  /** `process.arch`. */
  arch: string;
  /** The running DorkOS version; left out of the facts unless plain `x.y.z`. */
  version: string;
  /** How DorkOS was installed. */
  channel: InstallChannel;
  /** The runtimes settings: Claude Code is always on, the others when enabled. */
  runtimes: {
    codex: { enabled: boolean };
    opencode: { enabled: boolean };
    doe: { enabled: boolean };
  };
}

/** Narrow a raw value to one of a fixed list, or `other`. */
function oneOf<T extends string>(list: readonly T[], value: string, fallback: T): T {
  return (list as readonly string[]).includes(value) ? (value as T) : fallback;
}

/**
 * The install's group facts, each an enum or a plain version.
 *
 * @param inputs - The platform, version, channel and runtime settings.
 */
export function installGroupFacts(inputs: InstallGroupInputs): InstallGroupSet {
  return {
    os: telemetryInstallOs(inputs.platform),
    arch: oneOf(INSTALL_GROUP_ARCH, inputs.arch, 'other'),
    ...(TELEMETRY_SEMVER_PATTERN.test(inputs.version) && { appVersion: inputs.version }),
    channel: inputs.channel,
    runtimeKinds: [
      'claude-code',
      ...(inputs.runtimes.codex.enabled ? (['codex'] as const) : []),
      ...(inputs.runtimes.opencode.enabled ? (['opencode'] as const) : []),
      ...(inputs.runtimes.doe.enabled ? (['doe'] as const) : []),
    ],
  };
}

/** What {@link dueGroupIdentify} needs. */
export interface GroupIdentifyArgs {
  /** The funnel record's path. */
  statePath: string;
  /** This install's anonymous id: the event's `distinctId` and the group key. */
  instanceId: string;
  /** The install's facts now. */
  facts: InstallGroupSet;
  /** The DorkOS version, for the envelope. */
  dorkosVersion: string;
  /** Now. */
  now: Date;
}

/**
 * The `$groupidentify` candidate to send now, or `null` when it is not due:
 * the facts match what was last sent, or one already went today. The caller
 * runs it through the registry check before sending, and calls
 * {@link markGroupIdentified} once it is handed on.
 *
 * @param args - Record path, install id, facts, version and clock.
 */
export function dueGroupIdentify(args: GroupIdentifyArgs) {
  const state = readFunnelState(args.statePath);
  const today = args.now.toISOString().slice(0, 10);
  const facts = installGroupSet(args.facts);
  if (state?.groupIdentifyDay === today) return null;
  if (state?.groupIdentifyFacts === JSON.stringify(facts)) return null;
  return {
    event: GROUP_IDENTIFY_EVENT,
    properties: {
      $group_type: INSTALL_GROUP_TYPE,
      $group_key: args.instanceId,
      $group_set: facts,
    },
    distinctId: args.instanceId,
    timestamp: args.now.toISOString(),
    dorkosVersion: args.dorkosVersion,
  };
}

/**
 * Record that a `$groupidentify` with these facts went today.
 *
 * @param statePath - The funnel record's path.
 * @param facts - The facts it carried.
 * @param now - Now.
 */
export function markGroupIdentified(statePath: string, facts: InstallGroupSet, now: Date): void {
  updateFunnelState(statePath, () => ({
    groupIdentifyDay: now.toISOString().slice(0, 10),
    groupIdentifyFacts: JSON.stringify(installGroupSet(facts)),
  }));
}

/**
 * Forget the last `$groupidentify`, so the next linked flush identifies the
 * group under a new usage-data id (DOR-5010), never the old one.
 *
 * @param statePath - The funnel record's path.
 */
export function forgetGroupIdentified(statePath: string): void {
  updateFunnelState(statePath, () => ({ groupIdentifyDay: null, groupIdentifyFacts: null }));
}
