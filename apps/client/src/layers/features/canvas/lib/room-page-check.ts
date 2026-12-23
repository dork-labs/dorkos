/**
 * Is a page an agent put on a room's canvas still there? (DOR-5748)
 *
 * A framed 404 draws the server's error document inside the frame, which reads
 * as a broken page rather than a missing one. So before the room's copy is
 * framed, this asks the members-only route for it once, and the view can say
 * which of the two it is.
 *
 * @module features/canvas/lib/room-page-check
 */

/** What the room's copy answered: there, gone, or not reachable at all. */
export type RoomPageState = 'ok' | 'gone' | 'unreachable';

/** Statuses that mean the copy is not on this room's canvas any more. */
const GONE_STATUSES = new Set([404, 410]);

/**
 * Ask the room's route whether the copy is there.
 *
 * @param url - The copy's same-origin address.
 * @param fetchImpl - Injected for tests; defaults to the page's `fetch`.
 * @returns `ok` for any other answer, so a page is only ever held back on a
 *   clear "not here" or no answer at all.
 */
export async function checkRoomPage(
  url: string,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<RoomPageState> {
  try {
    const response = await fetchImpl(url, {
      method: 'HEAD',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    return GONE_STATUSES.has(response.status) ? 'gone' : 'ok';
  } catch {
    return 'unreachable';
  }
}
