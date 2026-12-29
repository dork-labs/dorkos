/**
 * A plain line diff for an approval card's detail (DOR-3298): what a repo
 * setting says on the default branch against what it says in the worktree.
 *
 * `-` lines are the default branch's, `+` lines the worktree's, and up to two
 * unchanged lines are kept around each change; longer unchanged runs fold to
 * `…`. Longest-common-subsequence over lines, bounded: two files whose line
 * counts multiply past {@link MAX_CELLS} are shown as every old line removed
 * and every new line added, which is never wrong, only longer.
 *
 * Lines are compared by their real text and written by their card text
 * (`@dorkos/shared/setup-card-text`), so a change is always a line of the diff.
 * A change whose two sides read the same on the card says so.
 *
 * @module services/runtimes/claude-code/repo-settings/text-diff
 */

import type { SetupText } from '@dorkos/shared/setup-card-text';

/** The largest LCS table built. Settings and hook files are capped at 64 KB. */
const MAX_CELLS = 4_000_000;

/** Unchanged lines kept on each side of a change. */
const CONTEXT = 2;

/** Said after a changed line that reads the same on both sides. */
const VALUE_CHANGED = ' (value changed)';

/** One line of a file: the text compared, and the text shown. */
interface TextLine {
  raw: string;
  shown: string;
}

/** One line of the diff. */
type DiffLine = { op: ' ' | '-' | '+'; line: TextLine };

/** Split text into lines, dropping the empty one after a final newline. */
function lines(text: SetupText | null): TextLine[] {
  if (text === null || text.raw === '') return [];
  const shown = text.shown.split('\n');
  const out = text.raw.split('\n').map((raw, index) => ({ raw, shown: shown[index] ?? '' }));
  if (out[out.length - 1]?.raw === '') out.pop();
  return out;
}

/** A line without a carriage return, or the comma that only says another line follows. */
function withoutComma(text: string): string {
  return text.replace(/,?\r?$/, '');
}

/**
 * The added lines that read the same on the card as a removed one beside them,
 * though the two differ in the file. Only within one run of changed lines, so a
 * line elsewhere in the file never stands for it.
 */
function changedValues(all: DiffLine[]): Set<DiffLine> {
  const found = new Set<DiffLine>();
  for (let start = 0; start < all.length; start += 1) {
    if (all[start].op === ' ') continue;
    let end = start;
    while (end < all.length && all[end].op !== ' ') end += 1;
    const run = all.slice(start, end);
    const removed = run.filter(({ op }) => op === '-').map(({ line }) => line);
    const raw = new Set(removed.map((line) => withoutComma(line.raw)));
    const shown = new Set(removed.map((line) => withoutComma(line.shown)));
    for (const entry of run) {
      if (entry.op !== '+' || raw.has(withoutComma(entry.line.raw))) continue;
      if (shown.has(withoutComma(entry.line.shown))) found.add(entry);
    }
    start = end;
  }
  return found;
}

/** Every line of `a` against every line of `b`, in order. */
function diffLines(a: TextLine[], b: TextLine[]): DiffLine[] {
  if (a.length * b.length > MAX_CELLS) {
    return [
      ...a.map((line) => ({ op: '-' as const, line })),
      ...b.map((line) => ({ op: '+' as const, line })),
    ];
  }
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i].raw === b[j].raw
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i].raw === b[j].raw) {
      out.push({ op: ' ', line: a[i] });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      out.push({ op: '-', line: a[i] });
      i += 1;
    } else {
      out.push({ op: '+', line: b[j] });
      j += 1;
    }
  }
  while (i < a.length) out.push({ op: '-', line: a[i++] });
  while (j < b.length) out.push({ op: '+', line: b[j++] });
  return out;
}

/**
 * One file's diff, headed by its path, with unchanged runs folded.
 *
 * @param file - The repo-relative path, for the header.
 * @param before - The default branch's text, or `null` when it has none.
 * @param after - The worktree's text, or `null` when the worktree has none.
 * @param sides - What the two sides are called, when not the default branch and this worktree.
 */
export function fileDiff(
  file: string,
  before: SetupText | null,
  after: SetupText | null,
  sides: { before: string; after: string } = { before: 'default branch', after: 'this worktree' }
): string {
  const header = [
    `--- ${before === null ? `(not on the ${sides.before})` : `${file} (${sides.before})`}`,
    `+++ ${after === null ? `(removed in ${sides.after})` : `${file} (${sides.after})`}`,
  ];
  const all = diffLines(lines(before), lines(after));
  const keep = all.map(() => false);
  all.forEach((line, index) => {
    if (line.op === ' ') return;
    const last = Math.min(all.length - 1, index + CONTEXT);
    for (let k = Math.max(0, index - CONTEXT); k <= last; k += 1) {
      keep[k] = true;
    }
  });
  const changed = changedValues(all);
  const body: string[] = [];
  let folded = false;
  all.forEach((line, index) => {
    if (keep[index]) {
      body.push(`${line.op}${line.line.shown}${changed.has(line) ? VALUE_CHANGED : ''}`);
      folded = false;
    } else if (!folded) {
      body.push('…');
      folded = true;
    }
  });
  return [...header, ...body].join('\n');
}
