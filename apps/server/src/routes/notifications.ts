/**
 * Notification routes — the operator's inbox: read state (spec
 * `notification-system`). The history and the unread count the bell draws are
 * `notifications.list` on the capability mount (DOR-4978).
 *
 * **Who this answers to.** The list is one person's, so the routes ask
 * `notificationEntitlement` and nothing else decides. Marking
 * something read is a claim only a person looking at a screen can make, so the
 * mutations refuse outright instead of quietly doing nothing.
 *
 * @module routes/notifications
 */
import { Hono } from 'hono';
import { MarkNotificationsReadRequestSchema } from '@dorkos/shared/notification-schemas';
import { readCallerPrincipal } from '../lib/caller-principal.js';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { notificationEntitlement } from '../services/notifications/notification-entitlement.js';
import type { NotificationService } from '../services/notifications/notification-service.js';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';

/** What a caller that may not mark notifications read is told. */
const NOT_THE_OPERATOR = 'Only the person a notification was for can mark it read, in DorkOS.';

/**
 * The `/api/notifications` routes.
 *
 * @param service - The notification pipeline, for read state.
 * @returns The routes, for `app.route('/api/notifications', …)`.
 */
export function createNotificationsRoutes(service: NotificationService): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  // GET / is `notifications.list` on the capability mount (DOR-4978).

  // `{ read: true }` on the collection marks every unread one; on one id, that one.
  router.patch('/', (c) => {
    if (notificationEntitlement(readCallerPrincipal(honoRequestFacts(c))) !== 'manage') {
      return problem(c, 'operator_only', { detail: NOT_THE_OPERATOR });
    }
    const body = MarkNotificationsReadRequestSchema.safeParse(readJsonBody(c));
    if (!body.success) return validationProblem(c, body.error);
    return c.json(service.markAllRead());
  });

  router.patch('/:id', (c) => {
    if (notificationEntitlement(readCallerPrincipal(honoRequestFacts(c))) !== 'manage') {
      return problem(c, 'operator_only', { detail: NOT_THE_OPERATOR });
    }
    const body = MarkNotificationsReadRequestSchema.safeParse(readJsonBody(c));
    if (!body.success) return validationProblem(c, body.error);
    return c.json(service.markRead(c.req.param('id')));
  });

  return router;
}
