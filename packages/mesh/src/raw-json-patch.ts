/**
 * Change a few top-level members of a JSON object as text, leaving every other
 * byte as it was written (DOR-5604).
 *
 * A person's `agent.json` is theirs: a key DorkOS does not know, a setting they
 * mistyped, their spacing and their key order all stay. Parsing and writing the
 * object back would drop the first, replace the second with its default and
 * reflow the rest, so the fold edits the text instead: it replaces the value of
 * a member that is there and adds a member after a named one.
 *
 * @module mesh/raw-json-patch
 */

/** Where one top-level member sits in the text. */
interface Member {
  readonly key: string;
  /** The index of the member's first character (its key's opening quote). */
  readonly start: number;
  readonly valueStart: number;
  /** One past the value's last character. */
  readonly valueEnd: number;
}

/** What to change: values to set, and members to add after an existing one. */
export interface RawJsonPatch {
  /** New values for members already there; a key that is absent is added after `addAfter`. */
  readonly set?: Readonly<Record<string, unknown>>;
  /** Members to add when absent, in order. */
  readonly add?: Readonly<Record<string, unknown>>;
  /** The member the added ones follow; the last member when absent. */
  readonly addAfter?: string;
}

/**
 * Thrown when the text is not one JSON object.
 *
 * @internal Exported for testing.
 */
export class NotAJsonObjectError extends Error {
  constructor() {
    super('The file is not one JSON object');
    this.name = 'NotAJsonObjectError';
  }
}

const WHITESPACE = /\s/;

function skipSpace(text: string, at: number): number {
  let i = at;
  while (i < text.length && WHITESPACE.test(text[i]!)) i += 1;
  return i;
}

/** One past the end of the string that opens at `at`. */
function endOfString(text: string, at: number): number {
  let i = at + 1;
  while (i < text.length) {
    if (text[i] === '\\') i += 2;
    else if (text[i] === '"') return i + 1;
    else i += 1;
  }
  throw new NotAJsonObjectError();
}

/** One past the end of the value that starts at `at`. */
function endOfValue(text: string, at: number): number {
  const first = text[at];
  if (first === '"') return endOfString(text, at);
  if (first === '{' || first === '[') {
    let depth = 0;
    let i = at;
    while (i < text.length) {
      const c = text[i]!;
      if (c === '"') {
        i = endOfString(text, i);
        continue;
      }
      if (c === '{' || c === '[') depth += 1;
      if (c === '}' || c === ']') {
        depth -= 1;
        if (depth === 0) return i + 1;
      }
      i += 1;
    }
    throw new NotAJsonObjectError();
  }
  let i = at;
  while (i < text.length && !/[\s,}\]]/.test(text[i]!)) i += 1;
  if (i === at) throw new NotAJsonObjectError();
  return i;
}

/** The object's top-level members, and where it opens. */
function members(text: string): { open: number; members: Member[] } {
  const open = skipSpace(text, 0);
  if (text[open] !== '{') throw new NotAJsonObjectError();
  const found: Member[] = [];
  let i = skipSpace(text, open + 1);
  if (text[i] === '}') return { open, members: found };
  for (;;) {
    if (text[i] !== '"') throw new NotAJsonObjectError();
    const keyEnd = endOfString(text, i);
    const key = JSON.parse(text.slice(i, keyEnd)) as string;
    let j = skipSpace(text, keyEnd);
    if (text[j] !== ':') throw new NotAJsonObjectError();
    j = skipSpace(text, j + 1);
    const valueEnd = endOfValue(text, j);
    found.push({ key, start: i, valueStart: j, valueEnd });
    i = skipSpace(text, valueEnd);
    if (text[i] === ',') {
      i = skipSpace(text, i + 1);
      continue;
    }
    if (text[i] === '}') return { open, members: found };
    throw new NotAJsonObjectError();
  }
}

/**
 * Apply a patch to the text of one JSON object. A value is written as compact
 * JSON; an added member takes the spacing that leads the object's first member.
 *
 * @param text - The file as written.
 * @param patch - What to set and what to add.
 * @returns The patched text, which still parses, with every other byte kept.
 * @throws {NotAJsonObjectError} When the text is not one JSON object.
 */
export function patchRawJson(text: string, patch: RawJsonPatch): string {
  const { open, members: found } = members(text);
  const byKey = new Map(found.map((member) => [member.key, member]));
  const edits: { at: number; end: number; text: string }[] = [];
  const toAdd: [string, unknown][] = [];
  for (const [key, value] of Object.entries(patch.set ?? {})) {
    const member = byKey.get(key);
    if (member)
      edits.push({ at: member.valueStart, end: member.valueEnd, text: JSON.stringify(value) });
    else toAdd.push([key, value]);
  }
  for (const [key, value] of Object.entries(patch.add ?? {})) {
    if (!byKey.has(key)) toAdd.push([key, value]);
  }
  if (toAdd.length > 0) {
    const anchor = (patch.addAfter ? byKey.get(patch.addAfter) : undefined) ?? found.at(-1);
    const lead = found[0] ? text.slice(open + 1, found[0].start) : ' ';
    const entries = toAdd.map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`);
    if (anchor) {
      const added = entries.map((entry) => `,${lead}${entry}`).join('');
      edits.push({ at: anchor.valueEnd, end: anchor.valueEnd, text: added });
    } else {
      edits.push({ at: open + 1, end: open + 1, text: ` ${entries.join(', ')} ` });
    }
  }
  let out = text;
  for (const edit of edits.sort((a, b) => b.at - a.at)) {
    out = out.slice(0, edit.at) + edit.text + out.slice(edit.end);
  }
  return out;
}
