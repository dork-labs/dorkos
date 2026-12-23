/**
 * Relay message bus routes — send messages, a delivery receipt, an address's
 * inbox and its removal, removing dead letters, and external adapter management.
 * The message reads, mailboxes, dead-letter reads, metrics and traces are
 * capabilities the mount serves (`services/relay/bus-doors/`, DOR-4978).
 *
 * @module routes/relay
 */
import { Hono } from 'hono';
import type { AgentSessionStoreLike } from '@dorkos/relay';
import { extractSessionIdFromSubject } from '@dorkos/relay';
import {
  RelaySendMessageRequestSchema,
  InboxQuerySchema,
  reachesServerDestination,
} from '@dorkos/shared/relay-schemas';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';
import { readQuery } from '../http/request-query.js';
import type { TraceStore } from '../services/relay/trace-store.js';
import { isServerOnlyPrincipal } from '../services/relay/initiate-consent.js';
import { honoRequestFacts } from '../http/request-facts.js';
import {
  isFromNetwork,
  NETWORK_ACTION_REFUSAL,
} from '../services/core/auth/sessions/network-level.js';
import { createAdapterRoutes } from './relay-adapters.js';
import { createRelayWebhookRoutes } from './relay-webhooks.js';
import { logger } from '../lib/logger.js';
import {
  createReceiptStatusHandler,
  publishRelayMessage,
  type RelayPublishDeps,
} from './relay-delivery-receipts.js';
import {
  personSenderRefusal,
  relayMessageSender,
  type AgentSubjectLookup,
} from './relay-message-sender.js';
import {
  relayChatPlaceRefusal,
  relayChatReach,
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

/** A mailbox address that names no mailbox. */
const ENDPOINT_NOT_FOUND = 'That address has no mailbox.';

/** Why a message to, or a reply address at, a server-owned destination is refused. */
const RESERVED_SUBJECT_REFUSAL = 'DorkOS keeps that address for itself. Send somewhere else.';

/**
 * The Relay routes, mounted at `/api/relay`: sending a message, its receipt, an
 * address's inbox and removal, and removing dead letters, plus the connection
 * routes when an adapter manager is handed over.
 *
 * @param deps - The bus, and the optional adapter manager, traces and activity feed.
 * @returns The routes.
 */
export function createRelayRoutes(deps: RelayRouteDeps): Hono<ApiEnv> {
  const { relayCore, adapterManager } = deps;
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

    // DOR-3088 (G2): a room's conversation takes its turns from the room, which holds what an
    // unproven caller says there. Publishing to its session id straight from here would skip that,
    // so it is refused, as the session relay and an extension's agent-send refuse it.
    const sessionId = extractSessionIdFromSubject(result.data.subject);
    if (sessionId !== null && deps.isRoomSession(sessionId)) {
      return problem(c, 'room_conversation', { detail: ROOM_SESSION_REFUSAL });
    }

    // DOR-5200: a verified agent's message into a chat follows the chat route's place rule.
    const facts = honoRequestFacts(c);
    const sources = { mesh: deps.chatMesh?.(), agentSessions: deps.agentSessions?.() };
    const reach = await relayChatReach(facts, result.data, sources);
    const placeRefused = await relayChatPlaceRefusal(facts, reach, sources);
    if (placeRefused) return problem(c, 'desk_not_own', { detail: placeRefused, status: 403 });
    // DOR-5151: only the person sends from a person's address.
    const personOnly = personSenderRefusal(facts, result.data.from);
    if (personOnly) return problem(c, 'person_only', personOnly);
    // DOR-5209: a new chat opens where the sessions route would open it, or is refused as there.
    const newChat = await relayNewChatPlace(facts, reach, sources);
    if ('refused' in newChat) return launchRefusalReply(c, newChat.refused);

    // DOR-5151: the server sets the sender, by the chat route's own reading of the caller.
    const sent = relayMessageSender(facts, result.data, deps.agentSubjectOf, newChat.place);
    return publishRelayMessage(c, deps, { ...result.data, ...sent });
  });

  router.get('/messages/:messageId/status', createReceiptStatusHandler(relayCore));

  // GET /endpoints/:subject/inbox — Read inbox. The subject takes every
  // remaining segment but the last, as dots and slashes alike may sit in it.
  router.get('/endpoints/:subject{.+}/inbox', async (c) => {
    const result = InboxQuerySchema.safeParse(readQuery(c));
    if (!result.success) return validationProblem(c, result.error);
    try {
      const messages = await relayCore.readInbox(c.req.param('subject'), result.data);
      return c.json(messages);
    } catch (err) {
      if ((err as Error & { code?: string })?.code === 'ENDPOINT_NOT_FOUND') {
        return problem(c, 'not_found', { detail: ENDPOINT_NOT_FOUND });
      }
      logger.error('[relay] GET /endpoints/:subject/inbox failed', { err });
      return problem(c, 'internal_error', { detail: 'Couldn’t read that inbox. Try again.' });
    }
  });

  // DELETE /endpoints/:subject — Unregister endpoint (the subject takes every
  // remaining segment)
  router.delete('/endpoints/:subject{.+}', async (c) => {
    const removed = await relayCore.unregisterEndpoint(c.req.param('subject'));
    if (!removed) return problem(c, 'not_found', { detail: ENDPOINT_NOT_FOUND });
    return c.json({ success: true });
  });

  // DELETE /dead-letters — Remove dead letters matching a source + reason group
  router.delete('/dead-letters', async (c) => {
    const { source, reason } = readJsonBody(c, { emptyAs: {} }) as {
      source: string;
      reason: string;
    };
    if (!source || !reason) {
      return problem(c, 'invalid_request', { detail: 'Send both `source` and `reason`.' });
    }
    const deadLetters = await relayCore.getDeadLetters();
    const toRemove = deadLetters.filter(
      (dl) => (dl.envelope?.from ?? 'unknown') === source && dl.reason === reason
    );
    for (const dl of toRemove) {
      await relayCore.removeDeadLetter(dl.endpointHash, dl.messageId);
    }
    return c.json({ removed: toRemove.length });
  });

  // --- Adapter Management Routes ---
  if (adapterManager) {
    router.route('/', createAdapterRoutes({ adapterManager, activity: deps.activity }));
    router.route('/', createRelayWebhookRoutes(adapterManager));
  }

  return router;
}
