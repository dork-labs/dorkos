/**
 * A connection's notifications on the capability mount (DOR-4978, DOR-5520): what updates an app
 * offers, the ones set up, where they come in, and removing one, on the paths
 * `routes/connector-events.ts` served by hand.
 *
 * Behind the account-decision bar like the other connection doors, person-only with no MCP
 * surface, and with the codes and sentences the hand routes answered: a bad page link or field
 * reads 'Check the notification settings and try again.' with no `issues`; a notification
 * refusal, a refused DorkOS account call and anything else read as they did. Each answers the
 * connector store's `503` first (`http.precheck: 'connector-store'`), as every other connection
 * door on the mount does.
 *
 * Choosing an app's updates and saving a signing secret stay hand routes: one answers `201` or
 * `202` by the new subscription's state, and the other wipes the secret off the request before
 * anything else can read it, neither of which the mount does.
 *
 * @module services/connectors/events/owner-event-capabilities
 */
import { z } from 'zod';
import type { HttpInputRefusal, HttpSurface } from '@dorkos/shared/capabilities';
import {
  ConnectionEventDefinitionPageSchema,
  ConnectionEventSourceStatusSchema,
  ConnectionEventSubscriptionPageSchema,
} from '@dorkos/shared/connector-event-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { logger } from '../../../lib/logger.js';
import {
  ConnectionId,
  OWNER_BAR,
  PERSON_ONLY_NOTE,
  connectionOwnerDepsOf,
  knownConnectionRefusal,
  ownerOf,
} from '../resources/owner-capabilities.js';
import {
  EVENTS_INVALID_TOOL_CODE,
  EVENTS_UNAVAILABLE_TOOL_CODE,
  NOT_FROM_THIS_DEVICE_TOOL_CODE,
} from '../resources/owner-refusals.js';
import { receiverNames, receiversOf, type ConnectorEventMiniApps } from './event-receivers.js';
import type { ConnectorEventSettingsService } from './settings-service.js';
import type { ManagedEventConsentAuthority } from './grant-port.js';
import type { ConnectorSubscriptionService } from './subscription-service.js';
import {
  ConnectorSubscriptionError,
  type ConnectorSubscriptionStore,
} from './subscription-store.js';

/** What the notification doors read: the instances the hand routes hold. */
export interface ConnectionEventDoorDeps {
  readonly store: Pick<ConnectorSubscriptionStore, 'db' | 'list' | 'get' | 'connection'>;
  readonly subscriptions: Pick<ConnectorSubscriptionService, 'discover' | 'remove'>;
  readonly settings: Pick<ConnectorEventSettingsService, 'describe'>;
  readonly managed: Pick<ManagedEventConsentAuthority, 'reconcile'>;
  /** The mini apps a subscription may name (§10.3); without it, none are named or offered. */
  readonly miniApps?: ConnectorEventMiniApps;
}

/** The notification deps, or a fault: the composition root always sets them. */
function eventDepsOf(deps: CapabilityDeps): ConnectionEventDoorDeps {
  const events = connectionOwnerDepsOf(deps).events;
  if (!events) throw new Error('Connection notification doors are unavailable.');
  return events;
}

/** The hand routes' one sentence for any bad input, with no `issues` (a secret never echoes). */
const INPUT_REFUSAL = {
  detail: 'Check the notification settings and try again.',
} as const satisfies HttpInputRefusal;

/**
 * The bar, the bad-input answer and the connector-store precheck every door here declares. The
 * hand routes answered before the groups holding the migration gate; on the mount each answers
 * that gate's `503` first, so a door never reads a store whose migration failed.
 */
const EVENT_DOOR = {
  audience: OWNER_BAR.audience,
  callerBar: OWNER_BAR.callerBar,
  ownerOnly: OWNER_BAR.ownerOnly,
  inputRefusal: INPUT_REFUSAL,
  precheck: 'connector-store',
} as const satisfies Partial<HttpSurface>;

