import type { InteractionPendingEvent } from '@dorkos/shared/interaction-events';
import type { NotificationDTO, StandingPendingEvent } from '@dorkos/shared/notification-schemas';
import { parseEventPayload } from '../event-stream';

/**
 * Reading the event stream's frames down to what the notification pipeline
 * uses, by hand rather than with the shared zod schemas, so the main-process
 * bundle does not have to carry them.
 *
 * @module main/notifications/frames
 */

/**
 * Parse an `interaction_pending` frame's payload, tolerating anything that
 * isn't shaped like one.
 *
 * Shallow on purpose, the same trade `agent-activity.ts` makes for
 * `session_status`: the two fields checked are what this module branches on,
 * and importing `InteractionPendingEventSchema` to validate the rest would
 * pull the interaction contract (and zod-to-openapi with it) into the
 * main-process bundle for a check this module has no use for.
 *
 * @param data - The frame's raw `data:` payload.
 */
export function parseInteractionPending(data: string): InteractionPendingEvent | null {
  return readPendingAsk(parseEventPayload(data));
}

/**
 * The same check on an ask already read out of its frame, as the server's list
 * of waiting asks carries it.
 *
 * @param payload - The ask, or whatever arrived in its place.
 */
export function readPendingAsk(
  payload: Record<string, unknown> | null
): InteractionPendingEvent | null {
  if (typeof payload?.sessionId !== 'string' || typeof payload.cwd !== 'string') return null;
  const interaction = payload.interaction;
  if (typeof interaction !== 'object' || interaction === null) return null;
  const type = (interaction as { type?: unknown }).type;
  const id = (interaction as { id?: unknown }).id;
  if (typeof id !== 'string') return null;
  if (type !== 'approval' && type !== 'question' && type !== 'elicitation') return null;
  // `copy.ts` destructures `.questions` for a question-type interaction; a
  // missing or malformed array there would throw instead of failing closed
  // here, which is what this parser's own "tolerates anything that isn't
  // shaped like one" doc promises.
  if (type === 'question' && !Array.isArray((interaction as { questions?: unknown }).questions)) {
    return null;
  }
  return payload as unknown as InteractionPendingEvent;
}

/**
 * Read the `interactionId` off an `interaction_resolved` payload.
 *
 * @param data - The frame's raw `data:` payload.
 */
export function parseInteractionResolvedId(data: string): string | null {
  const payload = parseEventPayload(data);
  return typeof payload?.interactionId === 'string' ? payload.interactionId : null;
}

/**
 * Parse a `standing_pending` frame down to the fields this module reads.
 *
 * By hand, for the reason {@link parseInteractionPending} gives: validating
 * with `StandingPendingEventSchema` would pull zod (and zod-to-openapi with it)
 * into the main-process bundle for a check on five fields.
 *
 * `tier` is checked against the enum rather than merely for presence, the same
 * way that parser checks an interaction's `type`: it is what `earnsNativeBanner`
 * branches on, and an unrecognised value would fall through to "show it
 * always", which is the wrong direction to fail in for a banner.
 *
 * @param data - The frame's raw `data:` payload.
 */
export function parseStandingPending(data: string): StandingPendingEvent | null {
  const payload = parseEventPayload(data);
  if (!payload) return null;
  const { kind, subjectKey, tier, title, body, deepLink, since, expiresAt } = payload;
  if (typeof kind !== 'string' || typeof subjectKey !== 'string' || subjectKey.length === 0) {
    return null;
  }
  if (tier !== 'blocking' && tier !== 'notable' && tier !== 'quiet') return null;
  if (typeof title !== 'string' || title.length === 0) return null;
  if (typeof deepLink !== 'string' || deepLink.length === 0) return null;
  if (body !== undefined && typeof body !== 'string') return null;
  return {
    kind,
    subjectKey,
    tier,
    title,
    ...(body ? { body } : {}),
    deepLink,
    since: typeof since === 'string' ? since : '',
    // Carried through so the bridge can arm its own retirement timer for a
    // condition that expires without anybody acting. A non-string is dropped
    // rather than passed on — `armStandingExpiry` would `Date.parse` it to
    // `NaN` and skip it anyway, but failing closed here keeps the shape honest.
    ...(typeof expiresAt === 'string' ? { expiresAt } : {}),
  } as StandingPendingEvent;
}

/**
 * Read the `subjectKey` off a `standing_resolved` payload.
 *
 * @param data - The frame's raw `data:` payload.
 */
export function parseStandingResolvedKey(data: string): string | null {
  const payload = parseEventPayload(data);
  const subjectKey = payload?.subjectKey;
  return typeof subjectKey === 'string' && subjectKey.length > 0 ? subjectKey : null;
}

/**
 * Every subject type `notificationDeepLink` has a branch for.
 *
 * Spelled out here rather than imported from `NOTIFICATION_SUBJECT_TYPES`, for
 * the reason {@link parseInteractionPending} gives about the interaction
 * contract: this file deliberately validates by hand so the main-process bundle
 * does not have to carry zod. A member added to the shared enum without a branch
 * in `notificationDeepLink` is a compile error there, so the two cannot silently
 * diverge into a banner that opens nowhere.
 */
const KNOWN_SUBJECT_TYPES = new Set(['session', 'task', 'run', 'room', 'agent', 'system']);

/**
 * Parse a `notification` frame's payload down to the fields this module reads.
 *
 * `subject.type` is checked against the enum, not merely for presence, the same
 * way {@link parseInteractionPending} checks an interaction's `type`: it is what
 * `notificationDeepLink` switches on, and an unrecognised value falls off the end
 * of that switch and yields `undefined` — a banner whose click goes nowhere.
 * Failing closed here means such a frame is ignored instead.
 *
 * @param data - The frame's raw `data:` payload.
 */
export function parseNotificationUpsert(data: string): NotificationDTO | null {
  const payload = parseEventPayload(data);
  const notification = payload?.notification;
  if (typeof notification !== 'object' || notification === null) return null;
  const dto = notification as Record<string, unknown>;
  if (typeof dto.id !== 'string' || typeof dto.tier !== 'string' || typeof dto.title !== 'string') {
    return null;
  }
  const subject = dto.subject;
  if (typeof subject !== 'object' || subject === null) return null;
  const subjectType = (subject as { type?: unknown }).type;
  if (typeof subjectType !== 'string' || !KNOWN_SUBJECT_TYPES.has(subjectType)) return null;
  return notification as unknown as NotificationDTO;
}

/** What a `notification_read` frame's payload says was marked read. */
interface NotificationReadIds {
  ids: string[];
  all: boolean;
}

/**
 * Parse a `notification_read` frame's payload.
 *
 * @param data - The frame's raw `data:` payload.
 */
export function parseNotificationRead(data: string): NotificationReadIds | null {
  const payload = parseEventPayload(data);
  if (!payload) return null;
  const { ids, all } = payload;
  if (!Array.isArray(ids) || typeof all !== 'boolean') return null;
  if (!ids.every((id): id is string => typeof id === 'string')) return null;
  return { ids, all };
}
