/**
 * Changing a chat route, and widening one, as the capability mount serves them
 * (DOR-4978, A1 ruling R6, decided by the architect and Security):
 *
 * | Capability             | Path                                    | Who                          |
 * | ---------------------- | --------------------------------------- | ---------------------------- |
 * | `relay.update_binding` | `PATCH /api/relay/bindings/{id}`        | a person, a key or an agent  |
 * | `relay.widen_binding`  | `POST /api/relay/bindings/widenings`    | a person, confirmed; an agent's ask goes on the owner's card |
 *
 * `relay.create_binding` (`POST /api/relay/bindings`, the `binding_create`
 * tool) is the third door; it lives with the other chat route tools.
 *
 * ## One rule decides what widens
 *
 * `lib/relay/chat-route-widening.ts` compares the stored route with the route
 * after the change, on the server, never by what the caller says. The plain
 * doors (`relay.create_binding`, `relay.update_binding`) take only changes
 * that do not widen; a widening one is refused whole, nothing applied, with a
 * sentence that names {@link WIDEN_PATH}. A move (`agentId`) always goes
 * there too, as the move door always waited for the owner.
 *
 * ## The widening door
 *
 * A person's own (`audience: 'person'`), held for "Confirm it's you" at the
 * front door, with the hold, kind and sheet sentence the hand routes had. A
 * change that does not widen runs at once. The confirm lands only on the route
 * the sheet showed: one changed meanwhile answers `412`. An agent's widening
 * change to a stored route goes on the owner's card instead, as the hand route
 * did (`routes/relay-binding-agent-card.ts`, through the mount's card port);
 * an agent's new route or move is refused, as before.
 *
 * @module services/relay/chat-routes/chat-route-capabilities
 */
import { z } from 'zod';
import {
  AdapterBindingSchema,
  PlatformChatTypeSchema,
  UpdateBindingRequestSchema,
  type CreateBindingRequest,
  type UpdateBindingRequest,
} from '@dorkos/shared/relay-schemas';
import {
  defineCapability,
  sealHeldState,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import {
  chatRouteFingerprint,
  createWidens,
  updateWidens,
} from '../../../lib/relay/chat-route-widening.js';
import {
  createChatRoute,
  moveChatRoute,
  refuseChatRoute,
  updateChatRoute,
  type ChatRouteCaller,
  type ChatRouteChangeRecorder,
  type ChatRouteGuard,
  type ChatRouteManager,
  type ChatRouteWriteDeps,
} from './chat-route-writes.js';
import { WIDEN_PATH } from './chat-route-words.js';

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /**
     * Records an added, changed or moved chat route in the Activity feed, naming who did it.
     * Built at boot where the feed is (`startup/steps/capability-wiring/route-door-deps.ts`).
     */
    recordChatRouteChanged?: ChatRouteChangeRecorder;
  }
}

/**
 * The chat-connection manager: the one the HTTP routes hold, else the one the
 * agent tools were handed. Neither yet: chat routes are still starting.
 *
 * @param deps - The registry's deps.
 */
export function chatRouteManagerOf(deps: CapabilityDeps): ChatRouteManager {
  const manager = deps.relaySetupReadDeps?.adapterManager ?? deps.operatorDeps?.adapterManager;
  if (!manager) refuseChatRoute('RELAY_CHAT_ROUTES_STARTING');
  return manager;
}

/**
 * What a write needs, from the registry's deps.
 *
 * @param deps - The registry's deps.
 */
export function chatRouteWriteDeps(deps: CapabilityDeps): ChatRouteWriteDeps {
  return {
    manager: chatRouteManagerOf(deps),
    ...(deps.recordChatRouteChanged ? { record: deps.recordChatRouteChanged } : {}),
  };
}

/**
 * Who is calling, as the registry verified it.
 *
 * @param context - The handler's context.
 */
export function chatRouteCallerOf(context: CapabilityHandlerContext): ChatRouteCaller {
  return {
    ...(context.identity ? { identity: context.identity } : {}),
    ...(context.agentIdentityPresented ? { agentIdentityPresented: true } : {}),
  };
}

/** The fields a change may name, as `PATCH` sends them. */
const ChangeFields = UpdateBindingRequestSchema.shape;

/** `relay.update_binding`'s input: the route's id, and what to change. */
const UpdateInput = z.object({
  id: z.string().min(1).max(200).describe('The chat route’s id.'),
  ...ChangeFields,
  agentId: z
    .string()
    .min(1)
    .optional()
    .describe(`Moving a route to another agent widens it: send that to ${WIDEN_PATH}.`),
});