/** A page cursor, as the hand routes took it. */
const Cursor = z.string().min(1).max(512).optional().describe('`nextCursor` from the page before.');

/** How long a call to the app's service may take, as the hand routes allowed. */
const SERVICE_TIMEOUT_MS = 30_000;

/**
 * What a notification door answers for anything it throws, as the hand routes' one error answer
 * did: a schema failure is the bad-input sentence, a notification refusal and a refused DorkOS
 * account call keep their codes, and anything else reads as notifications being unavailable.
 *
 * That last kind logs only the door and the error's class: a connected service's error can hold
 * other people's words. It logs no `code` either, since our own coded refusals were answered (and
 * their codes logged) by `knownConnectionRefusal`, so one here is the service's.
 *
 * @param deps - The registry's deps, for the managed-cloud reader.
 * @param id - The door's capability id, for the log.
 * @param error - What the service threw.
 */
function eventsRefusal(deps: CapabilityDeps, id: string, error: unknown): never {
  if (error instanceof z.ZodError)
    throw new CapabilityToolError({ code: EVENTS_INVALID_TOOL_CODE });
  const known = knownConnectionRefusal(deps, error, [[ConnectorSubscriptionError, 'SUBSCRIPTION']]);
  if (known) throw known;
  logger.error('[connectors] a notification request failed', {
    id,
    error: error instanceof Error ? error.constructor.name : typeof error,
  });
  throw new CapabilityToolError({ code: EVENTS_UNAVAILABLE_TOOL_CODE });
}

/**
 * The `owner-lowers` rule (DOR-4977): from the network, only the owner's own sign-in on a device
 * they let run agents. With no request facts it refuses, failing closed.
 */
function refuseUnlessOwnerOnNetwork(context: CapabilityHandlerContext): void {
  const request = context.request;
  if (request && (!request.fromNetwork || request.ownerProven)) return;
  throw new CapabilityToolError({ code: NOT_FROM_THIS_DEVICE_TOOL_CODE });
}

const PATH = '/api/connectors/connections/{connectionId}/events';

/** `connectors.list_event_definitions`: the updates one app offers. */
const listDefinitionsCapability = defineCapability({
  id: 'connectors.list_event_definitions',
  title: 'See the updates an app offers',
  description:
    'The kinds of updates one connected app can send, a page at a time: pass `nextCursor` back ' +
    'as `cursor` for the next. Only the owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ connectionId: ConnectionId, cursor: Cursor }).strict(),
  output: ConnectionEventDefinitionPageSchema,
  surfaces: {
    http: { method: 'get', path: `${PATH}/definitions`, stability: 'stable', ...EVENT_DOOR },
  },
  invoke: async (deps, { connectionId, cursor }, context) => {
    const owner = ownerOf(context);
    try {
      const page = await eventDepsOf(deps).subscriptions.discover(
        owner,
        connectionId,
        cursor,
        AbortSignal.timeout(SERVICE_TIMEOUT_MS)
      );
      return ConnectionEventDefinitionPageSchema.parse(page);
    } catch (error) {
      eventsRefusal(deps, 'connectors.list_event_definitions', error);
    }
  },
});

/** `connectors.list_event_subscriptions`: the updates set up for one account. */
const listSubscriptionsCapability = defineCapability({
  id: 'connectors.list_event_subscriptions',
  title: 'See the updates set up for an account',
  description:
    'The updates one connected account sends on, and to which agent or mini app, a page at a ' +
    'time: pass `nextCursor` back as `cursor` for the next. Only the owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ connectionId: ConnectionId, cursor: Cursor }).strict(),
  output: ConnectionEventSubscriptionPageSchema,
  surfaces: {
    http: { method: 'get', path: `${PATH}/subscriptions`, stability: 'stable', ...EVENT_DOOR },
  },
  invoke: async (deps, { connectionId, cursor }, context) => {
    const owner = ownerOf(context);
    try {
      const events = eventDepsOf(deps);
      const page = events.store.list(owner, connectionId, cursor);
      return ConnectionEventSubscriptionPageSchema.parse({
        ...page,
        subscriptions: page.subscriptions.map(receiverNames(events)),
      });
    } catch (error) {
      eventsRefusal(deps, 'connectors.list_event_subscriptions', error);
    }
  },
});

