/**
 * What a person and an agent see of a chat's watches (spec
 * `one-wake-and-watchers` §8): a registration as `wakes.list` answers it, the
 * chat's watches as the `wakes_update` event and the session snapshot carry
 * them, and the fence a watcher's words are read in, so the app can match a
 * wake's message to the fire that sent it.
 *
 * A leaf module (zod only), so the session stream may import it.
 *
 * @module shared/wake-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/** A registration's state (§4.2). */
export const WakeStateSchema = z
  .enum(['active', 'fired', 'expired', 'cancelled', 'ended'])
  .openapi('WakeState');

/** What ended a registration (§4.1). */
export const WakeEndCauseSchema = z
  .enum(['fire', 'deadline', 'agent', 'person', 'app', 'app_removed', 'chat_gone'])
  .openapi('WakeEndCause');

/** One registration, as `wakes.list` answers it (§8.1). Its label and app name are plain text. */
export const WakeRegistrationViewSchema = z
  .object({
    /** The registration's id. */
    id: z.string(),
    /** The chat it wakes, by its own key. */
    sessionId: z.string(),
    /** The mini app that holds it. */
    extensionId: z.string(),
    /** The mini app's name, or its id when it has none. */
    appName: z.string(),
    /** What a person reads: the mini app's words. */
    label: z.string(),
    /** What it watches, as an entity reference, or `null`. */
    watches: z.string().nullable(),
    state: WakeStateSchema,
    endedBy: WakeEndCauseSchema.nullable(),
    /** Its deadline, epoch ms. */
    notAfter: z.number().int(),
    fireCount: z.number().int().nonnegative(),
    /** Its last fire, epoch ms, or `null` before the first. */
    lastFiredAt: z.number().int().nullable(),
    /** ISO 8601. */
    createdAt: z.string(),
    /** ISO 8601, once it ended. */
    endedAt: z.string().nullable(),
  })
  .openapi('WakeRegistrationView');

/** One of {@link WakeRegistrationViewSchema}. */
export type WakeRegistrationView = z.infer<typeof WakeRegistrationViewSchema>;

/** A watch the chat waits on now: the line above the composer (§8.2). */
export const ChatWatchSchema = z.object({
  /** The registration's id, what **Stop waiting** cancels. */
  id: z.string(),
  /** The mini app's name, plain text. */
  appName: z.string(),
  /** What it watches, as a person reads it. Plain text. */
  label: z.string(),
  /** Its deadline, epoch ms. */
  notAfter: z.number().int(),
  /** Whether the mini app is on. Off, nothing can arrive (§5.7). */
  appOn: z.boolean(),
});

/** One of {@link ChatWatchSchema}. */
export type ChatWatch = z.infer<typeof ChatWatchSchema>;

/**
 * A fire the chat has not yet had a turn for: its wake is still being made
 * (no run yet), or its run waits. The app counts the ones whose run is not
 * running (§8.2) and labels a waiting one's queue row (§8.4).
 */
export const PendingWakeSchema = z.object({
  /** The fire's id. */
  fireId: z.string(),
  /** Its run, once the wake made one. */
  runId: z.string().nullable(),
  /** The mini app's name, plain text. */
  appName: z.string(),
});

/** One of {@link PendingWakeSchema}. */
export type PendingWake = z.infer<typeof PendingWakeSchema>;

/** Why a watch ended, where the chat shows a history line for it (§8.2, §8.4). */
export const EndedWatchCauseSchema = z.enum(['deadline', 'person', 'app', 'app_removed']);

/** A watch that ended, for the chat's quiet history line (§8.4). */
export const EndedWatchSchema = z.object({
  /** The registration's id. */
  id: z.string(),
  /** The mini app's name, plain text. */
  appName: z.string(),
  /** What it watched, plain text. */
  label: z.string(),
  endedBy: EndedWatchCauseSchema,
  /** ISO 8601. */
  endedAt: z.string(),
});

/** One of {@link EndedWatchSchema}. */
export type EndedWatch = z.infer<typeof EndedWatchSchema>;

/**
 * A chat's watches, as the `wakes_update` event and the session snapshot
 * carry them: the whole set every time, read from the wake store.
 */
export const ChatWakesSchema = z
  .object({
    /** What the chat waits on now, soonest deadline first. */
    watching: z.array(ChatWatchSchema),
    /** Fires the chat has had no turn for yet, oldest first. */
    pending: z.array(PendingWakeSchema),
    /** Watches that ended with a line to show, oldest first. */
    ended: z.array(EndedWatchSchema),
  })
  .openapi('ChatWakes');

/** One of {@link ChatWakesSchema}. */
export type ChatWakes = z.infer<typeof ChatWakesSchema>;

/** The label on both markers of the fence a watcher's words are read in (§6.3). */
export const WATCHER_WAKE_FENCE_LABEL = 'UNTRUSTED WATCHER WAKE';

/** The fence markers, with the nonce captured. Hex, as `mintFenceNonce` makes it. */
const WAKE_FENCE_PATTERN = new RegExp(
  `--- BEGIN ${WATCHER_WAKE_FENCE_LABEL} ([0-9a-f]{8}) ---[\\s\\S]*?--- END ${WATCHER_WAKE_FENCE_LABEL} \\1 ---`,
  'g'
);

/**
 * The nonces of every complete watcher fence in a message, in order. Only a
 * shape: a nonce means nothing until the server matches it to a fire of the
 * receiving chat (§8.4, as ADR `261009-171114` asks of a chat message).
 *
 * @param content - A user message's raw text.
 */
export function watcherWakeFenceNonces(content: string): string[] {
  const nonces: string[] = [];
  for (const match of content.matchAll(WAKE_FENCE_PATTERN)) {
    if (match[1]) nonces.push(match[1]);
  }
  return nonces;
}
