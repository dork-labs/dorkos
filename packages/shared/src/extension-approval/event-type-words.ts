/**
 * A connected app's event type in plain words, so every place that lists the
 * events a mini app accepts (its approval card, the update card, the dev-link
 * line, the agent's text) says them the same way (spec
 * `one-wake-and-watchers` §10.3).
 *
 * @module shared/extension-approval/event-type-words
 */

/**
 * An event type slug as a person reads it: `pull_request.review_submitted`
 * reads "Pull request review submitted". A slug with no letters stays as it is.
 *
 * @param eventType - The event type as the connected app names it.
 */
export function eventTypeWords(eventType: string): string {
  const words = eventType
    .replaceAll(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replaceAll(/[._:-]+/gu, ' ')
    .replaceAll(/\s+/gu, ' ')
    .trim()
    .toLowerCase();
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : eventType;
}
