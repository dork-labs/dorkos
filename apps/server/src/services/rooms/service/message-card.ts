/**
 * What an approval card shows for a message that waits for a person's yes, the
 * same for a post, a reply and the agents' own `post_to_room`. Only the person reads the words
 * (`PEOPLE_ONLY_DETAIL` in `approvals/approval-card.ts`): name a new action that uses this there.
 *
 * @module services/rooms/service/message-card
 */
import { APPROVAL_DETAIL_STORED_MAX_LENGTH } from '@dorkos/shared/approval-schemas';

/** The most of a message a card holds, clear of the store's own cut and its redaction markers. */
const SHOWN_MAX = APPROVAL_DETAIL_STORED_MAX_LENGTH - 1_000;

/**
 * Words in full, for a card. Too long for one, they say so first, so nothing is cut unseen.
 *
 * @param text - What the person reads.
 * @param what - What it is, as the notice calls it.
 */
export function shownWhole(text: string, what: string): string {
  if (text.length <= SHOWN_MAX) return text;
  const count = (n: number) => n.toLocaleString('en-US');
  return (
    `This ${what} is too long to show whole. These are its first ${count(SHOWN_MAX)} of ` +
    `${count(text.length)} characters.\n\n${text.slice(0, SHOWN_MAX)}`
  );
}

/** The message in full. */
function wholeMessage(input: unknown): string | undefined {
  const { text } = input as { text?: unknown };
  return typeof text === 'string' ? shownWhole(text, 'message') : undefined;
}

/**
 * The card fields of a room message: the room by its name, how many files, and every word. The
 * words are in the detail alone: agents and the audit log read the sentence the fields make.
 *
 * @param files - The input field that carries the message's files.
 */
export const messageCard = (files: 'attachments' | 'attachmentIds') => ({
  approvalDisplayFields: ['roomId', files],
  approvalSubject: { field: 'roomId', kind: 'room' as const },
  approvalViewDetail: wholeMessage,
});
