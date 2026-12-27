/**
 * How `dorkos ask` and `dorkos run` write words they did not write themselves,
 * a reply or a caller's name, to a stream.
 *
 * @module commands/ask/plain-text
 */

/** Every control character (C0, DEL and C1) except newline and tab. */
const CONTROL_CHARACTERS = /[^\P{Cc}\n\t]/gu;

/**
 * Text as plain text when the stream is a terminal; exactly as it is when the
 * stream is a file or a pipe. It works one character at a time, so a reply can
 * go through it in pieces.
 *
 * @param text - The words to write.
 * @param stream - Where they go.
 */
export function plainFor(text: string, stream: { isTTY?: boolean }): string {
  return stream.isTTY ? text.replace(CONTROL_CHARACTERS, '') : text;
}
