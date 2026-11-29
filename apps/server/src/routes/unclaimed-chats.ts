/**
 * Claim-feed routes (connection-scoping spec `specs/connection-scoping/`
 * §Part 3) — list/claim/ignore/block for chats an adapter heard from with no
 * binding to route to.
 *
 * - `GET  /api/relay/unclaimed-chats?status=pending` — list (default `pending`).
 * - `POST /api/relay/unclaimed-chats/:id/binding` — create a binding onto an
 *   agent, through the SAME uniqueness-checked `BindingStore.create()` path
 *   Part 2 uses — a race against a manually created binding 409s identically.
 *   `{ bridge: true }` is the claim card's primary action, "Answer in a
 *   channel" (chats-as-channels spec §3.1, task 2.1): the SAME
 *   `BridgeLifecycle.bridge()` path the "Bridge to a channel" action
 *   (DOR-878) uses, called with the binding this claim just created — there
 *   is no second create path. Omitted or `false` is "Answer privately",
 *   today's session-per-chat behaviour, unchanged.
 * - `POST /api/relay/unclaimed-chats/:id/ignore` — mute (idempotent).
 * - `POST /api/relay/unclaimed-chats/:id/block` — drop future traffic
 *   recordless (idempotent).
 * - `POST /api/relay/unclaimed-chats/:id/leave` — the group-add claim flow's
 *   "Leave" action (DOR-883, spec §12, design-decisions D-3 item 4): calls
 *   the platform's own leave, through the adapter, and writes NO room and NO
 *   binding — a real removal, not a mute. An adapter that cannot leave a chat
 *   (every adapter except Telegram today) surfaces its refusal as a 500 `internal_error`
 *   carrying the platform's reason; the 501 below is the fallback for the case where no
 *   leave capability is wired at all.
 *
 * @module routes/unclaimed-chats
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { SessionStrategySchema, ChannelTypeSchema } from '@dorkos/shared/relay-schemas';
import { PermissionModeSchema } from '@dorkos/shared/schemas';
import { BindingConflictError, type BindingStore } from '../services/relay/binding-store.js';
import type { UnclaimedChatStore } from '../services/relay/unclaimed-chat-store.js';
import type { BridgeLifecycle } from '../services/relay/chat-bridge/index.js';
import { RoomError } from '../services/rooms/room-errors.js';
import { bridgeChatTypeForBinding } from './relay-adapters.js';
import { holdBindingRaise, modeStartsLooser } from './relay-binding-step-up.js';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';
import { readQuery } from '../http/request-query.js';
import { logError, logger } from '../lib/logger.js';

/** Minimal mesh lookup the claim route needs to validate an agent exists. */
export interface UnclaimedChatsMeshLike {
  getProjectPath(agentId: string): string | undefined;
}

/** Constructor dependencies for {@link createUnclaimedChatsRoutes}. */
export interface UnclaimedChatsRouterDeps {
  /** The durable claim-feed store. */
  store: UnclaimedChatStore;
  /** Where `claim` creates the resulting binding. */
  bindingStore: BindingStore;
  /** Optional mesh lookup to validate `agentId` before claiming. */
  meshCore?: UnclaimedChatsMeshLike;
  /**
   * The bridge lifecycle coordinator (DOR-878) — required for the claim
   * card's "Answer in a channel" primary action (spec §3.1, task 2.1). Wired
   * only when the binding subsystem supports bridging. A claim that asks for
   * `bridge: true` with no lifecycle wired still claims the chat (today's
   * "Answer privately" behaviour) and reports that the channel could not be
   * created, rather than failing the claim.
   */
  lifecycle?: BridgeLifecycle;
  /**
   * Leave a chat on its platform — the group-add claim flow's "Leave" action
   * (DOR-883). An install whose adapter cannot leave a chat (every adapter
   * except Telegram today) still lists, claims, ignores, and blocks; only
   * `/leave` itself errors — a per-adapter "cannot leave" refusal surfaces as a
   * 500 `internal_error` with its reason (thrown by AdapterManager.leaveChat), while
   * the `if (!leaveChat)` 501 below covers the case where no leave capability
   * is wired at all.
   *
   * @param adapterId - The adapter instance the chat lives on.
   * @param chatId - The platform chat id to leave.
   */
  leaveChat?: (adapterId: string, chatId: string) => Promise<void>;
}