/** `connectors.get_event_source`: where one account's updates come in. */
const getSourceCapability = defineCapability({
  id: 'connectors.get_event_source',
  title: 'See where an account’s updates come in',
  description:
    'Whether one connected account’s updates come in, at which address, whether a signing ' +
    'secret is saved (never the secret), and which mini apps may receive them. Only the owner ' +
    'of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({ connectionId: ConnectionId }).strict(),
  output: ConnectionEventSourceStatusSchema,
  surfaces: { http: { method: 'get', path: `${PATH}/source`, stability: 'stable', ...EVENT_DOOR } },
  invoke: async (deps, { connectionId }, context) => {
    const owner = ownerOf(context);
    try {
      const events = eventDepsOf(deps);
      const connection = events.store.connection(owner, connectionId, false);
      return ConnectionEventSourceStatusSchema.parse({
        ...events.settings.describe(owner, connection.providerInstanceId),
        ...receiversOf(events, connection.toolkit, connectionId),
      });
    } catch (error) {
      eventsRefusal(deps, 'connectors.get_event_source', error);
    }
  },
});

/** `connectors.remove_event_subscription`: stop one account's updates going somewhere. */
const removeSubscriptionCapability = defineCapability({
  id: 'connectors.remove_event_subscription',
  title: 'Stop an account’s updates',
  description:
    'Stop one connected account’s updates going to an agent or mini app. Only the owner of this ' +
    'DorkOS; from another device, only one they let run agents.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  // The mount lets the network through and the handler keeps the `owner-lowers` rule
  // (`http/hand-routes/network-reach.baseline.json`, DOR-4977).
  network: 'handler-rules',
  input: z
    .object({
      connectionId: ConnectionId,
      subscriptionId: z.string().min(1).describe('The notification’s id.'),
    })
    .strict(),
  // Nothing: the route answers 204 with no body.
  output: z.unknown(),
  surfaces: {
    http: {
      method: 'delete',
      path: `${PATH}/subscriptions/{subscriptionId}`,
      stability: 'stable',
      success: 204,
      ...EVENT_DOOR,
    },
  },
  invoke: async (deps, { connectionId, subscriptionId }, context) => {
    const owner = ownerOf(context);
    refuseUnlessOwnerOnNetwork(context);
    try {
      const events = eventDepsOf(deps);
      events.store.get(owner, connectionId, subscriptionId);
      const connection = events.store.connection(owner, connectionId, false);
      const signal = AbortSignal.timeout(SERVICE_TIMEOUT_MS);
      await events.subscriptions.remove(owner, subscriptionId, signal);
      if (connection.mode === 'managed') {
        const revoked = events.store.get(owner, connectionId, subscriptionId);
        // Local authority is already closed and the row is off the list, so the owner's Remove
        // has already happened. Telling the hosted side is the outbox's job, which keeps
        // retrying if this first try fails.
        await events.managed
          .reconcile(subscriptionId, revoked.scopeVersion, signal)
          .catch(() => false);
      }
    } catch (error) {
      eventsRefusal(deps, 'connectors.remove_event_subscription', error);
    }
  },
});

/** A connection's notification doors, served on `/api/connectors` by the mount. */
export const connectionEventDomain: CapabilityDomain = {
  name: 'connectors',
  assertDeps: connectionOwnerDepsOf,
  capabilities: [
    listDefinitionsCapability,
    listSubscriptionsCapability,
    getSourceCapability,
    removeSubscriptionCapability,
  ],
};
