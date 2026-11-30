/**
 * The Inbox's history as the capability the mount serves on
 * `GET /api/notifications` (DOR-4978): newest first by id (a ULID, fixed at
 * creation), a page at a time (DOR-4982), with the unread count the bell draws.
 *
 * ## Who reads what: the hand route's readers
 *
 * The list is one person's, so `notificationEntitlement` decides, as it did on
 * the hand route: the person and a program holding one of their keys read it,
 * and an agent reads an EMPTY list rather than a refusal, so the answer never
 * tells an agent that notifications about it exist. Over HTTP an agent is
 * anything that presented an agent identity, resolved or not
 * (`readCallerPrincipal`); the mount hands the handler exactly that fact. There
 * is no MCP tool. Marking them read is in the same domain
 * (`../doors/notification-mark-capabilities.ts`).
 *
 * The query is described as it arrives (text), and read through
 * `ListNotificationsQuerySchema` inside the handler, so `kind` and `unread`
 * answer the hand route's own `400`s and the API document can still describe
 * them (a transform can't be described as JSON Schema).
 *
 * @module services/notifications/reads/notification-read-capabilities
 */
import { z } from 'zod';
import {
  ListNotificationsQuerySchema,
  ListNotificationsResponseSchema,
} from '@dorkos/shared/notification-schemas';

import {
  defineCapability,
  invalidCursor,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { encodePageCursor, openPageCursor } from '../../../lib/paging/keyset-page.js';
import type { NotificationService } from '../notification-service.js';
import {
  markAllNotificationsReadCapability,
  markNotificationReadCapability,
} from '../doors/notification-mark-capabilities.js';

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The Inbox, when the server keeps one; gates the `notifications` domain (DOR-4978). */
    notificationReadDeps?: {
      /** The notification pipeline, for a page of history and its read state. */
      readonly service: Pick<NotificationService, 'list' | 'markRead' | 'markAllRead'>;
    };
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function notificationReadDepsOf(deps: CapabilityDeps) {
  if (!deps.notificationReadDeps) throw new Error('The Inbox is unavailable.');
  return deps.notificationReadDeps;
}

/**
 * The list the Inbox's cursors are bound to, as the hand route named it. Plain,
 * not sealed: every caller that reads the Inbox reads the same rows (one
 * person's), and every other caller reads an empty list.
 */
const LIST = 'notifications';

/** The query's fields as they arrive, each read by `ListNotificationsQuerySchema` in the handler. */
const shape = ListNotificationsQuerySchema.shape;
const ListNotificationsInputSchema = z
  .object({
    limit: shape.limit,
    cursor: shape.cursor,
    before: shape.before,
    agentId: shape.agentId,
    sessionId: shape.sessionId,
    kind: z
      .string()
      .optional()
      .describe('Only these kinds, comma-separated, e.g. `run.completed,agent.note`.'),
    unread: z.enum(['true', 'false']).optional().describe('`true` for unread ones only.'),
  })
  // Strict, so the old `before` parameter and a misspelt one are refused, never read as page one.
  .strict();

/**
 * Whether the caller is an agent: anything that presented an agent identity,
 * resolved or not, as `readCallerPrincipal` reads a request.
 *
 * @param context - Who calls.
 */
function isAgent(context: CapabilityHandlerContext): boolean {
  return context.identity !== undefined || context.agentIdentityPresented === true;
}

/** `notifications.list`: the Inbox's history, a page at a time. */
export const listNotificationsCapability = defineCapability({
  id: 'notifications.list',
  title: 'Read the Inbox',
  description:
    'The person’s notification history, newest first (by id, which never changes), with how ' +
    'many are unread ignoring the filters. A page at a time: pass `nextCursor` back as `cursor` ' +
    'for the next page; it is null on the last one, and a cursor this list did not give is ' +
    'refused. Filters are lenses, not a search. An agent reads an empty list rather than a ' +
    'refusal, so a response never says that notifications exist.',
  tier: 'observe',
  area: null,
  areaNote: 'reading the person’s own Inbox, which an agent reads as empty',
  input: ListNotificationsInputSchema,
  output: ListNotificationsResponseSchema,
  surfaces: { http: { method: 'get', path: '/api/notifications' } },
  invoke: async (deps, input, context) => {
    const query = ListNotificationsQuerySchema.strict().parse(input);
    // An unentitled caller gets an empty list, never a refusal: the answer must
    // not tell a machine what it is not allowed to read about.
    if (isAgent(context)) return { notifications: [], nextCursor: null, unreadCount: 0 };

    const { cursor, ...filters } = query;
    const beforeId = cursor && openPageCursor(LIST, cursor, invalidCursor)[1];
    const { nextBeforeId, ...page } = notificationReadDepsOf(deps).service.list({
      ...filters,
      ...(beforeId && { beforeId }),
    });
    const nextCursor = nextBeforeId ? encodePageCursor(LIST, [nextBeforeId, nextBeforeId]) : null;
    return { ...page, nextCursor };
  },
});

/** The Inbox's history and read state, served on `/api/notifications` by the mount. */
export const notificationReadDomain: CapabilityDomain = {
  name: 'notifications',
  assertDeps: notificationReadDepsOf,
  capabilities: [
    listNotificationsCapability,
    markAllNotificationsReadCapability,
    markNotificationReadCapability,
  ],
};
