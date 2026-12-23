/**
 * The grants a mini app's approval card shows, echoes and lists as new
 * beside its run access: waking chats (spec `one-wake-and-watchers` §7.3)
 * and the connected apps' events it accepts (§10.3).
 *
 * @module shared/extension-approval/grant-fields
 */
import { z } from 'zod';

/**
 * Wherever a card shows a permission set, echoes it, or lists what is new:
 * `wakes` (`allow.wakes`), `watchTools` (the tools marked `registersWatches`)
 * and `connectionEvents` (each service's declared event types, sorted).
 * Absent: none of them.
 */
export const GrantFields = {
  wakes: z.boolean().optional(),
  watchTools: z.array(z.string()).max(64).optional(),
  connectionEvents: z.record(z.string(), z.array(z.string()).max(16)).optional(),
};

/**
 * Event types by service in one stable order, services A–Z and each list
 * sorted, so the same grant always hashes the same way.
 *
 * @param events - Event types by service.
 */
export function sortedEvents(events: Record<string, string[]>): [string, string[]][] {
  return Object.entries(events)
    .map(([service, types]): [string, string[]] => [service, [...types].sort()])
    .sort(([a], [b]) => a.localeCompare(b));
}
