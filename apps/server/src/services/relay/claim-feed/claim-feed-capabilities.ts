/**
 * The claim feed's list and its three quiet answers as capabilities the mount
 * serves on `/api/relay/unclaimed-chats` (connection-scoping spec §Part 3,
 * DOR-4978): chats a connection heard from with no chat route, and Ignore,
 * Block and Leave.
 *
 * | Capability                   | Path                                            |
 * | ---------------------------- | ----------------------------------------------- |
 * | `relay.list_unclaimed_chats` | `GET /api/relay/unclaimed-chats`                |
 * | `relay.ignore_unclaimed_chat` | `POST /api/relay/unclaimed-chats/{id}/ignore`  |
 * | `relay.block_unclaimed_chat` | `POST /api/relay/unclaimed-chats/{id}/block`    |
 * | `relay.leave_unclaimed_chat` | `POST /api/relay/unclaimed-chats/{id}/leave`    |
 *
 * Claiming a chat (`POST .../{id}/binding`) is `relay.claim_chat`, in
 * `claim-chat.ts`: a claim that starts the route looser than the default waits
 * for the owner, and only for that input.
 *
 * ## Who may: the hand routes' readers and writers
 *
 * None of the hand routes asked who was calling, so none is person-only and
 * none has a permission area: an agent or a key reaches them as before, now
 * also through `dorkos call`, and gets no MCP tool for them. A network sign-in
 * answered the three writes on purpose, so each declares `handler-rules` with
 * no rule of its own (`http/hand-routes/network-reach.baseline.json`), and reads
 * the list as before.
 *
 * The list keeps its hand route's answer for a status it does not know: the
 * pending chats, not a refusal. Composed only where the hand routes were
 * mounted: with Relay on and the claim feed's store up.
 *
 * @module services/relay/claim-feed/claim-feed-capabilities
 */
import { z } from 'zod';
import { UnclaimedChatListResponseSchema } from '@dorkos/shared/relay-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { logError, logger } from '../../../lib/logger.js';
import type { UnclaimedChatStore } from '../unclaimed-chat-store.js';
import type { ClaimChatDeps } from './claim-chat.js';
import { CLAIM_FEED_SENTENCES } from './claim-feed-words.js';

/** What the claim feed's doors read: the store and the leave the hand routes held. */
interface ClaimFeedDeps {
  /** The durable claim-feed store. */
  readonly store: Pick<UnclaimedChatStore, 'list' | 'getById' | 'ignore' | 'block'>;
  /** Leave a chat on its platform, when a leave is wired. */
  readonly leaveChat?: (adapterId: string, chatId: string) => Promise<void>;
}

/**
 * What startup hands over for the claim feed: the list's and its quiet answers'
 * deps, and the claim's.
 */
export type ClaimFeedRouteDeps = ClaimFeedDeps & ClaimChatDeps;

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The claim feed on `/api/relay/unclaimed-chats` (DOR-4978), while its store runs. */
    claimFeedDeps?: ClaimFeedDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function claimFeedDepsOf(deps: CapabilityDeps): ClaimFeedDeps {
  if (!deps.claimFeedDeps) throw new Error('The claim feed is unavailable.');
  return deps.claimFeedDeps;
}

/**
 * The claim feed's deps and the claim's, only where their hand routes were
 * mounted: with Relay on and the store up. Elsewhere, none.
 *
 * @param relayOn - Whether Relay's routes are mounted.
 * @param feed - The claim-feed route deps, when its store came up.
 */
export function claimFeedDepsFrom(
  relayOn: boolean,
  feed: ClaimFeedRouteDeps | undefined
): Pick<CapabilityDeps, 'claimFeedDeps' | 'claimChatDeps'> {
  if (!relayOn || !feed) return {};
  const { store, leaveChat, bindingStore, meshCore, lifecycle } = feed;
  return {
    claimFeedDeps: { store, ...(leaveChat && { leaveChat }) },
    claimChatDeps: {
      store,
      bindingStore,
      ...(meshCore && { meshCore }),
      ...(lifecycle && { lifecycle }),
    },
  };
}

/** A refusal from the fixed table (`claim-feed-words.ts`). */
function refuse(code: string, error: string): never {
  throw new CapabilityToolError({ code, error });
}

/** The chat waiting to be claimed, or the hand route's `404`. */
function waitingChat(deps: CapabilityDeps, id: string) {
  const chat = claimFeedDepsOf(deps).store.getById(id);
  if (!chat) refuse('UNCLAIMED_CHAT_NOT_WAITING', CLAIM_FEED_SENTENCES.notWaiting);
  return chat;
}

/** The statuses the list filters by; anything else reads the pending chats, as before. */
const STATUSES = ['pending', 'claimed', 'ignored', 'blocked'] as const;

/** Why these need no permission area. */
const AREA_NOTE = 'answering chats a connection heard from with no chat route, as the app does';

/** The chat a path names. */
const ChatId = z.object({ id: z.string().describe('The unclaimed chat’s id.') });

