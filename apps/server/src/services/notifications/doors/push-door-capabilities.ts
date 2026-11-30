/**
 * Adding and removing a push device, as the capabilities the mount serves on
 * `POST /api/push/subscriptions` and `DELETE /api/push/subscriptions/{id}`
 * (spec `notification-system` task 4.3, DOR-4978). The reads, the device list
 * and the public key, stay hand routes (`routes/push.ts`).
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
 * ## Wi-Fi
 *
 * A Wi-Fi sign-in added and removed its own devices on the hand routes, so
 * each declares `handler-rules` with no rule of its own
 * (`http/hand-routes/wifi-reach.baseline.json`). No MCP surface.
 *
 * @module services/notifications/doors/push-door-capabilities
 */
import { z } from 'zod';
import {
  DeletePushSubscriptionResponseSchema,
  RegisterPushSubscriptionRequestSchema,
  RegisterPushSubscriptionResponseSchema,
} from '@dorkos/shared/notification-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { pushSubscriptionDto, type PushSubscriptionStore } from '../push-subscription-store.js';
import { NOTIFICATION_DOOR_SENTENCES } from './notification-door-refusals.js';

/** What the push doors read. */
export interface PushDoorDeps {
  /** The subscription rows. */
  readonly subscriptions: Pick<PushSubscriptionStore, 'upsert' | 'remove'>;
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
  wifi: 'handler-rules',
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
  wifi: 'handler-rules',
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

/** The push device writes, served on `/api/push/subscriptions` by the mount. */
export const pushDoorDomain: CapabilityDomain = {
  name: 'push',
  assertDeps: pushDoorDepsOf,
  capabilities: [savePushSubscriptionCapability, removePushSubscriptionCapability],
};
