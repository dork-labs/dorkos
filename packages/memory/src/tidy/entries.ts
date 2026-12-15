/**
 * Turn an agent's memory into the numbered notes a tidy plans over.
 *
 * Every `- ` note below the header gets a short number (`m1…`, `i1…` for the
 * inbox) so a plan can name it and cannot invent one. Everything else (the
 * header, headings, blank lines, a person's own prose) is structure the tidy
 * never touches and puts back exactly where it was.
 *
 * @module memory/tidy/entries
 */
import { headerEnd } from '../ops.js';
import { parseFrontmatter } from '../notes.js';
import { parseNoteLine } from '../stamps.js';

/** One note a tidy may act on. */
export interface TidyEntry {
  /** `m1…` for a note in `MEMORY.md`, `i1…` for one in the inbox. */
  id: string;
  /** The line exactly as it is in the file. */
  line: string;
  /** The note's words, without bullet or stamp: what the model sees. */
  body: string;
  /** The stamp's sources, carried forward by DorkOS, never shown as editable text. */
  sources: string[];
  /** Saved beside words DorkOS can't vouch for. */
  outsider: boolean;
  /** No stamp: a person wrote it by hand. A tidy keeps it as it is. */
  pinned: boolean;
}

/** `MEMORY.md` split into what a tidy keeps verbatim and the notes it may act on. */
export interface NumberedMemory {
  /** Each line in order: a string kept verbatim, or the id of a note. */
  slots: Array<string | { id: string }>;
  /** The notes, `m1…` then `i1…`. */
  entries: TidyEntry[];
}

/**
 * Number the notes in `MEMORY.md` and, when there is one, the inbox.
 *
 * @param memory - `MEMORY.md` as it stands.
 * @param inbox - The inbox notes file as it stands, or `null` when there is none.
 */
export function numberNotes(memory: string, inbox: string | null): NumberedMemory {
  const slots: NumberedMemory['slots'] = [];
  const entries: TidyEntry[] = [];
  const headerAt = headerEnd(memory);
  if (headerAt > 0) slots.push(memory.slice(0, headerAt));
  // The line break that ends the header's last line (`\n` or `\r\n`) joins it to
  // the next slot. The header itself is kept byte for byte; the lines below it
  // are read with either ending, and a tidy writes them back with `\n`.
  const bodyAt = headerAt + lineBreakAt(memory, headerAt);
  const lines = memory
    .slice(bodyAt)
    .replace(/\r?\n$/, '')
    .split(/\r?\n/);
  for (const line of lines) {
    const entry = toEntry(line, `m${entries.length + 1}`);
    if (entry) {
      entries.push(entry);
      slots.push({ id: entry.id });
    } else {
      slots.push(line);
    }
  }
  if (inbox !== null) {
    let count = 0;
    for (const line of parseFrontmatter(inbox).body.split(/\r?\n/)) {
      const entry = toEntry(line, `i${count + 1}`);
      if (entry) {
        count += 1;
        entries.push(entry);
      }
    }
  }
  return { slots, entries };
}

/** How long the line break at `at` is when a header ends there: 2 for `\r\n`, 1 for `\n`, else 0. */
function lineBreakAt(memory: string, at: number): number {
  if (at === 0) return 0;
  if (memory.startsWith('\r\n', at)) return 2;
  return memory[at] === '\n' ? 1 : 0;
}

/** One line as a note, or `null` when it is structure. */
function toEntry(line: string, id: string): TidyEntry | null {
  const parsed = parseNoteLine(line);
  if (!parsed || parsed.body === '') return null;
  return {
    id,
    line,
    body: parsed.body,
    sources: parsed.sources,
    outsider: parsed.outsider,
    pinned: parsed.sources.length === 0,
  };
}
