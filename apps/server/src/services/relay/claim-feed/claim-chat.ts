/**
 * Claiming a chat from the claim feed (connection-scoping spec
 * `specs/connection-scoping/` §Part 3), as the capability the mount serves on
 * `POST /api/relay/unclaimed-chats/{id}/binding` (DOR-4978, once a hand route):
 * `relay.claim_chat`.
 *
 * It creates a binding onto an agent through the SAME uniqueness-checked
 * `BindingStore.create()` path Part 2 uses, so a race against a manually
 * created binding 409s identically. `{ bridge: true }` is the claim card's
 * primary action, "Answer in a channel" (chats-as-channels spec §3.1): the SAME
 * `BridgeLifecycle.bridge()` path the "Bridge to a channel" action (DOR-878)
 * uses, called with the binding this claim just created. Omitted or `false` is
 * "Answer privately", the session-per-chat behaviour.
 *
 * ## Who may, and what waits
 *
 * Any caller the session gate let in, as on the hand route. A claim that starts
 * the route looser than a new route's default waits for the owner to confirm
 * it's them (DOR-4355): `http.stepUp` runs the hand route's own helper
 * (`runFrontDoorWrite`) behind the front-door bar for `what a chat connection may
 * do`, so an agent is refused. So is a program's key, before its level could ask a
 * person (`preflight`): no yes could let it. The hold comes before the chat and the agent are
 * looked up, and they are looked up when the confirmed claim runs.
 *
 * The whole body is one field, `claim` (`http.bodyField`), so nothing in it can name
 * another chat. The handler checks it, not the input schema, because an unknown chat
 * answers `404` whatever the body holds.
 *
 * Composed on every server. While Relay, its chat-connection manager or the
 * claim feed is not running, the path answers the bare `/api` 404, as it did
 * with its hand route unmounted.
 *
 * @module services/relay/claim-feed/claim-chat
 */
import { z } from 'zod';
import {
  ChannelTypeSchema,
  ClaimUnclaimedChatRequestSchema,
  ClaimUnclaimedChatResponseSchema,
  type AdapterBinding,
  type ClaimUnclaimedChatRequest,
  type ClaimUnclaimedChatResponse,
} from '@dorkos/shared/relay-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { RebuiltRefusal } from '../../core/capabilities/declarations/refusal-sentences.js';
import { logger } from '../../../lib/logger.js';
import { CHAT_ROUTE_FIELD_RULES, NEW_CHAT_ROUTE } from '../../../lib/relay/chat-route-widening.js';
import { BindingConflictError, type BindingStore } from '../binding-store.js';
import { refuseRelay } from '../bus-doors/relay-bus-deps.js';
import { roomRefusalSentence, type BridgeLifecycle } from '../chat-bridge/index.js';
import { bridgeChatTypeForBinding } from '../chat-routes/bridge-chat-type.js';
import { chatTakenSentence } from '../chat-routes/chat-taken-sentence.js';
import type { UnclaimedChatStore } from '../unclaimed-chat-store.js';
import { CLAIM_FEED_TOOL_REFUSALS, LOOSER_CLAIM_REFUSAL } from './claim-feed-words.js';

/** What claiming a chat reads and writes: what its hand route held. */
export interface ClaimChatDeps {
  /** The durable claim-feed store. */
  readonly store: Pick<UnclaimedChatStore, 'getById' | 'claim'>;
  /** Where a claim creates the resulting binding. */
  readonly bindingStore: Pick<BindingStore, 'create' | 'getById'>;
  /** Finds an agent's folder, to check the agent exists; absent, no check. */
  readonly meshCore?: { getProjectPath(agentId: string): string | undefined };
  /**
   * The bridge lifecycle coordinator (DOR-878), for "Answer in a channel". Absent, a
   * claim that asks for a channel still claims the chat and says why there is none.
   */
  readonly lifecycle?: Pick<BridgeLifecycle, 'bridge'>;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Claiming a chat on `/api/relay/unclaimed-chats` (DOR-4978), while the claim feed runs. */
    claimChatDeps?: ClaimChatDeps;
  }
}

/** The capability's id, which its log lines name. */
const CLAIM_CHAT = 'relay.claim_chat';

/** The deps, or the `/api` 404 while the claim feed is not running here. */
function claimChatDepsOf(deps: CapabilityDeps): ClaimChatDeps {
  if (!deps.claimChatDeps) refuseRelay('RELAY_OFF');
  return deps.claimChatDeps;
}

/** A refusal from the fixed table (`claim-feed-words.ts`). */
function refuse(code: string, extra: Record<string, unknown> = {}): never {
  throw new CapabilityToolError({
    code,
    error: CLAIM_FEED_TOOL_REFUSALS[code]?.detail ?? code,
    ...extra,
  });
}

/** What a log line says of an unexpected error: its class only, since its words can name a chat. */
function namedError(err: unknown): Record<string, string> {
  return { capability: CLAIM_CHAT, error: err instanceof Error ? err.name : 'unknown' };
}

