/**
 * The turn port's caps on a room turn's words (T10a, DOR-5221). The space face
 * refuses a start past them before anything is saved, so a room bounds its
 * turn first, as the launch path bounded it when the room called it itself
 * (`clampSeed` in `session/context-assembler.ts`): cut, and saying it was cut,
 * so the agent never mistakes a fragment for the whole.
 *
 * A room turn's words are cut at the port's cap. The one caller that reaches a
 * cap today is a moved seat's first turn, whose seed is a summary of the old
 * chat up to the seed cap followed by DorkOS's own closing instruction
 * (`reseat/seat-mover.ts`: carry on, and whether the old turn already posted).
 * A seed is cut in the middle, so the summary yields and the closing
 * instruction always survives. A seat-message batch is already held under its
 * own limit (`SEAT_MESSAGE_BATCH_MAX`, 100,000 characters,
 * `handoff/seat-message-prompt.ts`), half the port's cap, so it never reaches
 * the cut.
 *
 * @module services/rooms/turn-door/turn-bounds
 */
import { SEED_CONTEXT_MAX_LENGTH } from '@dorkos/shared/schemas';
import { SESSION_RELAY_MAX_MESSAGE_LENGTH } from '@dorkos/shared/session-relay';

/** What a cut seed ends with, as the launch path's own clamp says it. */
const SEED_CUT = '\n\n[…truncated: this background was longer than DorkOS carries.]';

/** What cut words end with. */
const WORDS_CUT = '\n\n[…truncated: this message was longer than DorkOS carries.]';

/** Cut `text` to `max` characters, its note included. */
function cut(text: string, max: number, note: string): string {
  return text.length <= max ? text : text.slice(0, max - note.length) + note;
}

/** The longest closing paragraph a cut seed keeps whole: DorkOS's own instruction. */
const CLOSING_MAX = 2_000;

/**
 * A seed within the port's seed cap. When it is over, its closing paragraph
 * (after the last blank line, DorkOS's own instruction) is kept whole and the
 * text before it yields, cut and saying so.
 *
 * @param seed - The seed, of any length.
 */
export function boundSeed(seed: string): string {
  if (seed.length <= SEED_CONTEXT_MAX_LENGTH) return seed;
  const split = seed.lastIndexOf('\n\n');
  const closing = split === -1 ? '' : seed.slice(split);
  if (closing.length === 0 || closing.length > CLOSING_MAX) {
    return cut(seed, SEED_CONTEXT_MAX_LENGTH, SEED_CUT);
  }
  return cut(seed.slice(0, split), SEED_CONTEXT_MAX_LENGTH - closing.length, SEED_CUT) + closing;
}

/**
 * A turn's words, within the port's cap on one message.
 *
 * @param words - The words, of any length.
 */
export function boundWords(words: string): string {
  return cut(words, SESSION_RELAY_MAX_MESSAGE_LENGTH, WORDS_CUT);
}
