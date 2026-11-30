/**
 * Web push reads — the public key a browser subscribes with and the device list
 * (spec `notification-system` task 4.3, ADR 260819-234829). Adding and removing
 * a device are capabilities on the mount
 * (`services/notifications/doors/push-door-capabilities.ts`, DOR-4978), with the
 * same rule and sentence.
 *
 * **Every route here is the operator's, including the reads.** That is stricter
 * than the Inbox next door, which lets an API key READ history: a subscription
 * is a capability to make somebody's phone buzz, and "which devices can be made
 * to buzz" is not a question a machine has any business asking. So an agent, a
 * bridged caller and a program all get the same refusal, and no response ever
 * carries an endpoint.
 *
 * @module routes/push
 */
import { Hono, type Context } from 'hono';
import { readCallerPrincipal } from '../lib/caller-principal.js';
import type { ApiEnv } from '../http/api-chain.js';
import { problem } from '@dorkos/http-kit';
import { honoRequestFacts } from '../http/request-facts.js';
import { answerPage } from '../lib/paging/hand-route-page.js';
import { notificationEntitlement } from '../services/notifications/notification-entitlement.js';
import type { PushSubscriptionStore } from '../services/notifications/push-subscription-store.js';
import { NOTIFICATION_DOOR_SENTENCES } from '../services/notifications/doors/notification-door-refusals.js';
import type { WebPushChannel } from '../services/notifications/channels/web-push.js';

/** What a caller that may not touch push devices is told, as the doors say it too. */
const NOT_THE_OPERATOR = NOTIFICATION_DOOR_SENTENCES.push;

/** What the push routes need. */
export interface PushRouterDeps {
  /** The subscription rows. */
  subscriptions: PushSubscriptionStore;
  /** The channel, for the VAPID public key a browser needs to subscribe. */
  channel: WebPushChannel;
}

/** The refusal for a caller that is not the operator, or `undefined` for the operator. */
function refusedNonOperator(c: Context<ApiEnv>): Response | undefined {
  if (notificationEntitlement(readCallerPrincipal(honoRequestFacts(c))) === 'manage') {
    return undefined;
  }
  return problem(c, 'operator_only', { detail: NOT_THE_OPERATOR });
}

/**
 * The `/api/push` routes.
 *
 * @param deps - The subscription store and the push channel.
 * @returns The routes, for `app.route('/api/push', …)`.
 */
export function createPushRoutes(deps: PushRouterDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  router.get('/vapid-public-key', (c) => {
    const refused = refusedNonOperator(c);
    if (refused) return refused;
    // Generating the keypair is a side effect of the first read, which is what
    // keeps push free on an install nobody ever subscribes from.
    return c.json({ key: deps.channel.publicKey() });
  });

  router.get('/subscriptions', (c) => {
    const refused = refusedNonOperator(c);
    if (refused) return refused;
    // A page at a time, newest first: when each browser subscribed, the id breaking a tie.
    // That is the order `list()` keeps (by ULID), and neither field ever moves.
    return answerPage(c, {
      list: 'push-subscriptions',
      noun: 'subscriptions',
      read: () => deps.subscriptions.list(),
      keyOf: (row) => [row.createdAt, row.id],
    });
  });

  return router;
}