/** The change alone, without the route's id. */
function changeOf(
  input: { id?: string; bindingId?: string; agentId?: string } & UpdateBindingRequest
) {
  const {
    id: _id,
    bindingId: _bindingId,
    agentId: _agentId,
    ...change
  } = input as Record<string, unknown>;
  return change as UpdateBindingRequest;
}

/** Whether a body names a move, with nothing else (`MOVE_ALONE` otherwise). */
function moveOf(input: Record<string, unknown>, idKey: 'id' | 'bindingId'): string | undefined {
  if (input.agentId === undefined) return undefined;
  const others = Object.keys(input).filter(
    (key) => key !== idKey && key !== 'agentId' && input[key] !== undefined
  );
  if (others.length > 0) refuseChatRoute('RELAY_CHAT_ROUTE_MOVE_ALONE');
  return input.agentId as string;
}

/**
 * A change that lands only while it still does not widen the route as stored
 * when it writes (Security S5 on DOR-4355 M3): judged on a read, it must not
 * put back something a person took away meanwhile.
 *
 * @param change - The change.
 */
function stillNarrows(change: UpdateBindingRequest): ChatRouteGuard {
  return (current) => updateWidens(current, change).length === 0;
}

/** The `503` and refusals every chat route write documents. */
const WRITE_ERRORS = {
  400: {
    description:
      '`invalid_request`: an unknown connection or agent, a move sent with other changes, ' +
      'a channel with no single chat, or a field only a new route sets, sent for a stored one.',
  },
  403: {
    description: `\`chat_route_widens\`: the change widens the route; send it to ${WIDEN_PATH}.`,
  },
  404: { description: '`not_found`: no chat route has that id.' },
  409: { description: '`chat_already_bound`: another agent answers that chat (with `conflict`).' },
  412: { description: '`precondition_failed`: the route changed since it was read.' },
  503: { description: '`temporarily_unavailable`: chat routes are still starting.' },
} as const;

/** `relay.update_binding`: change a chat route in ways that let no more people reach the agent. */
export const updateChatRouteCapability = defineCapability({
  id: 'relay.update_binding',
  title: 'Change a chat route',
  description:
    'Change a chat route: its name, its chat, its permission mode, whether it may receive, ' +
    'reply or start chats, whether it is on or a room channel. Only changes that let no more ' +
    `people outside reach the agent; a change that does is refused whole, with nothing ` +
    `applied, and goes to ${WIDEN_PATH}.`,
  tier: 'act',
  area: 'connections',
  approvalView: (input) => {
    const { id, ...change } = input as Record<string, unknown>;
    return { route: id, change: JSON.stringify(change) };
  },
  approvalDisplayFields: ['route', 'change'],
  input: UpdateInput,
  output: z.object({ binding: AdapterBindingSchema }),
  httpErrors: WRITE_ERRORS,
  surfaces: { http: { method: 'patch', path: '/api/relay/bindings/{id}' } },
  invoke: async (deps, input, context) => {
    const writes = chatRouteWriteDeps(deps);
    // A move always widens: who answers the chat changes.
    if (moveOf(input, 'id') !== undefined)
      refuseChatRoute('RELAY_CHAT_ROUTE_WIDENS', { widens: ['agentId'] });
    const change = changeOf(input);
    const stored = writes.manager.getBindingStore()?.getById(input.id);
    const widens = stored ? updateWidens(stored, change) : [];
    if (widens.length > 0) refuseChatRoute('RELAY_CHAT_ROUTE_WIDENS', { widens });
    return updateChatRoute(
      writes,
      input.id,
      change,
      chatRouteCallerOf(context),
      stillNarrows(change)
    );
  },
});

/** `relay.widen_binding`'s input: a stored route's id and its change, or a new route. */
const WidenInput = z.object({
  ...ChangeFields,
  bindingId: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('The chat route to change. Leave it out to add a new route.'),
  adapterId: z.string().min(1).optional().describe('A new route’s connection.'),
  agentId: z
    .string()
    .min(1)
    .optional()
    .describe('A new route’s agent, or, sent alone with `bindingId`, the agent to move it to.'),
  platformChatType: PlatformChatTypeSchema.optional(),
});

type WidenInputValue = z.infer<typeof WidenInput>;

