/**
 * What an approval card shows as the request, from the tool's own input.
 *
 * One description for every approval surface: the cards in the app draw it, and
 * the Slack and Telegram cards write it as text. Names stay apart from values
 * the whole way, so a value holding `purge: no` on a line of its own can never
 * read as a second argument. Transcripts and receipts keep their short labels.
 *
 * @module shared/approval-request
 */
import { HIDDEN_CHARACTERS } from './hidden-characters.js';

/** What replaces a value that is, or looks like, a secret. */
export const REDACTED_SUMMARY_VALUE = '(hidden)';

/**
 * A run of 32 or more hex characters: the shape of every token DorkOS mints
 * (approval tokens and agent identity tokens are both `randomBytes(16).toString('hex')`)
 * and of any SHA-256 digest.
 *
 * ULIDs (26 chars, Crockford base32) are too short to match, so an approval id
 * still reads plainly on the card.
 *
 * **Deliberately NOT `\b`-anchored.** Word boundaries look like the careful choice
 * and are the opposite: `\b` requires a non-word character before the run, so a
 * token glued to any other word character — `sentry-monitorf3a9…`, or a caller
 * simply padding with letters — never matched the pattern at all. That is a
 * one-character evasion of the whole sweep. Matching anywhere costs only that a
 * 32-character hex substring inside a longer word is also hidden, which is the
 * right trade for something broadcast to every cockpit.
 */
const SECRET_VALUE_PATTERN = /[0-9a-f]{32,}/gi;

/**
 * Replace anything token-shaped in a string.
 *
 * Runs at two points, and both are load-bearing for different reasons:
 *
 * 1. On each caller-supplied value BEFORE it is shortened (`quoteSummaryValue`,
 *    the approvals' `renderRequesterLabel`). This is the one that matters for a value a
 *    caller controls, because a shortened token no longer matches the pattern.
 * 2. Where a summary is STORED (`approval-service.ts`), which catches sentences a
 *    producer composed itself — the marketplace confirmation provider writes its
 *    own, so no producer can skip the sweep entirely.
 *
 * @param text - The raw value or composed summary.
 * @returns The same string with token-shaped runs replaced.
 */
export function redactSecretsInText(text: string): string {
  return text.replace(SECRET_VALUE_PATTERN, REDACTED_SUMMARY_VALUE);
}

/** One argument of a request, by name. */
export interface RequestField {
  /** The argument's name, as the tool spells it. */
  name: string;
  /** Its value: a string as itself, anything else as indented JSON. */
  value: string;
}

/** What a card has to draw for one request. */
export type ApprovalRequestDescription =
  /** The request: what leads it (a command, a site), then every other argument. */
  | { state: 'shown'; lead: RequestField[]; fields: RequestField[] }
  /** Input that is not a JSON object, as it arrived. */
  | { state: 'raw'; text: string }
  /** The runtime received the call, and it takes no input. */
  | { state: 'no-input' }
  /** The card has no request to show. */
  | { state: 'missing' };

/** What {@link describeApprovalRequest} reads. */
export interface ApprovalRequestSource {
  /** The tool the agent asked to run. */
  toolName: string;
  /** The input as the card holds it: JSON text, or other text. */
  input: string;
  /** True when the runtime received the call's arguments. */
  inputComplete?: boolean;
}

/** Shell tools, as each runtime names them. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'Shell', 'bash', 'shell']);

/** Built-in tools that always take input, by lower-case name. */
const NEEDS_INPUT: ReadonlySet<string> = new Set([
  'agent',
  'applypatch',
  'bash',
  'edit',
  'glob',
  'grep',
  'multiedit',
  'notebookedit',
  'permissions',
  'read',
  'shell',
  'task',
  'webfetch',
  'websearch',
  'write',
]);

/** Spaces a person sees as nothing special but that are not the plain one. */
const UNUSUAL_SPACE = '(?! )\\p{Zs}';

/** Control characters, less tab, line feed and carriage return before a line feed. */
const CONTROL = '\\r(?!\\n)|[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F-\\x9F]';

/** The blank Braille cell, which draws as a space. */
const BLANK_GLYPH = '\\u{2800}';

/** Every character a card draws as a mark. */
const MARKED = new RegExp(
  `(?:${HIDDEN_CHARACTERS.source})|${CONTROL}|${UNUSUAL_SPACE}|${BLANK_GLYPH}`,
  'gu'
);

/** Blank lines in a row that become one counted mark. */
const MIN_BLANK_LINES = 3;

/** Spaces or tabs in a row that become one counted mark. */
const MIN_SPACES = 20;

/** Part of a request's text: something to draw as written, or a mark. */
export type RequestTextSegment = { text: string } | { mark: string };

/** A value as text: a string as itself, anything else as indented JSON. */
function valueText(value: unknown): string {
  return typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? 'not set');
}

/** Whether text has anything in it a person would see. */
function hasVisibleText(value: unknown): boolean {
  return typeof value === 'string' && value.replace(MARKED, '').trim() !== '';
}

/** Whether a value is a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Every argument of an object, by name and in full.
 *
 * @param input - The request's arguments.
 * @returns One field per argument, in the order they came.
 */
