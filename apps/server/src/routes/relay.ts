/**
 * Sending a message on the Relay bus, and reading its delivery receipt. Claiming a waiting chat
 * stays by hand too (`unclaimed-chats.ts`); everything else under `/api/relay` is a capability the
 * mount serves (`services/relay/bus-doors/`, DOR-4978).
 *
 * @module routes/relay
 */
import { Hono } from 'hono';
import type { AgentSessionStoreLike } from '@dorkos/relay';
import { extractSessionIdFromSubject } from '@dorkos/relay';
import {
  RelaySendMessageRequestSchema,
  reachesServerDestination,
} from '@dorkos/shared/relay-schemas';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';
import type { TraceStore } from '../services/relay/trace-store.js';
import { isServerOnlyPrincipal } from '../services/relay/initiate-consent.js';
import { honoRequestFacts } from '../http/request-facts.js';
import {
  isFromNetwork,
  NETWORK_ACTION_REFUSAL,
} from '../services/core/auth/sessions/network-level.js';
import {
  createReceiptStatusHandler,
  publishRelayMessage,
  type RelayPublishDeps,
} from './relay-delivery-receipts.js';
import {
  outsideAgentSendRefusal,
  outsideReplyRefusal,
  personSenderRefusal,
  relayMessageSender,
  type AgentSubjectLookup,
} from './relay-message-sender.js';
import {
  relayChatPlaceRefusal,
  relayChatReach,
  relayChatUnseated,
  relayNewChatPlace,
  type RelayChatMesh,
} from './relay-chat-place.js';
import { launchRefusalReply } from './session-route-replies.js';

/** What the Relay routes read. */
export interface RelayRouteDeps extends RelayPublishDeps {
  /** Delivery traces, behind the trace reads and a connection's events and chats. */
  traceStore?: TraceStore;
  /**
   * Whether a session is a room's conversation (a channel's or a Direct chat's), so a message
   * can't be published straight into it past the room (DOR-3088, Security's G2).
   */
  isRoomSession: (sessionId: string) => boolean;
  /** The registry's relay address for the agent at a home, so its message goes from it (DOR-5151). */
  agentSubjectOf?: AgentSubjectLookup;
  /** Mesh, read at request time, so an agent's message into a chat meets the chat route's place rule (DOR-5200). */
  chatMesh?: () => RelayChatMesh | undefined;
  /** The relay adapter's conversation map, so the place rule asks of the chat a turn would run in. */
  agentSessions?: () => AgentSessionStoreLike | undefined;
}

/** Why a message addressed to a room's own conversation is refused. */
const ROOM_SESSION_REFUSAL = 'That conversation belongs to a room. Post in the room instead.';

/** Why a message to, or a reply address at, a server-owned destination is refused. */
const RESERVED_SUBJECT_REFUSAL = 'DorkOS keeps that address for itself. Send somewhere else.';

/**
 * The Relay routes that stay by hand, mounted at `/api/relay`: sending a message, and its receipt.
 *
 * @param deps - The bus, and the optional adapter manager, traces and activity feed.
 * @returns The routes.
 */
