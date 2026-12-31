/**
 * The fixed sentences the chat route writes refuse with, and the refusal table
 * the capability mount answers them from (DOR-4978, A1 ruling R6). The
 * sentences are the hand routes' own, so a caller reads what it read before.
 *
 * Imports nothing but types, so the mount's refusal table can load it.
 *
 * @module services/relay/chat-routes/chat-route-words
 */
import type { ProblemCode } from '@dorkos/shared/problem';

/** Where a widening change goes instead: the one path that asks the owner first. */
export const WIDEN_PATH = 'POST /api/relay/bindings/widenings';

/** The refusal a widening change gets on the plain doors, naming where it goes. */
const WIDENS_SENTENCE = `This lets more people outside reach the agent, so it waits for the owner. Send it to ${WIDEN_PATH}.`;

/** A move sent with other changes. */
const MOVE_ALONE = 'Send agentId on its own to move a chat route, with no other change.';

/** A new route on the widening path needs its connection and agent. */
const CREATE_NEEDS_IDS = 'Send adapterId and agentId to add a chat route.';

/** One refusal: its problem code and its fixed sentence. */
interface ChatRouteRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
  /** The refusal's own fields sent beside the sentence (the route that holds a chat). */
  readonly carries?: readonly string[];
}

/** The chat route writes' tool codes, each with the hand route's problem code and sentence. */
export const CHAT_ROUTE_TOOL_REFUSALS: Readonly<Record<string, ChatRouteRefusal>> = {
  RELAY_CHAT_ROUTE_WIDENS: { code: 'chat_route_widens', detail: WIDENS_SENTENCE },
  RELAY_CHAT_ROUTE_MOVE_ALONE: { code: 'invalid_request', detail: MOVE_ALONE },
  RELAY_CHAT_ROUTE_NEEDS_IDS: { code: 'invalid_request', detail: CREATE_NEEDS_IDS },
  RELAY_CHAT_ROUTE_CREATE_ONLY: {
    code: 'invalid_request',
    detail: 'A chat route keeps its connection and chat kind. Send those only for a new route.',
  },
  RELAY_CHAT_ROUTE_CONNECTION_UNKNOWN: {
    code: 'invalid_request',
    detail: 'That connection doesn’t exist.',
  },
  RELAY_CHAT_ROUTE_AGENT_UNKNOWN: {
    code: 'invalid_request',
    detail: 'That agent isn’t registered here.',
  },
  RELAY_CHAT_ROUTE_NEEDS_ONE_CHAT: {
    code: 'invalid_request',
    detail: 'Pick one chat before turning this route into a channel.',
  },
  RELAY_CHAT_ROUTE_KIND: {
    code: 'invalid_request',
    detail:
      '`channelType` can’t be `channel` or `thread`: no messages arrive as either. Use `group` instead.',
  },
  RELAY_CHAT_ROUTE_DOES_NOT_FIT: {
    code: 'invalid_request',
    detail: 'That change doesn’t fit this chat route. Check it, then try again.',
  },
  RELAY_CHAT_ROUTE_CHANGED: {
    code: 'precondition_failed',
    detail: 'That chat route changed since you looked. Try again.',
  },
  RELAY_CHAT_ROUTE_ADD_FAILED: {
    code: 'internal_error',
    detail: 'Couldn’t add that chat route. Try again.',
  },
  RELAY_CHAT_ROUTE_BRIDGE_FAILED: {
    code: 'internal_error',
    detail: 'Couldn’t turn this chat route into a channel. Try again.',
  },
  // "One chat, one agent": the route that already answers the chat rides along,
  // so the app can offer to move it.
  CHAT_ALREADY_BOUND: {
    code: 'chat_already_bound',
    detail: 'Another agent already answers that chat. Move it, or pick another chat.',
    carries: ['conflict'],
  },
  BROADCAST_NOT_BRIDGEABLE: {
    code: 'broadcast_not_bridgeable',
    detail: 'A broadcast is a one-way feed, so it can’t become a channel.',
  },
  CHAT_TYPE_UNKNOWN: {
    code: 'chat_type_unknown',
    detail: 'Connect this chat again from a new message, then try again.',
  },
};
