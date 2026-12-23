/**
 * The card's lines for the connected apps' events a mini app accepts (spec
 * `one-wake-and-watchers` §10.3): one line per service, one row per event
 * type in plain words. Split from `permission-lines.ts`, which draws them.
 *
 * @module entities/extension/lib/connection-event-lines
 */
import type { ExtensionPermissionLine } from './permission-lines';

/** Event types by service, as the server records them. */
export type ConnectionEvents = Readonly<Record<string, readonly string[]>>;

/**
 * An event type slug as a person reads it: `pull_request.review_submitted`
 * reads "Pull request review submitted". A slug with no letters stays as it is.
 *
 * @param eventType - The event type as the connected app names it.
 */
function eventTypeWords(eventType: string): string {
  const words = eventType
    .replaceAll(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replaceAll(/[._:-]+/gu, ' ')
    .replaceAll(/\s+/gu, ' ')
    .trim()
    .toLowerCase();
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : eventType;
}

/**
 * One line per service: "Can receive these events from <service>:" with a row
 * per event type, and, on a re-ask, "Now also wants these events from
 * <service>:" for the ones new since the last yes, so no type is listed twice.
 *
 * @param events - The event types it accepts, by service.
 * @param added - The ones new since the last yes, by service.
 */
export function connectionEventLines(
  events: ConnectionEvents | undefined,
  added: ConnectionEvents | undefined
): ExtensionPermissionLine[] {
  const lines: ExtensionPermissionLine[] = [];
  for (const [service, types] of Object.entries(added ?? {})) {
    if (types.length === 0) continue;
    lines.push({
      key: `added-events:${service}`,
      parts: ['Now also wants these events from ', { name: service }, ':'],
      rows: types.map(eventTypeWords),
      tone: 'new',
    });
  }
  for (const [service, types] of Object.entries(events ?? {})) {
    const isNew = added?.[service] ?? [];
    const kept = types.filter((type) => !isNew.includes(type));
    if (kept.length === 0) continue;
    lines.push({
      key: `events:${service}`,
      parts: ['Can receive these events from ', { name: service }, ':'],
      rows: kept.map(eventTypeWords),
      tone: 'plain',
    });
  }
  return lines;
}

/**
 * The event types `now` names that `seen` did not, by service, or `undefined`
 * when there are none: what a stale card's yes did not cover.
 *
 * @param seen - The event types the person was shown.
 * @param now - The event types it declares now.
 */
export function eventsAddedSince(
  seen: ConnectionEvents | undefined,
  now: ConnectionEvents | undefined
): Record<string, string[]> | undefined {
  const entries = Object.entries(now ?? {}).flatMap(([service, types]) => {
    const fresh = types.filter((type) => !(seen?.[service] ?? []).includes(type));
    return fresh.length > 0 ? [[service, fresh] as const] : [];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}