export function createRelayRoutes(deps: RelayRouteDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  // POST /messages — Send a message
  router.post('/messages', async (c) => {
    const result = RelaySendMessageRequestSchema.safeParse(readJsonBody(c));
    if (!result.success) return validationProblem(c, result.error);

    // This route takes a client-supplied `from`. It must not let an untrusted
    // caller assert a principal the initiate-consent gate trusts as exempt
    // (reply-forwarding, system, inbound adapter echo) — doing so would let a
    // local caller deliver to a bound human channel with `canInitiate` off,
    // bypassing DOR-277. Server-injected principals never travel this route, so
    // rejecting them here is safe. Ordinary principals go on to the sender rule
    // below, which keeps them only for the person, and remain subject to the gate.
    //
    // DOR-871: also rejects `relay.bridge.*`, which the gate evaluates
    // (non-exempt) rather than skips — see `isServerOnlyPrincipal`'s doc for
    // why that principal must still be unassertable here.
    if (isServerOnlyPrincipal(result.data.from)) {
      return problem(c, 'reserved_sender', {
        detail: 'DorkOS keeps that sender for itself. Send as yourself instead.',
      });
    }

    // DOR-3037: a person's sender shapes the turn it starts and runs it at the
    // agent's own level (`isTurnShapingSender` in the relay's agent handler; the
    // other two shaping senders are reserved above). From the network a turn runs at
    // the runtime's default at most, so it is refused there; any other sender
    // is already held to that default.
    if (isFromNetwork(honoRequestFacts(c)) && result.data.from.startsWith('relay.human.')) {
      return problem(c, 'not_from_network', { detail: NETWORK_ACTION_REFUSAL });
    }

    // DOR-2432: nothing on this route is a server publisher — the scheduler,
    // the stop paths and the approval bridges publish in process — and the
    // route cannot tell an agent with a shell from the person at the keyboard,
    // so a server-owned destination or reply address is refused for everyone.
    const refused = [result.data.subject, result.data.replyTo].find(
      (subject): subject is string => subject !== undefined && reachesServerDestination(subject)
    );
    if (refused !== undefined) {
      return problem(c, 'reserved_subject', { detail: RESERVED_SUBJECT_REFUSAL });
    }

    // DOR-5325: a key reaches its own chats only; any other answers as no chat at all.
    const facts = honoRequestFacts(c);
    if (relayChatUnseated(facts, result.data, deps.agentSessions?.())) {
      return problem(c, 'session_not_found', { detail: 'No chat with that id.' });
    }

    // DOR-3088 (G2): a room's conversation takes its turns from the room, which holds what an
    // unproven caller says there. Publishing to its session id straight from here would skip that,
    // so it is refused, as the session relay and an extension's agent-send refuse it.
    const sessionId = extractSessionIdFromSubject(result.data.subject);
    if (sessionId !== null && deps.isRoomSession(sessionId)) {
      return problem(c, 'room_conversation', { detail: ROOM_SESSION_REFUSAL });
    }

    // DOR-5200: a verified agent's message into a chat follows the chat route's place rule.
    const sources = { mesh: deps.chatMesh?.(), agentSessions: deps.agentSessions?.() };
    const reach = await relayChatReach(facts, result.data, sources);
    const placeRefused = await relayChatPlaceRefusal(facts, reach, sources);
    if (placeRefused) return problem(c, 'desk_not_own', { detail: placeRefused, status: 403 });
    // DOR-5151: only the person sends from a person's address.
    const personOnly = personSenderRefusal(facts, result.data.from);
    if (personOnly) return problem(c, 'person_only', personOnly);
    const outsideReply = outsideReplyRefusal(facts, result.data.replyTo);
    if (outsideReply) return problem(c, 'person_only', outsideReply);
    // A program's message to an agent goes through `agent.send`, not here (spec `send-to-an-agent` §12.2).
    const agentSendRefused = outsideAgentSendRefusal(facts, result.data.subject);
    if (agentSendRefused) return problem(c, 'forbidden', agentSendRefused);
    // DOR-5209: a new chat opens where the sessions route would open it, or is refused as there.
    const newChat = await relayNewChatPlace(facts, reach, sources);
    if ('refused' in newChat) return launchRefusalReply(c, newChat.refused);

    // DOR-5151: the server sets the sender, by the chat route's own reading of the caller.
    const sent = relayMessageSender(facts, result.data, deps.agentSubjectOf, newChat.place);
    return publishRelayMessage(c, deps, { ...result.data, ...sent });
  });

  router.get('/messages/:messageId/status', createReceiptStatusHandler(deps.relayCore));

  // An address's inbox and removing its mailbox are capabilities on the mount
  // (`services/relay/bus-doors/relay-address-doors.ts`, DOR-4978).

  // DELETE /dead-letters is `relay.remove_dead_letters` on the capability mount, behind the
  // account-owner bar (`services/relay/bus-doors/relay-dead-letter-removal.ts`, DOR-4978).

  // Every chat connection and chat route path is a capability too (`services/relay/bus-doors/`,
  // `setup-reads/`, `chat-routes/` and `agent-tools/`).

  return router;
}
