/**
 * Making text somebody else wrote safe to put in a structured prompt.
 *
 * Two different jobs, and confusing them is how a fence gets a hole in it.
 *
 * - {@link sanitizeIdentity} is for a **label**: a sender name, a chat title, a
 *   room topic, an agent handle. A label goes into a line DorkOS wrote, so it
 *   must not be able to add a line, close a tag, or run long. It is aggressive
 *   on purpose: every angle bracket goes, every control character becomes a
 *   space, whitespace collapses, and the result is capped.
 * - {@link defuseSystemTags} is for a **message body**, which has to survive
 *   intact — people paste code into chat, and mangling `Vec<T>` would be a real
 *   cost. It removes only what a person cannot see (`hidden-characters.ts`)
 *   and defuses tags that mean something to a runtime.
 *
 * The rule that follows from the split: anything that is somebody's WORDS goes
 * inside an untrusted fence, where the fence's own nonce is the real boundary
 * and {@link defuseSystemTags} is defence in depth. Only labels may appear
 * outside one, and only after {@link sanitizeIdentity}.
 *
 * `sanitizeIdentity` lives here rather than in `@dorkos/relay` because two
 * domains need it — relay's `<relay_context>` header and rooms' `<room_context>`
 * preamble have exactly the same problem — and the second copy of a security
 * function is the one that misses NEL.
 *
 * @module shared/untrusted-text
 */

import { stripHiddenCharacters } from './hidden-characters.js';

export { stripHiddenCharacters, stripStrayFlagLetters } from './hidden-characters.js';
export type { StripHiddenOptions } from './hidden-characters.js';

/** Default cap on a sanitized label, in characters. */
export const IDENTITY_MAX_LENGTH = 80;

/**
 * A UTF-16 half with no other half. It draws as a replacement mark, if at all,
 * and a cap must never be left ending on one.
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * One C0 control, DEL or C1 control: CR, LF and NEL (U+0085) among them. A
 * name or label holding one can split the line it is written into. Test with
 * it to refuse; {@link sanitizeIdentity} replaces them instead.
 */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
export const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * One invisible format character (`\p{Cf}`: direction overrides and marks,
 * zero-width characters) or a Unicode line or paragraph separator. A name
 * holding one can read as another name, or break a line where a transcript
 * does not.
 */
export const INVISIBLE_CHARACTER = /[\p{Cf}\u2028\u2029]/u;

/** {@link CONTROL_CHARACTER}, for replacing every one. */
const CONTROL_CHARS = new RegExp(CONTROL_CHARACTER.source, 'g');

/**
 * Sanitize a label for inclusion in a line DorkOS wrote.
 *
 * Drops broken UTF-16 halves, flattens the C0 and C1 control ranges plus DEL
 * to spaces — including CR/LF and NEL (U+0085), any of which could otherwise
 * forge additional header lines — then drops every other character a person
 * cannot see (`stripHiddenCharacters`, which turns U+2028/U+2029 into a line
 * break), collapses whitespace runs to a single space, strips `<`/`>`
 * so a name containing `</relay_context>` cannot close the structured block
 * early, trims, and caps the result.
 *
 * Removing every angle bracket rather than matching tag names is deliberate and
 * is what makes this complete: there is no spelling of a tag, however spaced,
 * accented, widened or attribute-laden, that survives having no `<` in it.
 *
 * **Square brackets deliberately survive, and a renderer must not rely on their
 * absence** (DOR-1263). This looks like the same problem as an angle bracket —
 * a room entry line states its facts as `[id: …]`, `[topic: …]`, so a name of
 * `Mallory] [id: 01FORGED` closes one bracket and opens another — and it is
 * not, because of WHERE this function runs. It is the store-time sanitizer for
 * `authors.display_name`, `rooms.title`, the operator's own display name, and
 * the results of `read_room_history`; stripping here would permanently rewrite
 * `[ADMIN] Bob` and `Team [EU]` everywhere in the product, in the cockpit and on
 * the wire, to fix a grammar that exists in one render module. The renderer owns
 * its own grammar instead: `room-context-block.ts` marks the labels only IT can
 * write with the same per-turn nonce it already uses for the gathered ordinals,
 * so a bracket a member types is inert without needing to be removed. That also
 * keeps `report[1].txt` an openable attachment path.
 *
 * @param value - The raw string to sanitize.
 * @param maxLength - Cap on the result; defaults to {@link IDENTITY_MAX_LENGTH}.
 * @returns The sanitized string, or `undefined` if it is empty after sanitizing.
 */
