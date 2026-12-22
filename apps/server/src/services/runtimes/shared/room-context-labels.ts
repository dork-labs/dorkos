/**
 * The labels the server wrote about one room message, as they render on its line in an agent's
 * room context: a forwarded comment's app and item (DOR-3325) and a hand-off's source (DOR-4065).
 *
 * Split out of `room-context-block.ts`, which holds at its line limit. Both are facts DorkOS
 * recorded, so they sit OUTSIDE the untrusted fence and go through the block's own `label()`
 * sanitizer, passed in so there is still one.
 *
 * @module server/services/runtimes/shared/room-context-labels
 */
import type { RoomContextEntry } from '@dorkos/shared/additional-context';

/** Longest app name or item id a forwarded comment's `[via …]` label shows (DOR-3325). */
const VIA_LABEL_MAX_LENGTH = 200;

/** The longest a hand-off's source label shows: a chat id, a time and one sentence. */
const SHARED_FROM_MAX_LENGTH = 400;

/**
 * The bracketed server labels for one line, or `''` when it has none.
 *
 * The app name is its author's choice, so brackets and colons go: it must not close this label
 * and open words that read as the person's. The item id is held to a charset with no brackets at
 * the route. The hand-off source is a sentence the server wrote from values it chose
 * (`rooms/handoff/source/shared-from.ts`), and goes through `label()` all the same.
 *
 * @param entry - The message.
 * @param label - The block's sanitizer for any string rendered outside the fence.
 */
export function serverLabels(
  entry: Pick<RoomContextEntry, 'via' | 'sharedFrom'>,
  label: (value: string, maxLength?: number) => string
): string {
  const via = entry.via
    ? ` [via the ${label(entry.via.appName.replace(/[[\]:]/g, ' '), VIA_LABEL_MAX_LENGTH)} app, item ${label(entry.via.itemId, VIA_LABEL_MAX_LENGTH)}]`
    : '';
  const shared = entry.sharedFrom ? ` [${label(entry.sharedFrom, SHARED_FROM_MAX_LENGTH)}]` : '';
  return via + shared;
}
