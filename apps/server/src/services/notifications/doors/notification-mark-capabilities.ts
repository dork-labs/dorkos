/**
 * Marking the Inbox read, as the capabilities the mount serves on
 * `PATCH /api/notifications` and `PATCH /api/notifications/{id}` (DOR-4978):
 * `{ "read": true }` on the collection marks every unread one, on one id that
 * one.
 *
 * ## Who may: the hand routes' rule, in the hand routes' order
 *
 * The Inbox is one person's, so the notification entitlement decides, as it
 * did on the hand routes: only a caller that may manage it (no agent identity,
 * no API key) moves read state; anyone else is refused `operator_only` before
 * the body is read, with the hand route's sentence. The mount hands the
 * handler that one answer (`context.request.managesNotifications`), worked out
 * by the same functions the hand routes ran.
 *
 * The body is therefore described as it arrives and read through
 * `MarkNotificationsReadRequestSchema` inside the handler, after the check, so
 * a refused caller hears nothing about its body and a person's bad body
 * answers the hand route's own `400`.
 *
 * ## Network
 *
 * A network sign-in marked its Inbox read on the hand routes, so each declares
 * `handler-rules` with no rule of its own
 * (`http/hand-routes/network-reach.baseline.json`). No MCP surface.
 *
 * @module services/notifications/doors/notification-mark-capabilities
 */
import { z } from 'zod';
import {
  MarkNotificationsReadRequestSchema,
  MarkNotificationsReadResponseSchema,
} from '@dorkos/shared/notification-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import type { NotificationService } from '../notification-service.js';
import { NOTIFICATION_DOOR_SENTENCES } from './notification-door-refusals.js';

/** The Inbox's read-state writes, when the server keeps an Inbox. */
export type NotificationMarkService = Pick<NotificationService, 'markRead' | 'markAllRead'>;

/**
 * The Inbox's writes, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function markServiceOf(deps: CapabilityDeps): NotificationMarkService {
  if (!deps.notificationReadDeps) throw new Error('The Inbox is unavailable.');
  return deps.notificationReadDeps.service;
}

/**
 * Refuse a caller that may not move read state, before its body is read.
 *
 * @param context - Who calls, as the mount worked it out.
 */
function refuseUnlessInboxOwner(context: CapabilityHandlerContext): void {
  if (context.request?.managesNotifications === true) return;
  throw new CapabilityToolError({
    code: 'INBOX_NOT_YOURS',
    error: NOTIFICATION_DOOR_SENTENCES.inbox,
  });
}

/** The body's one field, as it arrives; `MarkNotificationsReadRequestSchema` reads it. */
const READ = z.unknown().optional().describe('`true`: mark it read. Nothing else is accepted.');

/** What a person's body may hold besides `read`, kept so the strict read refuses it. */
const loose = <T extends z.ZodRawShape>(shape: T) => z.object(shape).catchall(z.unknown());

/** The body without the path's segment, as the hand route read it. */
function bodyOf(input: Record<string, unknown>, without?: string): unknown {
  if (without === undefined) return input;
  const { [without]: _segment, ...body } = input;
  return body;
}

/** `notifications.mark_all_read`: mark every unread notification read. */
export const markAllNotificationsReadCapability = defineCapability({
  id: 'notifications.mark_all_read',
  title: 'Mark every notification read',
  description:
    'Mark every unread notification in the person’s Inbox read. The body is `{ "read": true }`. ' +
    'Answers how many rows moved and the unread count after. Only the person: an agent or a ' +
    'program holding a key is refused.',
  tier: 'act',
  area: null,
  areaNote: 'the person’s own read state, which an agent or a key is refused',
  input: loose({ read: READ }),
  output: MarkNotificationsReadResponseSchema,
  surfaces: { http: { method: 'patch', path: '/api/notifications' } },
  network: 'handler-rules',
  httpErrors: {
    400: { description: '`invalid_request`: the body is not `{ "read": true }`.' },
    403: { description: '`operator_only`: only the person may move read state.' },
  },
  invoke: async (deps, input, context) => {
    refuseUnlessInboxOwner(context);
    MarkNotificationsReadRequestSchema.parse(bodyOf(input));
    return markServiceOf(deps).markAllRead();
  },
});

/** `notifications.mark_read`: mark one notification read. */
export const markNotificationReadCapability = defineCapability({
  id: 'notifications.mark_read',
  title: 'Mark one notification read',
  description:
    'Mark one notification in the person’s Inbox read, by its id. The body is ' +
    '`{ "read": true }`. Answers how many rows moved (0 for one already read or not there) and ' +
    'the unread count after. Only the person: an agent or a program holding a key is refused.',
  tier: 'act',
  area: null,
  areaNote: 'the person’s own read state, which an agent or a key is refused',
  input: loose({ id: z.string().describe('The notification’s id.'), read: READ }),
  output: MarkNotificationsReadResponseSchema,
  surfaces: { http: { method: 'patch', path: '/api/notifications/{id}' } },
  network: 'handler-rules',
  httpErrors: {
    400: { description: '`invalid_request`: the body is not `{ "read": true }`.' },
    403: { description: '`operator_only`: only the person may move read state.' },
  },
  invoke: async (deps, input, context) => {
    refuseUnlessInboxOwner(context);
    MarkNotificationsReadRequestSchema.parse(bodyOf(input, 'id'));
    return markServiceOf(deps).markRead(input.id);
  },
});