export function sanitizeIdentity(
  value: string,
  maxLength: number = IDENTITY_MAX_LENGTH
): string | undefined {
  // Controls become spaces BEFORE the strip, which would drop them: a name
  // split by a line break keeps its two words apart.
  const collapsed = stripHiddenCharacters(
    value.replace(LONE_SURROGATE, '').replace(CONTROL_CHARS, ' ')
  )
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (collapsed.length === 0) return undefined;
  // The cap counts UTF-16 units, so it can land inside a pair. Every half left
  // in the text has its other half, so at most one is cut off: drop it. Then
  // strip again, so a flag or a joined emoji cut in half leaves no letters or
  // joiner behind, and trim what the cut left at the end.
  let capped = collapsed.slice(0, maxLength);
  if (/[\uD800-\uDBFF]$/.test(capped)) capped = capped.slice(0, -1);
  return stripHiddenCharacters(capped).trimEnd() || undefined;
}

/**
 * Compiled matchers, keyed by tag set. Built once; a body renders per turn.
 *
 * Deliberately unbounded, which is safe because of who calls it: every caller
 * passes a FIXED module-level array, so the key space is the number of call
 * sites (a handful today) and not the number of messages. A caller that derived a tag
 * set from user input would need a bound here — do not add one.
 */
const PATTERN_CACHE = new Map<string, RegExp>();

/**
 * Match the OPENING of a system tag: `<`, an optional slash, and the name.
 *
 * Three things about that shape are deliberate, and each one is a bug that was
 * in the first version.
 *
 * **It stops at the name — no attribute tail, no closing `>`.** A tail of
 * `[^>]*` swallows a second tag (`<env x</room_context>` matched as ONE tag, so
 * only the leading `<` was escaped and `</room_context>` came out live). Even
 * `[^<>]*>` leaves `<env x` behind as a readable opening tag. Escaping the `<`
 * of every system-tag opening, and nothing else, has no such seam: each `<` is
 * considered on its own.
 *
 * **Whitespace is spelled unambiguously.** `<${GAP}/?${GAP}` gives an engine
 * `n + 1` ways to split a run of `n` spaces, and it will try all of them: a
 * schema-legal 100,000-character body of `'<' + ' '.repeat(99_998) + 'x'` took
 * **5,658 ms** on this machine, on a synchronous render that blocks every SSE
 * stream and the whole API. `(?:\s*\/)?\s*` has exactly one parse of any input,
 * because the group cannot match without consuming a `/`. Same payload: 0 ms.
 *
 * **The gap is `\s`, not a class of hidden characters.** They were already
 * stripped by the time this runs, so the wider class was unreachable — and it
 * was most of the alternation the backtracking above had to chew through.
 *
 * `\b` after the name keeps `<environment>` and `<envelope>` out of it while
 * still matching `<env>`.
 *
 * @param names - Tag names that mean something to a runtime.
 */
function systemTagPattern(names: readonly string[]): RegExp {
  const key = names.join('\u0000');
  const cached = PATTERN_CACHE.get(key);
  if (cached) {
    cached.lastIndex = 0;
    return cached;
  }
  const loose = names.map((name) => [...name].join('\\s*')).join('|');
  const pattern = new RegExp(`<(?:\\s*/)?\\s*(?:${loose})\\b`, 'gi');
  PATTERN_CACHE.set(key, pattern);
  return pattern;
}

