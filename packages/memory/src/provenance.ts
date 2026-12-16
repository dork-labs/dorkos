/**
 * Rendering for the "where did I learn this" suffix every saved note carries.
 *
 * @module memory/provenance
 */
import {
  MIGRATED_PROVENANCE_PHRASE,
  OUTSIDER_PROVENANCE_PHRASE,
} from '@dorkos/shared/convention-files';
import type { MemoryProvenance } from '@dorkos/shared/memory-provider';

/**
 * Render where a note was learned, as it appears at the end of the note.
 *
 * Two places and no third: a room the note came from, or a one-to-one chat with
 * no room. `(noted in #general, 2026-08-24)` and
 * `(noted in a direct chat, 2026-08-24)`. Either can say the turn had read an
 * outsider's words: `(noted in a direct chat, while reading words DorkOS can't
 * vouch for, 2026-08-24)`. That part is what keeps a stranger's words, carried on
 * by another agent into a direct chat, from passing as the operator's. A note a
 * migration copied in says so instead: `(migrated from Claude Code memory,
 * 2026-10-17)`.
 *
 * **The room label is rendered as given, less what could forge a stamp.** The
 * caller passes what a person would see — `'#general'` with its hash, or a
 * bridged room's own name — and this function decorates nothing. Guessing a `#`
 * onto every label would put one in front of names that are not channels, and
 * stripping one would lose the only thing that makes a channel look like a
 * channel. What it does take out is anything a hostile room title could use to
 * split the stamp or fake its marks: `;` and brackets, line breaks, and the
 * outsider and migration phrases. A label left with nothing renders `a room`.
 *
 * The value comes from the turn's own context, never from the model: a note
 * whose provenance the writer could choose would let a poisoned entry claim it
 * came from somewhere trustworthy.
 *
 * @param provenance - The room (or `null` for a direct chat) and the date.
 */
export function renderProvenanceSuffix(provenance: MemoryProvenance): string {
  // A migrated note was not learned in any room: it was copied in, and the
  // stamp says that rather than inventing a direct chat it never came from.
  if (provenance.migrated === true) return `(${MIGRATED_PROVENANCE_PHRASE}, ${provenance.date})`;
  const where = provenance.room === null ? 'a direct chat' : safeRoomLabel(provenance.room);
  const outsider = provenance.outsider === true ? `, ${OUTSIDER_PROVENANCE_PHRASE}` : '';
  return `(noted in ${where}${outsider}, ${provenance.date})`;
}

/** A phrase as a case-insensitive regex that allows any spaces between words and either apostrophe. */
function phrasePattern(phrase: string): RegExp {
  const words = phrase.split(' ').map((word) => word.replace(/'/g, "['’]"));
  return new RegExp(words.join('\\s+'), 'giu');
}

/** The phrases only DorkOS may put in a stamp. */
const RESERVED_PHRASES = [
  phrasePattern(OUTSIDER_PROVENANCE_PHRASE),
  phrasePattern(MIGRATED_PROVENANCE_PHRASE),
];

/**
 * A room label with nothing that could split a stamp or fake its marks.
 *
 * @param room - The room's label as a person sees it.
 */
function safeRoomLabel(room: string): string {
  let label = room.replace(/[;()（）]/gu, ' ');
  // Again until nothing changes: taking out one copy can join the halves of
  // another around it. Each pass makes the label shorter, so it ends.
  for (let previous = ''; previous !== label;) {
    previous = label;
    for (const phrase of RESERVED_PHRASES) label = label.replace(phrase, ' ');
  }
  label = label.replace(/[\s\u0085]+/gu, ' ').trim();
  return label === '' ? 'a room' : label;
}
