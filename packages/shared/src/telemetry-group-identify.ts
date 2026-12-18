/**
 * `$groupidentify` for the `install` group (DOR-5009): the few facts about one
 * install that analytics shows beside it. Sent only for a computer linked to an
 * account, when it is first linked and when a fact changes, at most once a day.
 *
 * Every fact is an enum or a plain `x.y.z` version: the operating system, the
 * processor kind, the app version, how DorkOS was installed and which agent
 * runtimes are on. The group key is the event's own anonymous `distinctId`.
 * Never a space id, an org id, a name or free text, and never a `$set` on a
 * person. The ingest forwards a `$group_set` it rebuilt with
 * {@link installGroupSet}, never the one it received.
 *
 * Pure Zod, so it runs in the browser, on the server and on the Edge.
 *
 * @module telemetry-group-identify
 */

import { z } from 'zod';

import { TELEMETRY_ENVELOPE_FIELDS } from './telemetry-events.js';
import { INSTALL_GROUP_TYPE } from './telemetry-install-group.js';
import {
  TELEMETRY_INSTALL_CHANNELS,
  TELEMETRY_RUNTIMES,
  TELEMETRY_SEMVER_PATTERN,
} from './telemetry-product-events.js';
import type { TelemetryFieldExemption, TelemetryRegistryEntry } from './telemetry-registry.js';

/** Re-exported so a sender names the group type from the same place it builds the event. */
export { INSTALL_GROUP_TYPE } from './telemetry-install-group.js';

/** The event's name, as PostHog spells it. */
export const GROUP_IDENTIFY_EVENT = '$groupidentify';

/** The operating systems a group may name; anything else is `other`. */
export const INSTALL_GROUP_OS = ['darwin', 'linux', 'win32', 'other'] as const;

/** The processor kinds a group may name; anything else is `other`. */
export const INSTALL_GROUP_ARCH = ['arm64', 'x64', 'other'] as const;

/** The group's facts: enums and a plain version, strict. */
export const InstallGroupSetSchema = z.strictObject({
  os: z.enum(INSTALL_GROUP_OS),
  arch: z.enum(INSTALL_GROUP_ARCH),
  /** Left out for a build whose version is not plain `x.y.z` (a dev build). */
  appVersion: z.string().max(32).regex(TELEMETRY_SEMVER_PATTERN).optional(),
  channel: z.enum(TELEMETRY_INSTALL_CHANNELS),
  runtimeKinds: z
    .array(z.enum(TELEMETRY_RUNTIMES))
    .max(TELEMETRY_RUNTIMES.length)
    .refine((kinds) => new Set(kinds).size === kinds.length, 'each runtime once'),
});

/** The group's facts. */
export type InstallGroupSet = z.infer<typeof InstallGroupSetSchema>;

/**
 * The whole `$groupidentify` event: the `install` group type, the event's own
 * `distinctId` as the group key, and the facts. Strict at every level.
 */
export const InstallGroupIdentifyEventSchema = z
  .strictObject({
    event: z.literal(GROUP_IDENTIFY_EVENT),
    properties: z.strictObject({
      $group_type: z.literal(INSTALL_GROUP_TYPE),
      $group_key: z.string().uuid().max(64),
      $group_set: InstallGroupSetSchema,
    }),
    ...TELEMETRY_ENVELOPE_FIELDS,
  })
  .superRefine((event, ctx) => {
    if (event.properties.$group_key !== event.distinctId) {
      ctx.addIssue({
        code: 'custom',
        path: ['properties', '$group_key'],
        message: 'must equal distinctId',
      });
    }
  });

/** A checked `$groupidentify` event. */
export type InstallGroupIdentifyEvent = z.infer<typeof InstallGroupIdentifyEventSchema>;

/**
 * A fresh `$group_set` built from checked facts, copying nothing else. The
 * ingest forwards this, never the `$group_set` it received.
 *
 * @param facts - Checked group facts (any extra keys are left out).
 */
export function installGroupSet(facts: InstallGroupSet): InstallGroupSet {
  return {
    os: facts.os,
    arch: facts.arch,
    ...(facts.appVersion !== undefined && { appVersion: facts.appVersion }),
    channel: facts.channel,
    runtimeKinds: [...facts.runtimeKinds],
  };
}

/** The `$groupidentify` registry entry. */
export const GROUP_IDENTIFY_ENTRIES: readonly TelemetryRegistryEntry[] = [
  {
    name: GROUP_IDENTIFY_EVENT,
    schema: InstallGroupIdentifyEventSchema,
    owner: 'analytics',
    tier: 'identified-only',
    channel: 'usage',
    when: 'Only for a computer linked to an account: when linked or a fact changes, at most daily.',
    why: 'Counts installs per account: system, processor, version, install kind, runtimes.',
  },
];

/** Why `$group_key` may hold a content word. */
export const GROUP_IDENTIFY_EXEMPTIONS: Readonly<
  Record<typeof GROUP_IDENTIFY_EVENT, Readonly<Record<string, TelemetryFieldExemption>>>
> = {
  $groupidentify: {
    'properties.$group_key': {
      key: 'PostHog’s name for the group id: the random per-install id, held equal to distinctId. Never a secret.',
    },
  },
};