/**
 * Whether a claim starts its route looser than a new route's default. A body that
 * is not a claim holds nothing: it runs, and is refused.
 *
 * @param body - The claim's body, as sent.
 */
function startsLooser(body: unknown): boolean {
  const mode = ClaimUnclaimedChatRequestSchema.safeParse(body).data?.permissionMode;
  return (
    mode !== undefined && CHAT_ROUTE_FIELD_RULES.permissionMode(NEW_CHAT_ROUTE.permissionMode, mode)
  );
}

/** Create the claimed chat's binding, or refuse as the hand route did. */
async function bindChat(
  { store, bindingStore, meshCore }: ClaimChatDeps,
  id: string,
  body: unknown
) {
  const chat = store.getById(id);
  if (!chat) refuse('UNCLAIMED_CHAT_NOT_WAITING');
  // Thrown as it is: the mount answers a bad input's `400` with its `issues`.
  const claim: ClaimUnclaimedChatRequest = ClaimUnclaimedChatRequestSchema.parse(body);
  if (meshCore && !meshCore.getProjectPath(claim.agentId)) refuse('UNCLAIMED_CHAT_AGENT_UNKNOWN');

  // The unclaimed row's `channelType` is subject-derived (`human-subject.ts`
  // only ever writes `'group'` or leaves it unset), so it always parses as
  // a valid `ChannelType` when present — this is a defensive narrowing, not
  // an expected failure path.
  const channelType = ChannelTypeSchema.safeParse(chat.channelType ?? undefined);

  let binding: AdapterBinding;
  try {
    binding = await bindingStore.create({
      adapterId: chat.adapterId,
      agentId: claim.agentId,
      chatId: chat.chatId,
      ...(channelType.success && { channelType: channelType.data }),
      // Carry the raw platform chat type from the sighting onto the binding,
      // so the "Bridge to a channel" action can later tell a real group from
      // a broadcast without a live probe (DOR-907). Null on the row (an
      // adapter that reported none, or a pre-migration sighting) is simply
      // omitted — the binding then has no platform type, and the bridge
      // action falls back to its conservative DM-only rule.
      ...(chat.platformChatType && { platformChatType: chat.platformChatType }),
      ...(claim.sessionStrategy && { sessionStrategy: claim.sessionStrategy }),
      ...(claim.permissionMode && { permissionMode: claim.permissionMode }),
      ...(claim.label && { label: claim.label }),
    });
  } catch (err) {
    // The exact race the spec calls out: a manually created binding took
    // this chat between the card being shown and the claim being clicked.
    if (err instanceof BindingConflictError) {
      const { adapterId, chatId, agentId, id: bindingId, label } = err.conflict;
      refuse('UNCLAIMED_CHAT_TAKEN', {
        conflict: { adapterId, chatId, bindingId, agentId, label },
      });
    }
    logger.error('[unclaimed-chats] claim failed', namedError(err));
    refuse('UNCLAIMED_CHAT_CLAIM_FAILED');
  }
  store.claim(chat.id, claim.agentId);
  return { chat, claim, binding };
}

/** Claim a chat, and answer it in a channel when the claim asks for one. */
async function claimChat(
  deps: ClaimChatDeps,
  id: string,
  body: unknown
): Promise<ClaimUnclaimedChatResponse> {
  const { chat, claim, binding } = await bindChat(deps, id, body);
  const { bindingStore, meshCore, lifecycle } = deps;

  // "Answer privately" (the default): the claim above IS the whole act.
  if (!claim.bridge) return { binding };

  // "Answer in a channel" (spec §3.1): claim, binding, and bridge in one call. The
  // claim above already stands on its own as "Answer privately", so a bridge failure
  // below degrades to that rather than leaving anything half-built: the binding keeps
  // `bridge: 'off'`, and the reason rides alongside it as `bridgeError` rather than
  // failing the claim.
  if (!lifecycle) {
    return {
      binding,
      bridgeError:
        'Channels are not available on this install, so this chat was answered privately instead.',
    };
  }

  const typed = bridgeChatTypeForBinding(binding.platformChatType, binding.channelType);
  if ('refusal' in typed) return { binding, bridgeError: typed.refusal };

  const agentPath = meshCore?.getProjectPath(claim.agentId);
  if (!agentPath) {
    return { binding, bridgeError: `Agent '${claim.agentId}' not found in mesh registry` };
  }

  try {
    await lifecycle.bridge({
      adapterId: binding.adapterId,
      chatId: chat.chatId,
      bindingId: binding.id,
      agentId: claim.agentId,
      chatType: typed.chatType,
      channelType: typed.channelType,
      // Prefer the sighting's own platform title over the raw chat id: `chat` is this
      // row's own sighting, still in hand here, and it carries `chatTitle` off the
      // adapter's payload whenever the platform gave one — a group's real name rather
      // than its numeric chat id. `createBridgedRoom` sanitizes it at creation, so this
      // is the raw value on purpose.
      title: binding.label || chat.chatTitle || chat.chatId,
      agentPath,
    });
  } catch (err) {
    // A room refusal is a sentence written for a person; anything else is an
    // exception, which goes to the log and never into the answer.
    const refused = roomRefusalSentence(err);
    if (refused !== undefined) return { binding, bridgeError: refused };
    logger.warn('[unclaimed-chats] bridging failed', namedError(err));
    return { binding, bridgeError: 'The chat’s room couldn’t be made. Try again.' };
  }

  // The lifecycle flipped `bridge`/`roomId` on the binding; read it back so
  // the response carries the room the person is about to land in.
  return { binding: bindingStore.getById(binding.id) ?? binding };
}

