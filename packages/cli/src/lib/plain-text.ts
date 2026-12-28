/**
 * How the command line writes words it did not write itself, a reply, a name or
 * the server's own message, to a stream.
 *
 * @module lib/plain-text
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

/**
 * Print one line to stdout, as {@link plainFor} has it.
 *
 * @param line - The line.
 */
export function printLine(line: string): void {
  console.log(plainFor(line, process.stdout));
}

/**
 * Print one line to stderr, as {@link plainFor} has it.
 *
 * @param line - The line.
 */
export function printErrorLine(line: string): void {
  console.error(plainFor(line, process.stderr));
}

/**
 * A value as JSON with every control character escaped. `JSON.stringify` leaves
 * DEL and C1 as they are; escaped, they parse back to the same value.
 *
 * @param value - The value to serialize.
 * @param indent - Spaces per level; one line when left out.
 */
export function jsonText(value: unknown, indent?: number): string {
  return JSON.stringify(value, null, indent).replace(
    CONTROL_CHARACTERS,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}
