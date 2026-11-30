/**
 * How the Inbox and push doors refuse over HTTP once the capability mount
 * serves them (DOR-4978): the hand routes' problem code and sentences, kept.
 * A capability throws a `CapabilityToolError` whose problem comes from a fixed
 * table (`routes/capability-refusals.ts`); {@link NOTIFICATION_DOOR_TOOL_REFUSALS}
 * is this folder's part of it, and the doors throw only these sentences.
 *
 * @module services/notifications/doors/notification-door-refusals
 */
import type { ProblemCode } from '@dorkos/shared/problem';

/** Every sentence the doors refuse with, as the hand routes said it. */
export const NOTIFICATION_DOOR_SENTENCES = {
  /** `routes/notifications.ts` before the move. */
  inbox: 'Only the person a notification was for can mark it read, in DorkOS.',
  /** `routes/push.ts`, which still says it on the reads. */
  push: 'Deciding which devices DorkOS may reach is something only you can do, from inside DorkOS.',
} as const;

/** One refusal: its problem code and its fixed sentence. */
interface NotificationDoorRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
}

/** The doors' tool codes, each with the hand route's problem code and sentence. */
export const NOTIFICATION_DOOR_TOOL_REFUSALS: Readonly<Record<string, NotificationDoorRefusal>> = {
  INBOX_NOT_YOURS: { code: 'operator_only', detail: NOTIFICATION_DOOR_SENTENCES.inbox },
  PUSH_DEVICES_NOT_YOURS: { code: 'operator_only', detail: NOTIFICATION_DOOR_SENTENCES.push },
};
