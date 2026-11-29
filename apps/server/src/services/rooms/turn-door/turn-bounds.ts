/**
 * The turn port's caps on a room turn's words (T10a, DOR-5221). The space face
 * refuses a start past them before anything is saved, so a room bounds its
 * turn first, as the launch path bounded it when the room called it itself
 * (`clampSeed` in `session/context-assembler.ts`): cut, and saying it was cut,
 * so the agent never mistakes a fragment for the whole.
 *
 * Two callers reach a cap today: a moved seat's first turn, whose seed is a
 * summary up to the seed cap plus the old chat's tail (`reseat/seat-mover.ts`),
 * and a seat-message batch, which joins its messages without a bound
 * (`handoff/seat-message-prompt.ts`).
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

/**
 * A moved seat's seed, within the port's seed cap.
 *
 * @param seed - The seed, of any length.
 */
export function boundSeed(seed: string): string {
  return cut(seed, SEED_CONTEXT_MAX_LENGTH, SEED_CUT);
}

/**
 * A turn's words, within the port's cap on one message.
 *
 * @param words - The words, of any length.
 */
export function boundWords(words: string): string {
  return cut(words, SESSION_RELAY_MAX_MESSAGE_LENGTH, WORDS_CUT);
}
