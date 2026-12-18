/**
 * The PostHog `install` group on usage events (DOR-5009): for a computer linked
 * to an account, every usage event names the install it came from as a group,
 * so analytics can count installs per account without a person profile per
 * computer.
 *
 * The group's key is the anonymous per-install id the event already carries as
 * its `distinctId`, and nothing else: no space id, no org id, no account id.
 * An unlinked install sends no group at all, only `$process_person_profile:
 * false`, and a `$groups` beside that is refused. The group's own properties
 * ride `$groupidentify` (`./telemetry-group-identify`).
 *
 * The send side and the dorkos.ai ingest both parse with these schemas.
 *
 * Pure Zod, so it runs in the browser, on the server and on the Edge.
 *
 * @module telemetry-install-group
 */

import { z } from 'zod';

/** The one PostHog group type DorkOS sends. */
export const INSTALL_GROUP_TYPE = 'install';

/** `$groups` on a usage event: the single `install` key, the event's own `distinctId`. */
export const InstallGroupsSchema = z.strictObject({
  install: z.string().uuid().max(64),
});

/**
 * The properties the usage reporter adds to an event at send time. Unlinked
 * (DOR-4989): `$process_person_profile: false`, so PostHog builds no person
 * profile. Linked: `$groups`, naming this install (DOR-5009). Never both.
 * Producers never set either: the input schemas do not accept them.
 */
export const SEND_TIME_USAGE_FIELDS = {
  $process_person_profile: z.literal(false).optional(),
  $groups: InstallGroupsSchema.optional(),
};

/** The send-time fields as a usage event's parsed properties carry them. */
interface SendTimeUsageProperties {
  $process_person_profile?: false;
  $groups?: { install: string };
}

/** What {@link refuseLooseInstallGroup} reads from a usage event. */
interface GroupedUsageEvent {
  distinctId: string;
  properties: SendTimeUsageProperties;
}

/**
 * The event-level rule for `$groups`, for a usage event's `superRefine`: it may
 * only name the event's own install, and never rides beside
 * `$process_person_profile: false`.
 *
 * @param parsed - The parsed usage event. Typed loosely so one function serves
 *   every member; the member's own schema has already checked its shape.
 * @param ctx - The refinement context to report an issue on.
 */
export function refuseLooseInstallGroup(parsed: object, ctx: z.RefinementCtx): void {
  const event = parsed as GroupedUsageEvent;
  const groups = event.properties.$groups;
  if (groups === undefined) return;
  if (event.properties.$process_person_profile !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['properties', '$groups'],
      message: '$groups cannot ride with $process_person_profile',
    });
  }
  if (groups.install !== event.distinctId) {
    ctx.addIssue({
      code: 'custom',
      path: ['properties', '$groups', 'install'],
      message: 'must equal distinctId',
    });
  }
}