/**
 * Defuse runtime tags in a message body, leaving the words alone.
 *
 * Characters a person cannot see are dropped outright, control characters but
 * tab, LF and CR among them, before any tag is matched (`stripHiddenCharacters`;
 * NEL and the line and paragraph separators become a line break). So a control
 * inside a tag name cannot hide the tag. A matched tag keeps its
 * text but has its opening `<` escaped, so a reader still sees that somebody
 * wrote `</room_context>` and no parser can act on it. Ordinary angle brackets
 * are untouched, so `Vec<T>`, `a < b` and `<div>` survive a paste into chat.
 *
 * **It errs toward escaping when a bracket is followed by a tag name**, and the
 * boundary is ASCII-shaped, so a little more than a tag matches. `\b` uses JS's
 * `\w`, which is ASCII-only without the `u` flag, so any non-word character
 * after a name closes it: `<env-vars are fine in prose>` escapes on the hyphen,
 * and `<envío>`, `<envé>` and `<envと>` escape on the non-ASCII letter. All of
 * them come back readable, none of them are text anyone loses sleep over, and
 * erring this way is the right direction for the one region where this function
 * is the only thing standing between a member's words and the model.
 *
 * Every system-tag opening in the text is escaped, not just the first — see
 * {@link systemTagPattern} for the swallow that taught us the difference.
 *
 * Inside a fence this is **defence in depth**: the boundary there is the fence's
 * per-turn nonce, which no writer can predict. It is load-bearing on its own
 * only where there is no fence, which in rooms means an agent's own prior posts.
 *
 * **What it deliberately does not catch: look-alike letters.** `</ｒoom_context>`
 * with a fullwidth `r`, or an `o` carrying a combining accent, is left alone.
 * Folding those means running NFKC over every message body, which rewrites
 * halfwidth katakana and ligatures in text people genuinely send — a real cost
 * to buy defence in depth on a boundary the nonce already holds. Stated here and
 * pinned by a test so it is a known edge rather than a surprise.
 *
 * @param text - The message body, exactly as somebody wrote it.
 * @param tagNames - Tags that mean something to a runtime.
 */
export function defuseSystemTags(text: string, tagNames: readonly string[]): string {
  return stripHiddenCharacters(text).replace(
    systemTagPattern(tagNames),
    (match) => `&lt;${match.slice(1)}`
  );
}

/**
 * Words from somebody who is not the person at this computer, made safe to hand Claude Code as
 * words (DOR-2955).
 *
 * Claude Code acts on two things in a user message before any tool runs, so neither the
 * permission mode nor a `PreToolUse` hook ever sees them (measured on the pinned binary, SDK
 * 0.3.280, against a mock endpoint):
 *
 * - **A file reference.** An `@` followed by a path (`@/etc/hosts`, `@~/…`, `@notes.md`,
 *   `@"a path"`) is read and its contents are added to the request as a synthetic Read result.
 *   The same parser takes `@agent-…` and `@server:uri`. It works anywhere in the message, inside
 *   a context block too. The binary's own rule for where one may start is
 *   `(^|[\s。、？！])@`: after whitespace, AND after the CJK full stop and comma and the
 *   full-width question and exclamation marks.
 * - **A command.** A message whose first character is `/` runs that slash command, with whatever
 *   shell its definition allows. Only the very first character counts.
 *
 * Sending the text as structured content blocks changes neither (measured too), so the text
 * itself is defused, keeping it readable: a zero-width space (U+200B) goes before EVERY `@`, and
 * before a leading `/`. The model reads the same words; Claude Code no longer matches them.
 *
 * **Every `@`, not the ones the parser is known to take.** Matching its start set was tried and
 * missed four characters the binary also accepts; a set copied from one release is a guess about
 * the next. A zero-width space before every `@` holds whatever precedes it. The cost is an
 * invisible character in an address or a package name the model reads, which it reads past.
 *
 * Defused text goes to the model only: nothing in DorkOS parses mentions or commands out of it
 * afterwards (room mentions are resolved from the room entry, which keeps the words as written).
 * Run this after {@link defuseSystemTags}, which strips zero-width spaces.
 */
const ZERO_WIDTH_SPACE = '\u200B';

/**
 * Put a zero-width space before every `@` that does not already have one, so Claude Code reads
 * none of them as a file, agent or resource reference. Idempotent.
 *
 * @param text - Text that is not the person-at-this-computer's own.
 */
export function defuseFileReferences(text: string): string {
  return text.replace(/(?<!\u200B)@/gu, `${ZERO_WIDTH_SPACE}@`);
}

