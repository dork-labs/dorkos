/**
 * Reading the stamp at the end of a note: where it came from, and whether it was
 * saved beside words DorkOS can't vouch for.
 *
 * A stamp is one or more sources inside one pair of brackets at the very end of
 * a note's line. One source is what `renderProvenanceSuffix` writes. Several,
 * joined with `; `, is what a tidy writes when it merges notes, so a merged note
 * keeps every source it came from:
 *
 * `- text (noted in #dorkos, 2026-10-18; noted in a direct chat, 2026-10-21)`
 *
 * @module memory/stamps
 */
import {
  MIGRATED_PROVENANCE_PHRASE,
  OUTSIDER_PROVENANCE_PHRASE,
} from '@dorkos/shared/convention-files';

/** One source inside a stamp, anchored: `noted in …, YYYY-MM-DD` or a migration. */
const SOURCE = new RegExp(
  `^(?:noted in \\S.*|${MIGRATED_PROVENANCE_PHRASE}), \\d{4}-\\d{2}-\\d{2}$`
);

/** The start of a source: `noted in ` or the migration phrase, as a regex. */
const SOURCE_LEAD = `(?:noted in |${MIGRATED_PROVENANCE_PHRASE.toLowerCase()})`;

/**
 * Text shaped like a stamp, read over {@link normalizeForStampCheck}'s output.
 * Either a source's start right after a bracket, `;` or `,` (spaces allowed
 * between), or one followed within 120 characters by a date. Each part is
 * bounded, so the scan stays linear.
 */
const STAMP_SHAPED = new RegExp(
  `[(\\[;,] ?${SOURCE_LEAD}|${SOURCE_LEAD}.{0,120}\\p{Nd}{4}-\\p{Nd}{2}-\\p{Nd}{2}`,
  'u'
);

/** The outsider phrase, lowercased with a plain apostrophe, as normalized text holds it. */
const OUTSIDER_NORMALIZED = OUTSIDER_PROVENANCE_PHRASE.toLowerCase();

/** Characters that show nothing: a stamp split by one still reads as a stamp. */
const INVISIBLE = /[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069]/gu;

/** Apostrophe look-alikes NFKC leaves alone. */
const APOSTROPHES = /[‘’‛ʼʹ′`´]/gu;

/** Dash look-alikes NFKC leaves alone, so a date written with them still reads as one. */
const DASHES = /[‐‑‒–—―−﹘]/gu;

/** A note's line, split into its words and its stamp. */
export interface ParsedNote {
  /** The note's own words, without the `- ` bullet or the stamp. */
  body: string;
  /** Each source in the stamp, in order, without brackets. Empty when unstamped. */
  sources: string[];
  /** Whether any source says it was saved beside words DorkOS can't vouch for. */
  outsider: boolean;
  /**
   * Whether EVERY source says so. A marked turn may change only such a note
   * (DOR-5634): one clean source in a joined stamp keeps the note held.
   */
  allOutsider: boolean;
}

/**
 * Split one bulleted note into its words and its stamp.
 *
 * The stamp is the LAST bracketed group on the line whose every `; `-separated
 * part is a source. A bracket inside the note's own words is left in the body.
 * Returns `null` for a line that is not a `- ` bullet.
 *
 * @param line - One line of a memory or notes file.
 */
export function parseNoteLine(line: string): ParsedNote | null {
  if (!line.startsWith('- ')) return null;
  const text = line.slice(2).trimEnd();
  if (text.endsWith(')')) {
    let open = text.lastIndexOf(' (');
    while (open !== -1) {
      const sources = text.slice(open + 2, -1).split('; ');
      if (sources.every((source) => SOURCE.test(source))) {
        return {
          body: text.slice(0, open).trimEnd(),
          sources,
          outsider: sources.some((source) => source.includes(OUTSIDER_PROVENANCE_PHRASE)),
          allOutsider: sources.every((source) => source.includes(OUTSIDER_PROVENANCE_PHRASE)),
        };
      }
      open = open === 0 ? -1 : text.lastIndexOf(' (', open - 1);
    }
  }
  return { body: text, sources: [], outsider: false, allOutsider: false };
}

/**
 * Whether one string is a single stamp source, as {@link parseNoteLine} returns them.
 *
 * @param source - One source, without brackets.
 */
export function isStampSource(source: string): boolean {
  // `.` in SOURCE already stops at every line end but NEL.
  const nel = String.fromCharCode(0x85);
  return (
    !source.includes('; ') && !/[()]/.test(source) && !source.includes(nel) && SOURCE.test(source)
  );
}

/**
 * Render a stamp from its sources: `(a; b)`, each source once, in order.
 *
 * @param sources - The sources, as {@link parseNoteLine} returns them.
 */
export function renderStamp(sources: readonly string[]): string {
  return `(${[...new Set(sources)].join('; ')})`;
}

/**
 * Fold text to the one shape {@link looksLikeStamp} reads: NFKC (so a
 * full-width `（` is a `(`), invisible characters out, every run of any Unicode
 * space or line break one ASCII space, apostrophe and dash look-alikes plain,
 * and lower case. What a reader sees as a stamp, this reads as one.
 *
 * @param text - Any text.
 */
export function normalizeForStampCheck(text: string): string {
  return text
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .replace(/[\s\u0085]+/gu, ' ')
    .replace(APOSTROPHES, "'")
    .replace(DASHES, '-')
    .toLowerCase();
}

/**
 * Whether text carries something shaped like a stamp (DOR-4309).
 *
 * Read after {@link normalizeForStampCheck}, so a capital letter, a no-break
 * space or a full-width bracket cannot pass a stamp off as "not quite one".
 * Ordinary prose that only uses the words ("as noted in the ADR") passes.
 *
 * @param text - A note's words, as a caller wants to save them.
 */
export function looksLikeStamp(text: string): boolean {
  const normalized = normalizeForStampCheck(text);
  return STAMP_SHAPED.test(normalized) || normalized.includes(OUTSIDER_NORMALIZED);
}

/**
 * Whether `next` is `previous` with characters only taken out, and at least one
 * taken out: what a turn that read outside words may do to a note (DOR-5634).
 *
 * @param previous - The text being replaced.
 * @param next - What replaces it.
 */
export function isDeletionOnly(previous: string, next: string): boolean {
  if (next.length >= previous.length) return false;
  let at = 0;
  for (let i = 0; i < previous.length && at < next.length; i += 1) {
    if (next[at] === previous[i]) at += 1;
  }
  return at === next.length;
}
