/**
 * What a stored chat route bridges as, when it is turned into a room channel
 * (DOR-907): read from the raw platform chat type the route recorded. Shared
 * by the chat route writes (`chat-route-writes.ts`) and the claim feed's
 * "Answer in a channel" (`routes/unclaimed-chats.ts`): one rule, not two.
 *
 * @module services/relay/chat-routes/bridge-chat-type
 */
import type { PlatformChatType } from '@dorkos/shared/relay-schemas';

/**
 * The reason a proven broadcast cannot be bridged. User-facing
 * (writing-for-humans): says what this chat is and why it can't become a
 * channel.
 */
const BRIDGE_BROADCAST_REASON =
  "This is a broadcast channel, not a two-way chat, so it can't become a " +
  'channel here: your agent would have no one to reply to, and a broadcast is a one-way ' +
  'feed by design.';

/**
 * The reason a binding whose platform type we never recorded cannot be bridged
 * unless it is a one-to-one chat. Old bindings (created before DOR-907) and
 * bindings made outside the claim flow carry no platform type; we bridge only
 * what we can prove is safe.
 */
const BRIDGE_UNKNOWN_TYPE_REASON =
  'We connected this chat before we started noting whether it is a one-to-one, a group, ' +
  "or a broadcast, so we can't safely turn it into a channel: a broadcast must never be " +
  'bridged, and from here we cannot yet rule that out. Re-connect this chat from a new ' +
  'message and it will carry what it is.';

/** The problem codes {@link bridgeChatTypeForBinding} can refuse with. */
export type BridgeRefusalCode = 'broadcast_not_bridgeable' | 'chat_type_unknown';

/**
 * The platform chat type and subject channel type a bridge needs from a stored
 * binding, or a precise refusal when the binding must not be bridged.
 *
 * The "Bridge to a channel" action fires against a stored binding with no live
 * message in hand. A binding now persists the RAW platform chat type it was
 * created from (`platformChatType`, DOR-907), captured through the claim feed
 * from `platformData.chatType`, so this can tell the cases apart that the
 * subject-level `channelType` folds together (a broadcast `channel` and a
 * `group` both arrive as `channelType: 'group'`):
 *
 * Exported so the claim route's "Answer in a channel" primary action
 * (DOR-882) can resolve the same `chatType`/`channelType` for the freshly
 * created binding it bridges — one resolution rule, not two.
 *
 * - `private` → bridges as a DM (`private`, no subject channel type).
 * - `group`/`supergroup` → bridges as a channel, mention-only-seeded by
 *   `createBridgedRoom` (spec §3.4). Now allowed, where DOR-878 refused it.
 * - `channel` → **refused** as `broadcast_not_bridgeable`: a broadcast is not a
 *   conversation and must never be bridged (spec §3.3, A3.7).
 * - **absent/unknown** (an old binding, or one made outside the claim flow) →
 *   the conservative DM-only rule: only a `channelType` of `dm` (a chat that
 *   cannot be a broadcast) bridges, everything else is refused as
 *   `chat_type_unknown`. We never bridge a non-DM we cannot prove is a group.
 *
 * @param platformChatType - The binding's persisted raw platform chat type, or
 *   `undefined` when it carries none.
 * @param channelType - The binding's subject-level channel type, used only in
 *   the conservative fallback when `platformChatType` is absent.
 * @returns The resolved `chatType`/`channelType` to bridge with, or a `refusal`
 *   reason (the claim card's note) and its problem `code`.
 */
export function bridgeChatTypeForBinding(
  platformChatType: PlatformChatType | undefined,
  channelType: string | null | undefined
):
  | { chatType: PlatformChatType; channelType: 'group' | null }
  | { refusal: string; code: BridgeRefusalCode } {
  switch (platformChatType) {
    case 'private':
      return { chatType: 'private', channelType: null };
    case 'group':
    case 'supergroup':
      return { chatType: platformChatType, channelType: 'group' };
    case 'channel':
      return { refusal: BRIDGE_BROADCAST_REASON, code: 'broadcast_not_bridgeable' };
    default:
      // No persisted platform type: fall back to the DM-only rule DOR-878
      // shipped. A `dm` (or absent) subject channel type is the only stored
      // shape provably not a broadcast; anything else is refused rather than
      // risk bridging a broadcast we cannot rule out.
      if (channelType == null || channelType === 'dm') {
        return { chatType: 'private', channelType: null };
      }
      return { refusal: BRIDGE_UNKNOWN_TYPE_REASON, code: 'chat_type_unknown' };
  }
}
