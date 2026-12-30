/**
 * Split a shell command into its pieces and words, for a reader that must be sure what every
 * word is (`folder-rule-call.ts`). It reads a small part of the shell on purpose: plain words,
 * quotes, and the separators `&&`, `||`, `;`, `|` and a new line. Anything else (an expansion,
 * a redirection other than `2>&1`, a glob, a group, a comment, an open quote) gives `undefined`,
 * which the caller treats as "can't tell".
 *
 * @module services/runtimes/claude-code/tool-gate/folder-rules/plain-shell-pieces
 */

/** Expansions, which mean something inside double quotes too. */
const EXPANDS = /[$`]/;

/** Characters that mean something to the shell anywhere outside quotes. */
const SPECIAL = new Set(['&', '<', '>', '(', ')', '{', '}', '[', ']', '*', '?']);

/** White space the shell keeps as part of a word, though it looks like a gap. */
const ODD_SPACE = /[^\S \t\n]/;

/** Characters that mean something to the shell at the start of a word outside quotes. */
const SPECIAL_FIRST = new Set(['~', '#', '!', '=']);

/** The separators between two commands, the longer spelling first. */
const SEPARATORS = ['&&', '||', ';', '|', '\n'] as const;

/** `2>&1` as a word of its own: it joins two outputs and names no file. */
const JOINS_OUTPUTS = /^2>&1(?=[\s;|]|$)/;

/**
 * The commands in `command`, each as its words with the quotes removed, or `undefined` when any
 * part of it is not plain.
 *
 * @param command - The command line.
 */
export function plainShellPieces(command: string): string[][] | undefined {
  if (EXPANDS.test(command) || ODD_SPACE.test(command)) return undefined;
  const text = command.trim();
  const pieces: string[][] = [[]];
  let word: string | undefined;
  const endWord = () => {
    if (word !== undefined) pieces.at(-1)!.push(word);
    word = undefined;
  };
  for (let at = 0; at < text.length;) {
    const char = text[at]!;
    const separator = SEPARATORS.find((one) => text.startsWith(one, at));
    if (separator !== undefined) {
      endWord();
      pieces.push([]);
      at += separator.length;
    } else if (char === ' ' || char === '\t') {
      endWord();
      at += 1;
    } else if (word === undefined && JOINS_OUTPUTS.test(text.slice(at))) {
      at += '2>&1'.length;
    } else if (char === "'" || char === '"') {
      const quoted = readQuoted(text, at);
      if (quoted === undefined) return undefined;
      word = (word ?? '') + quoted.value;
      at = quoted.end;
    } else if (char === '\\') {
      if (at + 1 >= text.length) return undefined;
      // Before a new line it joins the two lines and adds nothing.
      if (text[at + 1] !== '\n') word = (word ?? '') + text[at + 1]!;
      at += 2;
    } else if (SPECIAL.has(char) || (word === undefined && SPECIAL_FIRST.has(char))) {
      return undefined;
    } else {
      word = (word ?? '') + char;
      at += 1;
    }
  }
  endWord();
  return pieces.every((piece) => piece.length > 0) ? pieces : undefined;
}

/** The quoted text starting at `start`, and where it ends; `undefined` when it never closes. */
function readQuoted(text: string, start: number): { value: string; end: number } | undefined {
  const quote = text[start]!;
  let value = '';
  for (let at = start + 1; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === quote) return { value, end: at + 1 };
    const next = text[at + 1];
    if (quote === '"' && char === '\\' && (next === '"' || next === '\\' || next === '\n')) {
      if (next !== '\n') value += next;
      at += 1;
    } else {
      value += char;
    }
  }
  return undefined;
}