export function requestFields(input: Record<string, unknown>): RequestField[] {
  return Object.entries(input).map(([name, value]) => ({ name, value: valueText(value) }));
}

/** A shell request: the site and the command lead, and the rest follows. */
function describeShell(input: Record<string, unknown>): ApprovalRequestDescription {
  const { site, command, ...rest } = input;
  const lead: RequestField[] = [
    ...(hasVisibleText(site) ? [{ name: 'Site', value: site as string }] : []),
    ...(hasVisibleText(command) ? [{ name: 'Command', value: command as string }] : []),
  ];
  if (lead.length === 0) return { state: 'missing' };
  // A value that could not lead is still listed, never dropped.
  const unread = {
    ...(site !== undefined && !hasVisibleText(site) ? { site } : {}),
    ...(command !== undefined && !hasVisibleText(command) ? { command } : {}),
  };
  return { state: 'shown', lead, fields: requestFields({ ...unread, ...rest }) };
}

/**
 * Describe a tool request for an approval card.
 *
 * @param source - The tool, its input and whether the input is complete.
 * @returns What to draw. Only `missing` may not be allowed.
 */
export function describeApprovalRequest(source: ApprovalRequestSource): ApprovalRequestDescription {
  const { toolName, input, inputComplete } = source;
  if (!hasVisibleText(input)) return { state: 'missing' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return SHELL_TOOLS.has(toolName) ? { state: 'missing' } : { state: 'raw', text: input };
  }
  if (!isRecord(parsed)) {
    const empty =
      parsed === null || parsed === '' || (Array.isArray(parsed) && parsed.length === 0);
    return empty || SHELL_TOOLS.has(toolName)
      ? { state: 'missing' }
      : { state: 'raw', text: valueText(parsed) };
  }
  if (Object.keys(parsed).length === 0) {
    return inputComplete === true && !NEEDS_INPUT.has(toolName.toLowerCase())
      ? { state: 'no-input' }
      : { state: 'missing' };
  }
  if (SHELL_TOOLS.has(toolName)) return describeShell(parsed);
  // Codex's change list stands empty until the edit is known.
  if (toolName === 'ApplyPatch' && !(Array.isArray(parsed.changes) && parsed.changes.length > 0)) {
    return { state: 'missing' };
  }
  return { state: 'shown', lead: [], fields: requestFields(parsed) };
}

/**
 * Whether a card may offer Allow for a described request.
 *
 * @param description - What {@link describeApprovalRequest} returned.
 */
export function canAllowRequest(description: ApprovalRequestDescription): boolean {
  return description.state !== 'missing';
}

