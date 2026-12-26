/**
 * JSON laid out the way prettier writes it, without prettier (DOR-3025).
 *
 * An agent can live in somebody's repo, and that repo may check formatting in
 * CI. `JSON.stringify` with two spaces differs from prettier in how it lays out
 * a list: it gives every item its own line, where prettier keeps a list of plain
 * text on one line when it fits.
 *
 * This is for prettier's default settings, and for lists of text or of objects
 * with something in them. Other lists (numbers, mixed, nested) stay as
 * `JSON.stringify` writes them, and no file written through here holds one.
 *
 * @module shared/prettier-json
 */

/** Prettier's default line width. */
const PRINT_WIDTH = 80;

/**
 * A whole emoji, however many characters it is built from: two columns.
 * Built from a string because the compiler's target predates the `v` flag.
 */
const EMOJI = new RegExp('\\p{RGI_Emoji}|\\p{Emoji_Modifier_Base}', 'gv');

/** Marks that sit on the character before them, and controls: no columns. */
const NO_WIDTH = /[\p{Mn}\p{Me}\p{Cc}]/u;

/** East Asian wide and full-width characters: two columns. */
const WIDE =
  /[\u1100-\u115F\u2329\u232A\u2630-\u2637\u268A-\u268F\u2E80-\u303E\u3041-\u3247\u3250-\uA4CF\uA960-\uA97C\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6\u{16FE0}-\u{18DF2}\u{1AFF0}-\u{1B2FB}\u{1D300}-\u{1D376}\u{1F200}-\u{1F265}\u{20000}-\u{3FFFD}]/u;

/** How many columns prettier takes a line to be. */
function columns(line: string): number {
  let width = 0;
  const rest = line.replace(EMOJI, () => {
    width += 2;
    return '';
  });
  for (const character of rest) {
    if (NO_WIDTH.test(character)) continue;
    width += WIDE.test(character) ? 2 : 1;
  }
  return width;
}

/**
 * Write a value as JSON text that passes a prettier check, ending in a newline.
 * Only the layout differs from `JSON.stringify`: the same keys, order and values.
 *
 * @param value - The value to write. Any list in it that holds plain values holds text.
 */
export function stringifyForPrettier(value: unknown): string {
  // A line break inside a text is written `\n`, so an item of text is always
  // one whole line, and only a line that opens a list can end in a bracket.
  const lines = JSON.stringify(value, null, 2).split('\n');
  const out: string[] = [];
  for (let at = 0; at < lines.length; at++) {
    let end = at + 1;
    if (lines[at]!.endsWith('[')) {
      while (lines[end]!.trimStart().startsWith('"')) end++;
    }
    const isTextList = end > at + 1 && lines[end]!.trimStart().startsWith(']');
    if (isTextList) {
      const items = lines.slice(at + 1, end).map((item) => item.trimStart());
      const joined = `${lines[at]}${items.join(' ')}${lines[end]!.trimStart()}`;
      if (columns(joined) <= PRINT_WIDTH) {
        out.push(joined);
        at = end;
        continue;
      }
    }
    out.push(lines[at]!);
  }
  return `${out.join('\n')}\n`;
}
