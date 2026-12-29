/**
 * A connection's notifications on the capability mount (DOR-4978, DOR-5520): what updates an app
 * offers, the ones set up, choosing them, where they come in, and removing one, on the paths
 * `routes/connector-events.ts` served by hand.
 *
 * Behind the account-decision bar like the other connection doors, person-only with no MCP
 * surface, and with the codes and sentences the hand routes answered: a bad page link or field
 * reads 'Check the notification settings and try again.' with no `issues`; a notification
 * refusal, a refused DorkOS account call and anything else read as they did. Each answers the
 * connector store's `503` first (`http.precheck: 'connector-store'`), as every other connection
 * door on the mount does.
 *
 * Choosing an app's updates waits for the owner to confirm it's them (DOR-4355): the sheet names
 * the agent or the mini app they go to, bound to this owner and this request. It answers `201`
 * once they are on, and `202` while the hosted side has yet to acknowledge them.
 *
 * So does saving a signing secret. The mount drops the secret from the request once the input is
 * read (`http.secretBody`), and the held statement names where updates come in, never the secret.
 *
 * @module services/connectors/events/owner-event-capabilities
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { stableStringify } from '@dorkos/shared/capabilities';
import type { HttpInputRefusal, HttpSurface } from '@dorkos/shared/capabilities';
import {
  ConfigureConnectionEventSourceSchema,
  ConnectionEventDefinitionPageSchema,
  ConnectionEventSourceStatusSchema,
  ConnectionEventSubscriptionPageSchema,
  ConnectionEventSubscriptionSchema,
  CreateConnectionEventSubscriptionSchema,
  type ConnectorReceiveScope,
} from '@dorkos/shared/connector-event-schemas';

import {
  CapabilityToolError,
  defineCapability,
  sealHeldState,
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
  MINI_APP_CANNOT_READ_TOOL_CODE,
  MINI_APP_NEEDS_DORKBOT_TOOL_CODE,
  NOT_FROM_THIS_DEVICE_TOOL_CODE,
} from '../resources/owner-refusals.js';
import type { ConnectorOwnerAuthority } from '../../core/connections-lease/index.js';
import {
  miniAppName,
  receiverNames,
  receiversOf,
  type ConnectorEventMiniApps,
} from './event-receivers.js';
import type { ConnectorEventSettingsService } from './settings-service.js';
import type { ConnectorEventGrantPort, ManagedEventConsentAuthority } from './grant-port.js';
import { miniAppScope } from './mini-app-scope.js';
import type { ConnectorSubscriptionService } from './subscription-service.js';
import {
  ConnectorSubscriptionError,
  type ConnectorSubscriptionStore,
} from './subscription-store.js';

/** What the notification doors read: the instances the hand routes hold. */
export interface ConnectionEventDoorDeps {
  readonly store: Pick<ConnectorSubscriptionStore, 'db' | 'list' | 'get' | 'connection'>;
  readonly subscriptions: Pick<ConnectorSubscriptionService, 'discover' | 'remove'>;
  readonly settings: Pick<ConnectorEventSettingsService, 'configure' | 'describe'>;
  /** Records the owner's choice of updates and switches them on. */
  readonly grants: Pick<ConnectorEventGrantPort, 'describe' | 'approve'>;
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
  if (error instanceof CapabilityToolError) throw error;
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

const ADD_SUBSCRIPTION_ID = 'connectors.add_event_subscription';

/**
 * What the owner sends to choose updates, kept apart from the account the path names
 * (`http.bodyField`): the body is checked whole, so one that names an account too is refused.
 */
const AddSubscriptionInput = z
  .object({
    connectionId: ConnectionId,
    updates: CreateConnectionEventSubscriptionSchema.describe('Which updates, and where they go.'),
  })
  .strict();

/** One owner's choice of updates, as the sheet binds it and the grant takes it. */
interface ChosenUpdates {
  readonly reviewId: string;
  readonly scope: Omit<ConnectorReceiveScope, 'connectionId'>;
}

/**
 * Read a choice of updates: its review, which belongs to this owner and this request id, and the
 * scope it is made with. A mini app is checked first, and its updates are made for DorkBot.
 */
function chosenUpdates(
  events: ConnectionEventDoorDeps,
  owner: ConnectorOwnerAuthority,
  input: z.infer<typeof AddSubscriptionInput>
): ChosenUpdates {
  const { connectionId, updates } = input;
  const { requestId, extensionId, manageExistingTrigger: _existing, ...asked } = updates;
  const reviewId = `owner-event:${createHash('sha256').update(stableStringify(owner)).digest('hex')}:${requestId}`;
  if (!extensionId) return { reviewId, scope: asked };
  const scope = miniAppScope(events, owner, connectionId, extensionId, asked);
  if (scope === 'no_read_grant')
    throw new CapabilityToolError({ code: MINI_APP_CANNOT_READ_TOOL_CODE });
  if (scope === 'needs_dorkbot')
    throw new CapabilityToolError({ code: MINI_APP_NEEDS_DORKBOT_TOOL_CODE });
  return { reviewId, scope };
}

/** `connectors.add_event_subscription`: send one account's updates to an agent or mini app. */
const addSubscriptionCapability = defineCapability({
  id: ADD_SUBSCRIPTION_ID,
  title: 'Send an account’s updates to an agent',
  description:
    'Send one kind of update from one connected account to an agent, a room, a channel or a ' +
    'mini app. `requestId` names one choice: the same one again answers the same, and a changed ' +
    'one is refused. Answers 201 once they are on, or 202 while DorkOS waits for the hosted ' +
    'side. Waits for the owner to confirm it’s them. Only the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: AddSubscriptionInput,
  output: ConnectionEventSubscriptionSchema,
  surfaces: {
    http: {
      method: 'post',
      path: `${PATH}/subscriptions`,
      stability: 'stable',
      success: 201,
      successes: [201, 202],
      bodyField: 'updates',
      stepUp: { kind: 'setting', subject: 'connected apps' },
      ...EVENT_DOOR,
    },
  },
  stepUpHold: {
    action: 'connection.grant',
    readsOwner: true,
    statement: (deps, input, { ownerAuthority }) => {
      const events = eventDepsOf(deps);
      const { connectionId } = input;
      const { manageExistingTrigger, extensionId } = input.updates;
      try {
        if (!ownerAuthority) throw new Error('A notification hold needs its owner.');
        const { reviewId, scope } = chosenUpdates(events, ownerAuthority, input);
        return {
          target: connectionId,
          // Carries `extensionId`, so a held choice commits only for the mini app the card named.
          input: {
            op: 'receive-updates',
            connectionId,
            reviewId,
            manageExistingTrigger,
            scope,
            ...(extensionId && { extensionId }),
          },
          reason: extensionId
            ? `Send updates from this app to the mini app ${miniAppName(events, extensionId)}.`
            : 'Send updates from this app to one of your agents.',
          // The agent they go to, so a confirm never sends them to another one.
          heldState: scope.agentId,
        };
      } catch (error) {
        eventsRefusal(deps, ADD_SUBSCRIPTION_ID, error);
      }
    },
  },
  invoke: async (deps, input, context) => {
    const owner = ownerOf(context);
    const { connectionId } = input;
    const { manageExistingTrigger, extensionId } = input.updates;
    try {
      const events = eventDepsOf(deps);
      const { reviewId, scope } = chosenUpdates(events, owner, input);
      if (context.heldState !== undefined && context.heldState !== sealHeldState(scope.agentId))
        throw new ConnectorSubscriptionError('definition_changed');
      const result = await events.grants.approve(
        owner,
        {
          reviewId,
          scopes: [{ ...scope, connectionId: connectionId as never }],
          manageExistingTriggers: manageExistingTrigger,
          ...(extensionId && { extensionId }),
        },
        AbortSignal.timeout(SERVICE_TIMEOUT_MS)
      );
      const [selection, ...others] = result.selections;
      if (result.state === 'unavailable' || !selection || others.length > 0)
        throw new ConnectorSubscriptionError('definition_changed');
      const subscription = events.store.get(owner, connectionId, selection.subscriptionId);
      context.httpAnswer?.status(subscription.state === 'active' ? 201 : 202);
      return ConnectionEventSubscriptionSchema.parse(receiverNames(events)(subscription));
    } catch (error) {
      eventsRefusal(deps, ADD_SUBSCRIPTION_ID, error);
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

const CONFIGURE_SOURCE_ID = 'connectors.configure_event_source';

/** `connectors.configure_event_source`: save the signing secret an account's updates come with. */
const configureSourceCapability = defineCapability({
  id: CONFIGURE_SOURCE_ID,
  title: 'Save the signing secret for an account’s updates',
  description:
    'Save the webhook signing secret and the public address one connected account’s updates come ' +
    'in at. Only when `setupMode` is `byo_webhook`. The secret never appears in an answer, and ' +
    'saving it does not prove updates arrive. Waits for the owner to confirm it’s them (`428`). ' +
    'Only the owner of this DorkOS.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z
    .object({
      connectionId: ConnectionId,
      source: ConfigureConnectionEventSourceSchema.describe('The secret, and the address.'),
    })
    .strict(),
  output: ConnectionEventSourceStatusSchema,
  surfaces: {
    http: {
      method: 'put',
      path: `${PATH}/source`,
      stability: 'stable',
      bodyField: 'source',
      secretBody: true,
      stepUp: { kind: 'setting', subject: 'connected apps' },
      ...EVENT_DOOR,
    },
  },
  stepUpHold: {
    action: 'connection.credential',
    readsOwner: true,
    statement: (deps, { connectionId, source }, { ownerAuthority }) => {
      try {
        if (!ownerAuthority) throw new Error('A notification hold needs its owner.');
        eventDepsOf(deps).store.connection(ownerAuthority, connectionId);
      } catch (error) {
        eventsRefusal(deps, CONFIGURE_SOURCE_ID, error);
      }
      return {
        target: connectionId,
        input: { op: 'set-signing-secret', connectionId, publicOrigin: source.publicOrigin },
        reason: 'Save a new signing secret for this app’s updates.',
      };
    },
  },
  invoke: async (deps, { connectionId, source }, context) => {
    const owner = ownerOf(context);
    try {
      const events = eventDepsOf(deps);
      const connection = events.store.connection(owner, connectionId);
      return ConnectionEventSourceStatusSchema.parse({
        ...(await events.settings.configure(owner, connection.providerInstanceId, source)),
        ...receiversOf(events, connection.toolkit, connectionId),
      });
    } catch (error) {
      eventsRefusal(deps, CONFIGURE_SOURCE_ID, error);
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
    addSubscriptionCapability,
    getSourceCapability,
    configureSourceCapability,
    removeSubscriptionCapability,
  ],
};