/** `1 blank line`, `38 blank lines`. */
function counted(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`;
}

/** Mark each hidden character in text with no long blank run in it. */
function markCharacters(text: string): RequestTextSegment[] {
  const segments: RequestTextSegment[] = [];
  let from = 0;
  for (const match of text.matchAll(MARKED)) {
    if (match.index > from) segments.push({ text: text.slice(from, match.index) });
    const codePoint = match[0].codePointAt(0) ?? 0;
    segments.push({ mark: `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}` });
    from = match.index + match[0].length;
  }
  if (from < text.length) segments.push({ text: text.slice(from) });
  return segments;
}

/** Long runs of spaces and tabs in one line, counted; the rest marked by character. */
function markLine(line: string): RequestTextSegment[] {
  const segments: RequestTextSegment[] = [];
  let from = 0;
  for (const match of line.matchAll(new RegExp(`[ \\t]{${MIN_SPACES},}`, 'g'))) {
    segments.push(...markCharacters(line.slice(from, match.index)));
    segments.push({ mark: counted(match[0].length, 'space') });
    from = match.index + match[0].length;
  }
  segments.push(...markCharacters(line.slice(from)));
  return segments;
}

/** Whether a line holds nothing but spaces and tabs. Any other character gets its own mark. */
function isBlankLine(line: string): boolean {
  return /^[ \t]*\r?$/.test(line);
}

/**
 * Split a request's text into what is drawn as written and what is drawn as a
 * mark: a hidden character by its code point, and a long blank run by its size.
 *
 * @param text - Any part of a request.
 * @returns The parts, in order.
 */
export function splitRequestText(text: string): RequestTextSegment[] {
  const lines = text.split('\n');
  const segments: RequestTextSegment[] = [];
  for (let at = 0; at < lines.length;) {
    let end = at;
    while (end < lines.length && isBlankLine(lines[end]!)) end += 1;
    if (end - at >= MIN_BLANK_LINES) {
      segments.push({ mark: counted(end - at, 'blank line') });
      at = end;
    } else {
      segments.push(...markLine(lines[at]!));
      at += 1;
    }
    if (at < lines.length) segments.push({ text: '\n' });
  }
  // Neighbouring text reads as one run, so a card draws as few nodes as it can.
  return segments.reduce<RequestTextSegment[]>((joined, segment) => {
    const last = joined.at(-1);
    if (last && 'text' in last && 'text' in segment) last.text += segment.text;
    else joined.push({ ...segment });
    return joined;
  }, []);
}

/** A value on one line, for a surface that can only write text. */
function inlineText(text: string): string {
  return splitRequestText(text)
    .map((segment) =>
      'mark' in segment
        ? `[${segment.mark}]`
        : segment.text.replaceAll('\\', '\\\\').replaceAll('\r', '').replaceAll('\n', '\\n')
    )
    .join('');
}

/**
 * A request as lines of text, for a surface with no elements to draw in. Each
 * argument is one line: a line break inside a value is written `\n`, so a value
 * can never start a line that reads as another argument.
 *
 * @param description - What {@link describeApprovalRequest} returned.
 * @returns The text, or `undefined` when there is no request to show.
 */
export function writeApprovalRequest(description: ApprovalRequestDescription): string | undefined {
  switch (description.state) {
    case 'missing':
      return undefined;
    case 'no-input':
      return 'Runs with no input.';
    case 'raw':
      return inlineText(description.text);
    case 'shown':
      return [...description.lead, ...description.fields]
        .map(({ name, value }) => `${inlineText(name)}: ${inlineText(value)}`)
        .join('\n');
  }
}

/** Words that came with a request, and whose they are. */
export interface RequestNote {
  /** The agent, an MCP server, or neither that DorkOS can tell. */
  from: 'agent' | 'server' | 'other';
  /** The MCP server's name, when `from` is `server`. */
  serverName?: string;
  /** What it says, whole. */
  text: string;
}

/** The tools whose stated reason is Codex's own words. */
const CODEX_TOOLS: ReadonlySet<string> = new Set(['Shell', 'ApplyPatch', 'Permissions']);

/** The server an MCP tool's key names: `mcp__<server>__<tool>`. */
const MCP_TOOL_KEY = /^mcp__(.+?)__/;

/** A request's own `description` argument, which is where Claude Code's words come from. */
function describedByAgent(input: string): unknown {
  try {
    const parsed: unknown = JSON.parse(input);
    return isRecord(parsed) ? parsed.description : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The notes that came with a request, each with whose words it is. A note is
 * never the request: a card shows it below, with a label.
 *
 * @param source - The tool, its input and what the runtime passed on.
 */
export function requestNotes(source: {
  toolName: string;
  input: string;
  description?: string;
  decisionReason?: string;
}): RequestNote[] {
  const { toolName, input, description, decisionReason } = source;
  const notes: RequestNote[] = [];
  const serverName = MCP_TOOL_KEY.exec(toolName)?.[1];
  if (hasVisibleText(description)) {
    const text = description as string;
    if (describedByAgent(input) === text) notes.push({ from: 'agent', text });
    else if (serverName !== undefined) notes.push({ from: 'server', serverName, text });
    else notes.push({ from: 'other', text });
  }
  if (hasVisibleText(decisionReason)) {
    const from = CODEX_TOOLS.has(toolName) ? 'agent' : 'other';
    notes.push({ from, text: decisionReason as string });
  }
  return notes;
}

/**
 * The label in front of a note.
 *
 * @param note - The note.
 */
export function requestNoteLabel(note: RequestNote): string {
  if (note.from === 'agent') return 'The agent says:';
  if (note.from === 'server') return `MCP server ${inlineText(note.serverName ?? '')} says:`;
  return 'Note:';
}

/** What a card says when it has no request to show. The verb is its own button's. */
export function missingRequestLine(refuse: "Don't allow" | 'Deny'): string {
  return refuse === 'Deny'
    ? 'This request\u2019s details didn\u2019t reach DorkOS. Deny it and ask the agent to try again.'
    : 'This request\u2019s details didn\u2019t reach DorkOS. Don\u2019t allow it. Ask the agent to try again.';
}

/** What an action card says when its request is too long to show. */
export function tooLongRequestLine(refuse: "Don't allow" | 'Deny'): string {
  return refuse === 'Deny'
    ? 'This request is too long to show here. Deny it and ask for smaller steps.'
    : 'This request is too long to show here. Don\u2019t allow it. Ask for smaller steps.';
}

/** Everything an approval card draws about one request. */
export interface ApprovalRequestParts {
  /** The request itself. */
  request: ApprovalRequestDescription;
  /** The notes that came with it, for below the request. */
  notes: RequestNote[];
}

/**
 * A request and its notes together, each thing said once: the agent's own
 * `description` argument is drawn as its labelled note rather than twice.
 *
 * @param source - The tool, its input and what the runtime passed on.
 */
export function approvalRequestParts(
  source: ApprovalRequestSource & { description?: string; decisionReason?: string }
): ApprovalRequestParts {
  const request = describeApprovalRequest(source);
  const notes = requestNotes(source);
  if (request.state !== 'shown') return { request, notes };
  const said = notes.find((note) => note.from === 'agent')?.text;
  const fields = request.fields.filter(
    ({ name, value }) => !(name === 'description' && value === said)
  );
  // A request that is only its description still shows it as the request.
  if (request.lead.length + fields.length === 0) return { request, notes: [] };
  return { request: { ...request, fields }, notes };
}
