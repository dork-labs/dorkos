/**
 * The anchored edits of `g8a-room-viewer-reads.ts` (G8a PR 3, DOR-5150): the argument rules the
 * typed pass applies, and the reader of `g8a-room-viewer-reads.snippets`, which holds the text
 * edits for the plumbing that makes a viewer and the callers no argument rule can reach.
 *
 * The snippets file is plain text, so code is written as it is, with no escaping. Each
 * snippet is a head line of three at-signs, a space and the file (from the repository root),
 * then optionally ` ALL` (apply wherever the text occurs, not exactly once) or ` NEW` (the whole
 * of a new file, with no FROM part); then a line `<<<`, the text to replace, a line `===`, what
 * replaces it, and a line `>>>`. Lines outside a snippet are notes.
 *
 * A snippet whose TO text is already there and whose FROM text is gone is skipped, so a re-run
 * changes nothing.
 *
 * @module scripts/codemods/g8a-room-viewer-reads.edits
 */
import { readFileSync } from 'node:fs';

/** One anchored text edit. */
export interface Snippet {
  /** The file, from the repository root. */
  readonly file: string;
  /** How it applies: once, wherever its text occurs, or as a new file. */
  readonly mode: 'once' | 'all' | 'new';
  /** The text to replace (empty for a new file). */
  readonly from: string;
  /** What replaces it. */
  readonly to: string;
}

/** A rewrite of a converted method's viewer argument, by the file and the argument's text. */
export interface ArgRule {
  /** The files it applies in, from the repository root. */
  readonly file: RegExp;
  /** The method, when only one. */
  readonly method?: string;
  /** The argument's text, exactly, or a pattern it matches in full. */
  readonly arg: string | RegExp;
  /** The viewer to pass instead. */
  readonly to: string | ((arg: string) => string);
}

/**
 * Read the snippets file.
 *
 * @param path - The file.
 */
export function readSnippets(path: string): Snippet[] {
  const lines = readFileSync(path, 'utf8').split('\n');
  const out: Snippet[] = [];
  let at = 0;
  while (at < lines.length) {
    const head = /^@@@ (\S+)(?: (ALL|NEW))?$/.exec(lines[at] ?? '');
    at += 1;
    if (!head) continue;
    const [, file, flag] = head;
    const mode = flag === 'ALL' ? 'all' : flag === 'NEW' ? 'new' : 'once';
    const take = (end: string): string => {
      const body: string[] = [];
      while (at < lines.length && lines[at] !== end) body.push(lines[at++] ?? '');
      if (at >= lines.length) throw new Error(`${path}: ${file}: no "${end}"`);
      at += 1;
      return body.join('\n');
    };
    if (lines[at++] !== '<<<') throw new Error(`${path}: ${file}: expected "<<<"`);
    if (mode === 'new') {
      out.push({ file: file!, mode, from: '', to: `${take('>>>')}\n` });
      continue;
    }
    const from = take('===');
    const to = take('>>>');
    out.push({ file: file!, mode, from, to });
  }
  return out;
}

const SERVER = /^apps\/server\/src\//;
const ROUTES = /^apps\/server\/src\/routes\//;
/** `callerAuthor(rooms, context).id`, or the same author read through `callerViewer`. */
const CAPABILITY_CALLER = /^caller(?:Author|Viewer)\((\w+), (\w+)\)(?:\.author)?\.id$/;

export const ARG_RULES: readonly ArgRule[] = [
  // A route on `roomRoute`: the caller's own viewer.
  { file: ROUTES, arg: 'caller().id', to: 'caller.viewer()' },
  // A route that named the resolved caller `viewer` or `caller` inside `roomRoute`.
  { file: /routes\/(room-files|rooms)\.ts$/, arg: 'viewer.id', to: 'caller.viewer()' },
  { file: /routes\/room-attachments\.ts$/, arg: 'caller.id', to: 'resolveCaller.viewer()' },
  { file: /routes\/room-canvas\.ts$/, arg: 'callerId', to: 'caller.viewer()' },
  // A capability: the capability door's viewer for the same caller.
  {
    file: SERVER,
    arg: CAPABILITY_CALLER,
    to: (arg) => arg.replace(CAPABILITY_CALLER, 'callerViewer($1, $2).viewer'),
  },
  // room-capabilities.ts: a verb that resolved `{ author: caller, viewer }` once.
  {
    file: /services\/rooms\/room-capabilities\.ts$/,
    method: 'describeRoom',
    arg: 'caller.id',
    to: 'viewer',
  },
  // A delegation handed a viewer where it was handed an author.
  {
    file: /services\/extensions\/(rooms\/extension-room-threads|forward\/person-forward)\.ts$/,
    arg: 'viewer.authorId',
    to: 'viewer',
  },
  // The local space reads as the operator, through its one viewer.
  {
    file: /services\/communities\/local\/local-community-adapter\.ts$/,
    arg: /^(this\.identity\(\)|identity)$/,
    to: 'this.viewer()',
  },
];