/** The `404` every answer documents. */
const NOT_WAITING = { 404: { description: '`not_found`: that chat isn’t waiting to be claimed.' } };

/** `relay.list_unclaimed_chats`: the chats a connection heard from with no chat route. */
const listUnclaimedChatsCapability = defineCapability({
  id: 'relay.list_unclaimed_chats',
  title: 'List chats with no chat route',
  description:
    'Chats a chat app heard from with no chat route to an agent: the durable, damped record ' +
    'of what used to be a silent drop. Carries only sender identity metadata, never a message ' +
    'body. `status` is `pending` (the default), `claimed`, `ignored` or `blocked`; any other ' +
    'value reads the pending chats.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({
    status: z
      .string()
      .optional()
      .describe('`pending`, `claimed`, `ignored` or `blocked`; anything else reads `pending`.'),
  }),
  output: UnclaimedChatListResponseSchema,
  surfaces: { http: { method: 'get', path: '/api/relay/unclaimed-chats' } },
  invoke: async (deps, { status }) => {
    const known = STATUSES.find((s) => s === status) ?? 'pending';
    // The store's rows are what the schema describes; it types `channelType` loosely.
    const chats = claimFeedDepsOf(deps).store.list(known) as z.infer<
      typeof UnclaimedChatListResponseSchema
    >['chats'];
    return { chats };
  },
});

/** `relay.ignore_unclaimed_chat`: mute a chat; it never comes back to the feed. */
const ignoreUnclaimedChatCapability = defineCapability({
  id: 'relay.ignore_unclaimed_chat',
  title: 'Mute a chat with no chat route',
  description:
    'Future messages still bump its counters, silently: the chat never comes back to the feed. ' +
    'Doing it twice is the same as once.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: ChatId,
  // Nothing: the route answers 204 with no body.
  output: z.unknown(),
  httpErrors: NOT_WAITING,
  surfaces: {
    http: { method: 'post', path: '/api/relay/unclaimed-chats/{id}/ignore', success: 204 },
  },
  network: 'handler-rules',
  invoke: async (deps, { id }) => {
    claimFeedDepsOf(deps).store.ignore(waitingChat(deps, id).id);
  },
});

/** `relay.block_unclaimed_chat`: drop everything a chat sends from now on. */
const blockUnclaimedChatCapability = defineCapability({
  id: 'relay.block_unclaimed_chat',
  title: 'Block a chat with no chat route',
  description:
    'Drops everything this chat sends from now on, with no record. Doing it twice is the same ' +
    'as once.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: ChatId,
  // Nothing: the route answers 204 with no body.
  output: z.unknown(),
  httpErrors: NOT_WAITING,
  surfaces: {
    http: { method: 'post', path: '/api/relay/unclaimed-chats/{id}/block', success: 204 },
  },
  network: 'handler-rules',
  invoke: async (deps, { id }) => {
    claimFeedDepsOf(deps).store.block(waitingChat(deps, id).id);
  },
});

/** `relay.leave_unclaimed_chat`: the bot leaves the chat on its platform. */
const leaveUnclaimedChatCapability = defineCapability({
  id: 'relay.leave_unclaimed_chat',
  title: 'Leave a chat with no chat route',
  description:
    'The bot leaves the chat on its own platform, then the chat is blocked, since nothing more ' +
    'can arrive. No chat route or room is made. `501` when no chat app here can leave a chat; ' +
    'a chat app that cannot leave this one answers `500`, and the chat stays in the feed.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: ChatId,
  // Nothing: the route answers 204 with no body.
  output: z.unknown(),
  httpErrors: NOT_WAITING,
  surfaces: {
    http: { method: 'post', path: '/api/relay/unclaimed-chats/{id}/leave', success: 204 },
  },
  network: 'handler-rules',
  invoke: async (deps, { id }) => {
    const chat = waitingChat(deps, id);
    const { store, leaveChat } = claimFeedDepsOf(deps);
    if (!leaveChat) refuse('UNCLAIMED_CHAT_CANNOT_LEAVE', CLAIM_FEED_SENTENCES.cannotLeave);
    try {
      // The platform call runs before the row is touched: if it throws, the
      // chat stays in the feed exactly as it was.
      await leaveChat(chat.adapterId, chat.chatId);
    } catch (err) {
      // The platform's own words go to the log, never into the answer.
      logger.warn('[unclaimed-chats] leaving a chat failed', logError(err));
      refuse('UNCLAIMED_CHAT_LEAVE_FAILED', CLAIM_FEED_SENTENCES.leaveFailed);
    }
    // Block already means "stop recording this chat"; the bot is gone from it.
    store.block(chat.id);
  },
});

/** The claim feed's doors, served on `/api/relay/unclaimed-chats` by the mount. */
export const claimFeedDomain: CapabilityDomain = {
  name: 'relay',
  assertDeps: claimFeedDepsOf,
  capabilities: [
    listUnclaimedChatsCapability,
    ignoreUnclaimedChatCapability,
    blockUnclaimedChatCapability,
    leaveUnclaimedChatCapability,
  ],
};