/** The route that holds the chat, as the handler threw it; nothing else of the refusal is read. */
const TakenSchema = z.object({
  conflict: z.object({
    adapterId: z.string(),
    chatId: z.string().optional(),
    bindingId: z.string(),
    agentId: z.string(),
    label: z.string().optional(),
  }),
});

/** Read the "chat already has a route" refusal back for the mount, in the hand route's words. */
function rebuiltTaken(payload: unknown): RebuiltRefusal | undefined {
  const read = TakenSchema.safeParse(payload);
  if (!read.success) return undefined;
  const { adapterId, chatId, bindingId, agentId, label } = read.data.conflict;
  return {
    status: 409,
    code: 'chat_already_bound',
    detail: chatTakenSentence({ adapterId, chatId, agentId, id: bindingId }),
    extensions: { conflict: { bindingId, agentId, label } },
  };
}

/** `relay.claim_chat`: give a chat with no chat route to an agent. */
const claimChatCapability = defineCapability({
  id: CLAIM_CHAT,
  title: 'Claim a chat for an agent',
  description:
    'Adds a chat route from a waiting chat to an agent, through the same one-chat-one-agent ' +
    'check as any new chat route. `bridge: true` also answers the chat in a channel. A `201` ' +
    'means the claim stands; a channel that could not be made is reported as `bridgeError`. ' +
    'A `permissionMode` looser than a new chat route’s default waits for the owner to confirm ' +
    'it’s them (`428`), and is refused to an API key. An API key needs Full autonomy to claim one.',
  tier: 'act',
  area: null,
  areaNote: 'answering chats a connection heard from with no chat route, as the app does',
  input: z.object({
    id: z.string().describe('The unclaimed chat’s id.'),
    // Loose on purpose: the handler checks it once it has found the chat.
    claim: z.unknown().optional().describe('Which agent answers the chat, and how.'),
  }),
  approvalDisplayFields: ['id', 'claim.agentId', 'claim.permissionMode', 'claim.bridge'],
  httpBody: ClaimUnclaimedChatRequestSchema,
  output: ClaimUnclaimedChatResponseSchema,
  httpErrors: {
    400: { description: '`invalid_request`: a bad body, or an agent that isn’t registered.' },
    404: { description: '`not_found`: that chat isn’t waiting to be claimed.' },
    409: {
      description: '`chat_already_bound`: another chat route took the chat (with `conflict`).',
      rebuilds: { UNCLAIMED_CHAT_TAKEN: rebuiltTaken },
    },
    500: { description: '`internal_error`: the chat could not be claimed.' },
  },
  // Runs before the permission gate, and only refuses: a key whose claim starts looser hears the
  // hold's own refusal, and no card is raised. Every other caller hears it from the hold.
  preflight: async (deps, { claim }, { keyWrites, request }) => {
    claimChatDepsOf(deps);
    if (keyWrites && startsLooser(claim ?? {})) {
      const { elsewhere, notTheOwner } = LOOSER_CLAIM_REFUSAL;
      throw new CapabilityToolError({
        code: 'UNCLAIMED_CHAT_LOOSER',
        error: request?.frontDoorElsewhere ? elsewhere : notTheOwner,
      });
    }
    // It has no connected-app authority to bind, so the gate decides as it would without it.
    return undefined as never;
  },
  stepUpHold: {
    action: 'relay.binding',
    when: ({ claim }, deps) => {
      claimChatDepsOf(deps);
      return startsLooser(claim ?? {});
    },
    statement: (_deps, { id, claim }) => ({
      target: id,
      input: claim ?? {},
      reason: 'Let this chat’s new agent work with more permission.',
    }),
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/relay/unclaimed-chats/{id}/binding',
      success: 201,
      bodyField: 'claim',
      precheck: 'relay-connections',
      stepUp: { kind: 'setting', subject: 'what a chat connection may do' },
    },
  },
  invoke: async (deps, { id, claim }) => {
    const claimDeps = claimChatDepsOf(deps);
    try {
      return await claimChat(claimDeps, id, claim ?? {});
    } catch (err) {
      if (err instanceof CapabilityToolError || err instanceof z.ZodError) throw err;
      logger.error('[unclaimed-chats] claim broke', namedError(err));
      refuse('UNCLAIMED_CHAT_BROKE');
    }
  },
});

/** Claiming a chat, served beside the claim feed by the mount and composed on every server. */
export const claimChatDomain: CapabilityDomain = {
  name: 'relay',
  capabilities: [claimChatCapability],
};