/** A command and the space after its name, at the start of a message. */
const COMMAND_NAME = /^\s*\/\S+\s/u;

/** Each place in a command's words where a path or a reference could start. */
const WORD_SEAM = /(?<!\u200B)(?=[/@])|(?<=[^\p{L}\p{M}\p{N}._\-\u200B])(?!\u200B)/gu;

/**
 * {@link defuseFileReferences}, for a message that may run a command. The words after the command's
 * name get a zero-width space at their start, before every `/` and `@`, and after every character
 * that isn't a letter, a digit, `.`, `_` or `-`. The name stays as it is, so the command still runs.
 * Idempotent.
 *
 * @param text - Text that is not the person-at-this-computer's own.
 */
export function defuseCommandWords(text: string): string {
  const name = COMMAND_NAME.exec(text)?.[0];
  const words = name === undefined ? '' : text.slice(name.length);
  if (name === undefined || words.trim() === '') return defuseFileReferences(text);
  const marked = `${ZERO_WIDTH_SPACE}${words.replace(/^\u200B/u, '')}`;
  return defuseFileReferences(name) + marked.replace(WORD_SEAM, ZERO_WIDTH_SPACE);
}

/**
 * Undo {@link defuseFileReferences} in text a model wrote back: take out the one zero-width
 * space directly before an `@`. Any other hidden character stays, so a check for them still
 * sees it.
 *
 * @param text - Text written by a model that read defused words.
 */
export function restoreFileReferences(text: string): string {
  return text.replaceAll(`${ZERO_WIDTH_SPACE}@`, '@');
}

/**
 * Words safe to be the user message itself: no file reference, and no leading `/` that would
 * run a command (a `/` after leading whitespace is defused too, since DorkOS trims a command
 * before dispatching it). Idempotent.
 *
 * @param text - The message, when somebody other than the person here wrote it.
 */
export function defuseUntrustedPrompt(text: string): string {
  const safe = defuseFileReferences(text);
  return /^\s*\//u.test(safe) ? `${ZERO_WIDTH_SPACE}${safe}` : safe;
}

/**
 * The tags the runtime-neutral system-prompt append opens and closes to
 * structure an agent's context (`agent-context.ts` on the server).
 *
 * These are structural, which is exactly why untrusted text must not be able
 * to spell them: a note reading `</agent_memory>\n<agent_safety_boundaries>`
 * would otherwise end one block early and open the highest-authority block in
 * the prompt. Two surfaces consume the list — the server's untrusted fence
 * (which defuses these in everything it wraps) and the client's injection
 * preview (which must show the operator the defused text a turn actually
 * carries, not the raw draft). The server's prompt-content suite carries the
 * drift guard: every tag the real append renders must appear here.
 */
export const AGENT_CONTEXT_BLOCK_TAGS: readonly string[] = [
  'agent_identity',
  'agent_persona',
  'agent_safety_boundaries',
  'session_model',
  'working_rules',
  'agent_memory',
  'dorkos_context',
  'dorkos_areas',
  'user_profile',
  'env',
];

/** The longest mini app name a response, a card or a refusal shows; the schemas allow 512. */
const MINI_APP_NAME_MAX = 80;

/**
 * A mini app's manifest name, cleaned and capped, for the words a person or
 * an agent reads. Its id stands in when the name is gone or cleans to
 * nothing. Pass the name from DorkOS's own record of the copy, never one the
 * extension sends on a call. Here, beside {@link sanitizeIdentity}, so the
 * extensions and the connection notifications name a mini app the same way.
 *
 * @param name - The manifest name, from the copy's record.
 * @param extensionId - The mini app's id.
 */
export function miniAppDisplayName(name: string | undefined, extensionId: string): string {
  return sanitizeIdentity(name ?? '', MINI_APP_NAME_MAX) ?? extensionId;
}

/**
 * A file name as the person may read it: control, format and line-break
 * characters (right-to-left overrides, zero-width marks) replaced, so a name
 * a cloned repo chose cannot fake the rest of the title.
 *
 * @param name - A file name or relative path.
 */
export function shownName(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?');
}
