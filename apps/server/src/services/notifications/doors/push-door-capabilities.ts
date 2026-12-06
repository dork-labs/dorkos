/**
 * The person's push devices, as the capabilities the mount serves on
 * `/api/push` (spec `notification-system` task 4.3, DOR-4978): the public key a
 * browser subscribes with (`GET /vapid-public-key`), the device list
 * (`GET /subscriptions`, a page at a time), and adding and removing a device
 * (`POST /subscriptions`, `DELETE /subscriptions/{id}`).
 *
 * ## The reads: a person's only
 *
 * The two reads declare `audience: 'person'` with no person bar (Security's
 * ruling R2, DOR-4978): the registry asks for a person proof, which a request
 * carrying a key, an agent token or an approval token never has, so each is
 * refused `person_only` before the handler runs, on every path. Reading the key
 * generates the keypair, so a refused read never touches the disk.
 *
 * ## Who may: the hand routes' rule, in the hand routes' order
 *
 * A subscription is a capability to make somebody's phone buzz, so only a
 * caller that may manage the person's notifications (no agent identity, no
 * API key) adds or removes one, as on the hand routes; anyone else is refused
 * `operator_only` before the body is read, with the hand route's sentence. The
 * mount hands the handler that one answer
 * (`context.request.managesNotifications`). So the body is described as it
 * arrives and read through `RegisterPushSubscriptionRequestSchema` inside the
 * handler, after the check. No answer ever carries an endpoint.
 *
 * ## Network
 *
 * A network sign-in added and removed its own devices on the hand routes, so
 * each declares `handler-rules` with no rule of its own
 * (`http/hand-routes/network-reach.baseline.json`). No MCP surface.
 *
 * @module services/notifications/doors/push-door-capabilities
 */
import { z } from 'zod';
import {
  DeletePushSubscriptionResponseSchema,
  ListPushSubscriptionsResponseSchema,
  RegisterPushSubscriptionRequestSchema,
  RegisterPushSubscriptionResponseSchema,
  VapidPublicKeyResponseSchema,
} from '@dorkos/shared/notification-schemas';
import { PageQuerySchema } from '@dorkos/shared/paging';

import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { assertPageCursor, keysetPage } from '../../../lib/paging/keyset-page.js';
import { pushSubscriptionDto, type PushSubscriptionStore } from '../push-subscription-store.js';
import type { WebPushChannel } from '../channels/web-push.js';
import { NOTIFICATION_DOOR_SENTENCES } from './notification-door-refusals.js';