/** Body for `POST /:id/binding` — the binding fields `claim` cannot derive from the unclaimed row. */
const ClaimRequestSchema = z.object({
  agentId: z.string().min(1),
  sessionStrategy: SessionStrategySchema.optional(),
  permissionMode: PermissionModeSchema.optional(),
  label: z.string().optional(),
  /** See {@link module:routes/unclaimed-chats}'s `POST /:id/binding` doc. */
  bridge: z.boolean().optional(),
});

/**
 * Create the unclaimed-chats routes.
 *
 * @param deps - Injected store + binding store; see {@link UnclaimedChatsRouterDeps}.
 * @returns The routes, to mount at `/api/relay/unclaimed-chats`.
 */
export function createUnclaimedChatsRoutes(deps: UnclaimedChatsRouterDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  const { store, bindingStore, meshCore, lifecycle, leaveChat } = deps;

  router.get('/', (c) => {
    const statusParam = readQuery(c).status;
    const status =
      typeof statusParam === 'string' &&
      ['pending', 'claimed', 'ignored', 'blocked'].includes(statusParam)
        ? (statusParam as 'pending' | 'claimed' | 'ignored' | 'blocked')
        : 'pending';
    return c.json({ chats: store.list(status) });
  });

  const claimChat = async (c: Context<ApiEnv>): Promise<Response> => {
    const chat = store.getById(c.req.param('id') ?? '');
    if (!chat) {
      return problem(c, 'not_found', { detail: 'That chat isn’t waiting to be claimed.' });
    }
    const result = ClaimRequestSchema.safeParse(readJsonBody(c, { emptyAs: {} }));
    if (!result.success) {
      return validationProblem(c, result.error);
    }
    if (meshCore && !meshCore.getProjectPath(result.data.agentId)) {
      return problem(c, 'invalid_request', {
        detail: 'That agent isn’t registered. Pick another.',
      });
    }

    // The unclaimed row's `channelType` is subject-derived (`human-subject.ts`
    // only ever writes `'group'` or leaves it unset), so it always parses as
    // a valid `ChannelType` when present — this is a defensive narrowing, not
    // an expected failure path.
    const channelType = ChannelTypeSchema.safeParse(chat.channelType ?? undefined);

    let binding: Awaited<ReturnType<typeof bindingStore.create>>;
    try {
      binding = await bindingStore.create({
        adapterId: chat.adapterId,
        agentId: result.data.agentId,
        chatId: chat.chatId,
        ...(channelType.success && { channelType: channelType.data }),
        // Carry the raw platform chat type from the sighting onto the binding,
        // so the "Bridge to a channel" action can later tell a real group from
        // a broadcast without a live probe (DOR-907). Null on the row (an
        // adapter that reported none, or a pre-migration sighting) is simply
        // omitted — the binding then has no platform type, and the bridge
        // action falls back to its conservative DM-only rule.
        ...(chat.platformChatType && { platformChatType: chat.platformChatType }),
        ...(result.data.sessionStrategy && { sessionStrategy: result.data.sessionStrategy }),
        ...(result.data.permissionMode && { permissionMode: result.data.permissionMode }),
        ...(result.data.label && { label: result.data.label }),
      });
    } catch (err) {
      // The exact race the spec calls out: a manually created binding took
      // this chat between the card being shown and the claim being clicked.
      if (err instanceof BindingConflictError) {
        return problem(c, 'chat_already_bound', {
          detail: err.message,
          extensions: {
            conflict: {
              bindingId: err.conflict.id,
              agentId: err.conflict.agentId,
              label: err.conflict.label,
            },
          },
        });
      }
      logger.error('[unclaimed-chats] claim failed', logError(err));
      return problem(c, 'internal_error', { detail: 'Couldn’t claim that chat. Try again.' });
    }
    store.claim(chat.id, result.data.agentId);

    // "Answer privately" (the default): the claim above IS the whole act,
    // unchanged from before this task.
    if (!result.data.bridge) {
      return c.json({ binding }, 201);
    }

    // "Answer in a channel" (spec §3.1, task 2.1): claim, binding, and bridge
    // in one call, through the SAME `BridgeLifecycle.bridge()` path task 1.14
    // (DOR-878) already uses — there is no second create path to keep
    // honest. The claim above already stands on its own as "Answer
    // privately", so a bridge failure below degrades to that rather than
    // leaving anything half-built: the binding keeps `bridge: 'off'`, and the
    // reason rides alongside it as `bridgeError` rather than failing the
    // claim (spec §3.1).
    if (!lifecycle) {
      return c.json(
        {
          binding,
          bridgeError:
            'Channels are not available on this install, so this chat was answered privately instead.',
        },
        201
      );
    }

    const typed = bridgeChatTypeForBinding(binding.platformChatType, binding.channelType);
    if ('refusal' in typed) {
      return c.json({ binding, bridgeError: typed.refusal }, 201);
    }

    const agentPath = meshCore?.getProjectPath(result.data.agentId);
    if (!agentPath) {
      return c.json(
        {
          binding,
          bridgeError: `Agent '${result.data.agentId}' not found in mesh registry`,
        },
        201
      );
    }

    try {
      await lifecycle.bridge({
        adapterId: binding.adapterId,
        chatId: chat.chatId,
        bindingId: binding.id,
        agentId: result.data.agentId,
        chatType: typed.chatType,
        channelType: typed.channelType,
        // Prefer the sighting's own platform title over the raw chat id — the
        // only reason the claim route (unlike the PATCH-based "Bridge to a
        // channel" toggle in `relay-adapters.ts`) can afford to: `chat` is
        // this row's own unclaimed-chat sighting, still in hand here, and it
        // carries `chatTitle` off the adapter's payload (`extractChannelName`
        // in `inbound.ts`) whenever the platform gave one — a group's real
        // name rather than its numeric chat id. `createBridgedRoom` sanitizes
        // it at creation (`room-service.ts`'s own doc comment), so this is
        // the raw value on purpose.
        title: binding.label || chat.chatTitle || chat.chatId,
        agentPath,
      });
    } catch (err) {
      // A room refusal is a sentence written for a person; anything else is an
      // exception, which goes to the log and never into the answer.
      if (!(err instanceof RoomError))
        logger.warn('[unclaimed-chats] bridging failed', logError(err));
      const message =
        err instanceof RoomError ? err.message : 'The chat’s room couldn’t be made. Try again.';
      return c.json({ binding, bridgeError: message }, 201);
    }

    // The lifecycle flipped `bridge`/`roomId` on the binding; read it back so
    // the response carries the room the person is about to land in.
    const bridged = bindingStore.getById(binding.id) ?? binding;
    return c.json({ binding: bridged }, 201);
  };
  // A claim that starts the route looser than the default waits for the owner (DOR-4355).
  router.post('/:id/binding', (c) => {
    const claim = ClaimRequestSchema.safeParse(readJsonBody(c, { emptyAs: {} }));
    return holdBindingRaise(
      c,
      modeStartsLooser(claim.data?.permissionMode),
      {
        target: c.req.param('id'),
        input: readJsonBody(c, { emptyAs: {} }),
        reason: 'Let this chat’s new agent work with more permission.',
      },
      () => claimChat(c)
    );
  });

  router.post('/:id/ignore', (c) => {
    const chat = store.getById(c.req.param('id'));
    if (!chat) {
      return problem(c, 'not_found', { detail: 'That chat isn’t waiting to be claimed.' });
    }
    store.ignore(chat.id);
    return c.body(null, 204);
  });

  router.post('/:id/block', (c) => {
    const chat = store.getById(c.req.param('id'));
    if (!chat) {
      return problem(c, 'not_found', { detail: 'That chat isn’t waiting to be claimed.' });
    }
    store.block(chat.id);
    return c.body(null, 204);
  });

  router.post('/:id/leave', async (c) => {
    const chat = store.getById(c.req.param('id'));
    if (!chat) {
      return problem(c, 'not_found', { detail: 'That chat isn’t waiting to be claimed.' });
    }
    if (!leaveChat) {
      return problem(c, 'temporarily_unavailable', {
        status: 501,
        detail: 'This app can’t leave a chat yet.',
      });
    }
    try {
      // The platform call runs BEFORE the row is touched: if it throws, the
      // card stays exactly as it was — visible, still pending — rather than
      // silently hiding a chat the bot never actually left.
      await leaveChat(chat.adapterId, chat.chatId);
    } catch (err) {
      // The platform's own words go to the log, never into the answer: they are
      // an outside service's raw text.
      logger.warn('[unclaimed-chats] leaving a chat failed', logError(err));
      return problem(c, 'internal_error', { detail: 'Couldn’t leave that chat. Try again.' });
    }
    // Leaving is stronger than Block, not a second name for it: the bot is no
    // longer in the chat at all, so nothing further CAN arrive. `block` is the
    // one existing status that already means "stop recording this chat" — no
    // new status is needed to say a platform-level thing the store never has
    // to enforce itself.
    store.block(chat.id);
    return c.body(null, 204);
  });

  return router;
}
