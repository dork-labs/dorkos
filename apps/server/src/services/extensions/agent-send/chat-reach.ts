/**
 * Whether a mini app may reach a chat: the one rule a mini app's message
 * (`ctx.agent.send`) and a watch (`ctx.wakes.register`) both meet (spec
 * `one-wake-and-watchers` §4.6), so the two can never drift apart.
 *
 * A chat may be reached only when it is bound, its launch origin is in
 * {@link MESSAGEABLE_ORIGINS} (for a watch, {@link WAKEABLE_ORIGINS}, which
 * adds a scheduled run's chat and an agent's direct chat, O14, plus
 * {@link BEAT_KEPT_ORIGINS}, a beat's chat, whose fires wait for its next
 * tick, §10.4 gap 4), it is not bound to a room, and it does not
 * belong to another mini app (a chat a mini app keeps with an agent, or one in
 * a chain a mini app started). The rule is split by who owns each fact, so the
 * places that see only some facts check exactly their part:
 *
 * - `computerReachRefusal`: whether the chat is bound and its launch
 *   origin. The computer's facts; the computer face's refusal of a watcher's
 *   wake (`watcherWakeRefusal`) answers the same, pinned by a test, except
 *   for a beat's chat: a watch may be registered there, but the computer face
 *   still refuses to wake it, because its fires are kept and never start a turn.
 * - `roomReachRefusal`: whether a room answers for it. Space data; the
 *   wake delivery's room check answers the same, pinned by a test.
 * - `ownerReachRefusal`: whose chat it is. Set when the chat is born and
 *   never changed, so only the whole check, at send and at register, reads it.
 *
 * Pure: callers gather the facts.
 *
 * @module services/extensions/agent-send/chat-reach
 */
import { BEAT_KEPT_ORIGINS, MESSAGEABLE_ORIGINS, WAKEABLE_ORIGINS } from '@dorkos/shared/turn-port';

/** What DorkOS knows about a chat that decides whether a mini app may reach it. */
export interface ChatReachFacts {
  /** Whether a runtime is bound to it. */
  bound: boolean;
  /** How it was started, or `null` when DorkOS can't place it. */
  launchOrigin: string | null;
  /** Whether a room answers for it. */
  roomBound: boolean;
  /** The mini app it belongs to, or `null` when none. */
  owner: string | null;
}

/**
 * Why a mini app may not reach a chat:
 * - `not_found`: no runtime is bound to it;
 * - `not_reachable`: a room answers for it, or its launch origin is not one a
 *   mini app may write into, or it stays on a computer its agent left (`reachOf`);
 * - `other_app`: it belongs to another mini app.
 */
export type ChatReachRefusal = 'not_found' | 'not_reachable' | 'other_app';

/** What a mini app reaches a chat for: a message, or a watch's wake. */
export type ChatReachPurpose = 'send' | 'wake';

/**
 * The computer's part: the chat is bound, and its launch origin is one a mini
 * app may reach for this purpose.
 *
 * @param facts - Whether it is bound, and its launch origin.
 * @param purpose - A message or a wake.
 */
function computerReachRefusal(
  facts: Pick<ChatReachFacts, 'bound' | 'launchOrigin'>,
  purpose: ChatReachPurpose
): 'not_found' | 'not_reachable' | null {
  if (!facts.bound) return 'not_found';
  const origin = facts.launchOrigin;
  if (origin === null) return 'not_reachable';
  if (purpose === 'send') return MESSAGEABLE_ORIGINS.has(origin) ? null : 'not_reachable';
  return WAKEABLE_ORIGINS.has(origin) || BEAT_KEPT_ORIGINS.has(origin) ? null : 'not_reachable';
}

/**
 * The space side's part: no room answers for the chat.
 *
 * @param roomBound - Whether a room answers for it.
 */
function roomReachRefusal(roomBound: boolean): 'not_reachable' | null {
  return roomBound ? 'not_reachable' : null;
}

/**
 * The owner's part: the chat is not another mini app's. A chat started by a
 * mini app (`extension-start`, `extension-message`) must prove it is this
 * one's, so an owner DorkOS can't read counts as another's.
 *
 * @param extensionId - The mini app asking.
 * @param facts - The chat's launch origin and owner.
 */
function ownerReachRefusal(
  extensionId: string,
  facts: Pick<ChatReachFacts, 'launchOrigin' | 'owner'>
): 'other_app' | null {
  const extensionKind =
    facts.launchOrigin === 'extension-start' || facts.launchOrigin === 'extension-message';
  if (facts.owner !== null && facts.owner !== extensionId) return 'other_app';
  if (extensionKind && facts.owner !== extensionId) return 'other_app';
  return null;
}

/**
 * Whether `extensionId` may reach the chat these facts describe: `null` when
 * it may, otherwise why not. Checked in this order, the order a mini app's
 * message has always met them: bound, then room and launch origin, then owner.
 *
 * @param extensionId - The mini app asking.
 * @param facts - What DorkOS knows about the chat.
 * @param purpose - A message (the default) or a watch's wake.
 */
export function mayAppReachChat(
  extensionId: string,
  facts: ChatReachFacts,
  purpose: ChatReachPurpose = 'send'
): ChatReachRefusal | null {
  if (!facts.bound) return 'not_found';
  return (
    roomReachRefusal(facts.roomBound) ??
    computerReachRefusal(facts, purpose) ??
    ownerReachRefusal(extensionId, facts)
  );
}