/** What the push doors read and change. */
export interface PushDoorDeps {
  /** The subscription rows. */
  readonly subscriptions: Pick<PushSubscriptionStore, 'upsert' | 'remove' | 'list'>;
  /** The channel, for the VAPID public key a browser needs to subscribe. */
  readonly channel: Pick<WebPushChannel, 'publicKey'>;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The push devices, when the server keeps them; gates the `push` domain (DOR-4978). */
    pushDoorDeps?: PushDoorDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function pushDoorDepsOf(deps: CapabilityDeps): PushDoorDeps {
  if (!deps.pushDoorDeps) throw new Error('Push devices are unavailable.');
  return deps.pushDoorDeps;
}

/**
 * Refuse a caller that may not decide which devices DorkOS reaches, before its
 * body is read.
 *
 * @param context - Who calls, as the mount worked it out.
 */
function refuseUnlessPushOwner(context: CapabilityHandlerContext): void {
  if (context.request?.managesNotifications === true) return;
  throw new CapabilityToolError({
    code: 'PUSH_DEVICES_NOT_YOURS',
    error: NOTIFICATION_DOOR_SENTENCES.push,
  });
}

/** Why no agent reaches these doors, for the catalog. */
const AREA_NOTE = 'the person’s own devices, which an agent or a key is refused';

/** The device list's name, bound into its cursors. */
const DEVICE_LIST = 'push-subscriptions';

/** `push.get_vapid_public_key`: the key a browser subscribes with. A person's only. */
export const getVapidPublicKeyCapability = defineCapability({
  id: 'push.get_vapid_public_key',
  title: 'Read the key a browser subscribes with',
  description:
    'This install’s VAPID public key, which a browser needs to subscribe to pushes. Makes the ' +
    'keypair on the first read. Answers `key: null` when web push is unavailable here. Only the ' +
    'person: an agent or a program holding a key is refused.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({}),
  output: VapidPublicKeyResponseSchema,
  surfaces: { http: { method: 'get', path: '/api/push/vapid-public-key', audience: 'person' } },
  invoke: async (deps, _input, context) => {
    refuseUnlessPushOwner(context);
    // Making the keypair is a side effect of the first read, which keeps push free on an
    // install nobody ever subscribes from.
    return { key: pushDoorDepsOf(deps).channel.publicKey() };
  },
});

/** `push.list_subscriptions`: the browsers DorkOS may push to. A person's only. */
export const listPushSubscriptionsCapability = defineCapability({
  id: 'push.list_subscriptions',
  title: 'List the browsers DorkOS may push to',
  description:
    'Never an endpoint, only the push service’s hostname and the dates. Newest subscribed ' +
    'first, the id breaking a tie, a page at a time: pass `nextCursor` back as `cursor` for the ' +
    'next. A browser added or removed while paging can repeat or be missed. Only the person: an ' +
    'agent or a program holding a key is refused.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: PageQuerySchema.strict(),
  output: ListPushSubscriptionsResponseSchema,
  surfaces: { http: { method: 'get', path: '/api/push/subscriptions', audience: 'person' } },
  invoke: async (deps, query, context) => {
    refuseUnlessPushOwner(context);
    assertPageCursor(DEVICE_LIST, query.cursor, invalidCursor);
    // Newest first, as `list()` keeps them (by ULID); neither key ever moves.
    const page = keysetPage(
      DEVICE_LIST,
      pushDoorDepsOf(deps).subscriptions.list(),
      (row) => [row.createdAt, row.id],
      query,
      invalidCursor
    );
    return { subscriptions: page.items, nextCursor: page.nextCursor };
  },
});

/** `push.save_subscription`: reach this browser with pushes. */
export const savePushSubscriptionCapability = defineCapability({
  id: 'push.save_subscription',
  title: 'Reach this browser with pushes',
  description:
    'Save the browser’s push subscription (`PushSubscription.toJSON()`: `endpoint` and ' +
    '`keys`), or refresh it when the browser rotated it. Answers the device row, never the ' +
    'endpoint. Only the person: an agent or a program holding a key is refused.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z
    .object({
      endpoint: z.unknown().optional().describe('The push service URL that reaches this browser.'),
      keys: z.unknown().optional().describe('`p256dh` and `auth`, as the browser gave them.'),
    })
    .catchall(z.unknown()),
  output: RegisterPushSubscriptionResponseSchema,
  surfaces: { http: { method: 'post', path: '/api/push/subscriptions' } },
  network: 'handler-rules',
  httpErrors: {
    400: { description: '`invalid_request`: the body is not a push subscription.' },
    403: { description: '`operator_only`: only the person decides which devices are reached.' },
  },
  invoke: async (deps, input, context) => {
    refuseUnlessPushOwner(context);
    const { endpoint, keys } = RegisterPushSubscriptionRequestSchema.parse(input);
    const stored = pushDoorDepsOf(deps).subscriptions.upsert({ endpoint, keys });
    // 200 rather than 201: the client calls this on every load to refresh a
    // subscription the browser may have rotated, so "created" would mostly lie.
    return { ok: true as const, subscription: pushSubscriptionDto(stored) };
  },
});

/** `push.remove_subscription`: stop pushing to one device. */
export const removePushSubscriptionCapability = defineCapability({
  id: 'push.remove_subscription',
  title: 'Stop pushing to a device',
  description:
    'Remove one device from the push list, by its id. Answers how many rows went away: 0 for one ' +
    'already gone, which is not an error. Only the person: an agent or a program holding a key ' +
    'is refused.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id: z.string().describe('The device’s id, from the device list.') }),
  output: DeletePushSubscriptionResponseSchema,
  surfaces: { http: { method: 'delete', path: '/api/push/subscriptions/{id}' } },
  network: 'handler-rules',
  httpErrors: {
    403: { description: '`operator_only`: only the person decides which devices are reached.' },
  },
  invoke: async (deps, { id }, context) => {
    refuseUnlessPushOwner(context);
    // No 404 for an id that is not there: "stop pushing to this device" is
    // already true of a device that has no row.
    return { ok: true as const, removed: pushDoorDepsOf(deps).subscriptions.remove(id) };
  },
});

/** The push devices and their key, served on `/api/push` by the mount. */
export const pushDoorDomain: CapabilityDomain = {
  name: 'push',
  assertDeps: pushDoorDepsOf,
  capabilities: [
    getVapidPublicKeyCapability,
    listPushSubscriptionsCapability,
    savePushSubscriptionCapability,
    removePushSubscriptionCapability,
  ],
};