/** A new route as the store takes it, from the widening door's input. */
function createRequestOf(input: WidenInputValue): CreateBindingRequest {
  if (input.adapterId === undefined || input.agentId === undefined) {
    refuseChatRoute('RELAY_CHAT_ROUTE_NEEDS_IDS');
  }
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key !== 'bindingId' && value !== undefined && value !== null) fields[key] = value;
  }
  return fields as CreateBindingRequest;
}

/** The stored route a widening names, or the refusal when there is none. */
function storedRoute(deps: CapabilityDeps, id: string) {
  const store = chatRouteManagerOf(deps).getBindingStore();
  if (!store) refuseChatRoute('RELAY_CHAT_ROUTES_STARTING');
  const stored = store.getById(id);
  if (!stored) refuseChatRoute('RELAY_CHAT_ROUTE_NOT_FOUND');
  return stored;
}

/**
 * Refuse a change to a stored route that names a new route's own fields: a
 * route keeps its connection and the chat kind its claim recorded.
 *
 * @param input - The widening door's input, naming a stored route.
 */
function refuseCreateOnlyFields(input: WidenInputValue): void {
  if (input.adapterId !== undefined || input.platformChatType !== undefined) {
    refuseChatRoute('RELAY_CHAT_ROUTE_CREATE_ONLY');
  }
}

/** Whether a widening-door call widens, judged on the server's own state. */
function widensNow(deps: CapabilityDeps, input: WidenInputValue): boolean {
  if (input.bindingId === undefined) {
    return input.adapterId === undefined || createWidens(createRequestOf(input)).length > 0;
  }
  refuseCreateOnlyFields(input);
  // A move always asks; an id that names no route is held so the sheet refuses it.
  if (input.agentId !== undefined) return true;
  const stored = chatRouteManagerOf(deps).getBindingStore()?.getById(input.bindingId);
  return !stored || updateWidens(stored, changeOf(input)).length > 0;
}

/** `relay.widen_binding`: a chat route change that lets more people outside reach the agent. */
export const widenChatRouteCapability = defineCapability({
  id: 'relay.widen_binding',
  title: 'Widen a chat route',
  description:
    'Add a chat route, or change or move one, in a way that lets more people outside reach ' +
    'the agent: a looser permission mode, letting it receive, reply or start chats, turning ' +
    'it on, clearing or changing its chat, a room channel, or another agent. Only the ' +
    'person, after they confirm it’s them at this computer; an agent’s change to a route ' +
    'goes on the owner’s card. A route changed while the sheet is up refuses the confirm.',
  tier: 'act',
  area: null,
  areaNote: 'the person widens a chat route in person; an agent’s ask goes on the owner’s card',
  confirmFirst: {
    bar: 'front-door',
    kind: 'relay.binding',
    subject: 'what a chat connection may do',
    when: (input, deps) => widensNow(deps, input),
    sheet: (deps, input) => {
      if (input.bindingId === undefined) {
        createRequestOf(input);
        return {
          target: 'new-binding',
          reason: 'Let a chat connection do more than a new one does by default.',
          bound: input,
        };
      }
      const moving = moveOf(input, 'bindingId') !== undefined;
      const stored = storedRoute(deps, input.bindingId);
      return {
        target: stored.id,
        reason: moving
          ? 'Point this chat connection at another agent.'
          : 'Let this chat connection do more, or reach more chats.',
        bound: input,
        heldState: chatRouteFingerprint(stored),
      };
    },
  },
  input: WidenInput,
  output: z.object({ binding: AdapterBindingSchema }),
  httpErrors: WRITE_ERRORS,
  surfaces: {
    http: { method: 'post', path: '/api/relay/bindings/widenings', audience: 'person' },
  },
  invoke: async (deps, input, context) => {
    const writes = chatRouteWriteDeps(deps);
    const caller = chatRouteCallerOf(context);
    if (input.bindingId === undefined) {
      return createChatRoute(writes, createRequestOf(input), caller, true);
    }
    refuseCreateOnlyFields(input);
    // Held: the route must be the one the sheet showed. Not held: it must still not widen.
    const held = context.heldState;
    const asShown: ChatRouteGuard | undefined =
      held === undefined
        ? undefined
        : (current) => sealHeldState(chatRouteFingerprint(current)) === held;
    const moveTo = moveOf(input, 'bindingId');
    if (moveTo !== undefined) {
      return moveChatRoute(writes, input.bindingId, moveTo, caller, asShown);
    }
    const change = changeOf(input);
    return updateChatRoute(
      writes,
      input.bindingId,
      change,
      caller,
      asShown ?? stillNarrows(change)
    );
  },
});
