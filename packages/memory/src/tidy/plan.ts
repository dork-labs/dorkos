/**
 * Check a tidy plan against the rules, then turn it into new file contents.
 *
 * Both are pure. The rules are what make a model's plan safe to apply without a
 * person reading it first: every note is accounted for once, a hand-written
 * note is never touched, at most a quarter of the notes in `MEMORY.md` are
 * dropped (inbox notes, and notes merged into another, are not drops), every
 * stamp is carried forward by this code and never by the model, and a note
 * saved beside outside words never merges into one that was not.
 *
 * Everything that is not a note (the header, headings, a person's own prose and
 * blank lines) is written back as it was. The only blank line a tidy takes out
 * is the one a removed note would leave doubled.
 *
 * @module memory/tidy/plan
 */
import {
  MEMORY_INBOX_NOTE,
  MEMORY_PENDING_EDITS_NOTE,
  MEMORY_TIDY_MAX_DROP,
  type TidyOp,
  type TidyPlan,
} from '@dorkos/shared/memory-tidy';

import { LINE_BREAK, normalizeTail } from '../ops.js';
import { looksLikeStamp, renderStamp } from '../stamps.js';
import type { NumberedMemory } from './entries.js';

/** What a checked plan writes. */
export interface AppliedTidy {
  /** `MEMORY.md` after the tidy. */
  memory: string;
  /** Lines appended to each notes file a move names, in plan order. */
  moves: Map<string, { description?: string; lines: string[] }>;
  /** Counts for the one-line report. */
  counts: { merged: number; shortened: number; moved: number; dropped: number };
}

/** The checks a plan's new text must pass, supplied by the server's write-time scan. */
export type TidyTextCheck = (text: string) => string | null;

/**
 * Every rule a plan breaks, in plain words for the retry prompt. Empty when the
 * plan may be applied.
 *
 * @param numbered - The notes the plan was made over.
 * @param plan - The plan.
 * @param check - The server's scan of any text the plan writes.
 */
export function checkTidyPlan(
  numbered: NumberedMemory,
  plan: TidyPlan,
  check: TidyTextCheck
): string[] {
  const errors: string[] = [];
  const byId = new Map(numbered.entries.map((entry) => [entry.id, entry]));
  const named = new Map<string, TidyOp>();
  for (const op of plan.ops) {
    for (const id of idsOf(op)) {
      if (!byId.has(id)) errors.push(`${id} is not one of the notes.`);
      else if (named.has(id)) errors.push(`${id} is named more than once.`);
      else named.set(id, op);
    }
  }
  for (const entry of numbered.entries) {
    if (!named.has(entry.id)) errors.push(`${entry.id} is not named by any operation.`);
  }
  if (errors.length > 0) return errors;

  let dropped = 0;
  for (const op of plan.ops) {
    const entries = idsOf(op).map((id) => byId.get(id)!);
    for (const entry of entries) {
      if (entry.pinned && op.op !== 'keep') {
        errors.push(`${entry.id} has no stamp, so a person wrote it: it may only be kept.`);
      }
      if (entry.outsider && (op.op === 'shorten' || op.op === 'redate')) {
        errors.push(`${entry.id} was saved beside outside words: keep, move, drop or merge it.`);
      }
    }
    if (op.op === 'merge' && new Set(entries.map((entry) => entry.outsider)).size > 1) {
      errors.push(
        `merge of ${op.ids.join(', ')} mixes notes saved beside outside words with others.`
      );
    }
    if (op.op === 'merge' || op.op === 'shorten' || op.op === 'redate') {
      const problem = textProblem(op.text, check);
      if (problem) errors.push(`${op.op} of ${idsOf(op).join(', ')}: ${problem}`);
    }
    if (op.op === 'shorten' && op.text.length >= entries[0]!.body.length) {
      errors.push(`shorten of ${op.id} is not shorter.`);
    }
    if (op.op === 'move' && op.note === MEMORY_INBOX_NOTE) {
      errors.push(`move of ${op.id} names the inbox, which a tidy empties.`);
    }
    if (op.op === 'move' && op.note === MEMORY_PENDING_EDITS_NOTE) {
      errors.push(`move of ${op.id} names the pending edits, which only DorkOS writes.`);
    }
    if (op.op === 'move' && op.description !== undefined) {
      const problem = textProblem(op.description, check);
      if (problem) errors.push(`move of ${op.id}: the description: ${problem}`);
    }
    if (op.op === 'drop') {
      if (op.id.startsWith('m')) dropped += 1;
      if (op.reason !== 'done') {
        const target = op.of ? named.get(op.of) : undefined;
        if (!target || target.op === 'drop' || target.op === 'move' || op.of === op.id) {
          errors.push(`drop of ${op.id} as ${op.reason} must name, in "of", a note that stays.`);
        }
      }
    }
  }
  const memoryNotes = numbered.entries.filter((entry) => entry.id.startsWith('m')).length;
  const maxDrop = Math.floor(memoryNotes * MEMORY_TIDY_MAX_DROP);
  if (dropped > maxDrop) {
    errors.push(`drops ${dropped} notes; at most ${maxDrop} (a quarter) may go in one tidy.`);
  }
  return errors;
}

/**
 * Write a checked plan: new `MEMORY.md` text and the lines each move appends.
 * Call only with a plan {@link checkTidyPlan} returned no errors for.
 *
 * @param numbered - The notes the plan was made over.
 * @param plan - The checked plan.
 */
export function applyTidyPlan(numbered: NumberedMemory, plan: TidyPlan): AppliedTidy {
  const byId = new Map(numbered.entries.map((entry) => [entry.id, entry]));
  const out = new Map<string, string | null>();
  const moves: AppliedTidy['moves'] = new Map();
  const counts = { merged: 0, shortened: 0, moved: 0, dropped: 0 };
  for (const op of plan.ops) {
    switch (op.op) {
      case 'keep':
        out.set(op.id, byId.get(op.id)!.line);
        break;
      case 'shorten':
      case 'redate':
        out.set(op.id, noteLine(op.text, byId.get(op.id)!.sources));
        if (op.op === 'shorten') counts.shortened += 1;
        break;
      case 'merge': {
        const entries = op.ids.map((id) => byId.get(id)!);
        // The merged note sits where the first of its notes in the file sat.
        const [first, ...rest] = [...op.ids].sort(byPosition);
        out.set(
          first!,
          noteLine(
            op.text,
            entries.flatMap((entry) => entry.sources)
          )
        );
        for (const id of rest) out.set(id, null);
        counts.merged += op.ids.length;
        break;
      }
      case 'drop':
        out.set(op.id, null);
        counts.dropped += 1;
        break;
      case 'move': {
        out.set(op.id, null);
        const target = moves.get(op.note) ?? { lines: [] };
        if (op.description && !target.description) target.description = op.description;
        target.lines.push(byId.get(op.id)!.line);
        moves.set(op.note, target);
        counts.moved += 1;
        break;
      }
    }
  }
  const lines: string[] = [];
  const { slots } = numbered;
  for (let at = 0; at < slots.length; at += 1) {
    const slot = slots[at]!;
    if (typeof slot === 'string') {
      lines.push(slot);
      continue;
    }
    const line = out.get(slot.id);
    if (line) lines.push(line);
    // A note that went between two blank lines would leave them doubled: close
    // that seam by skipping the second. Blank runs a person wrote stay as they are.
    else if (lines.at(-1) === '' && slots[at + 1] === '') at += 1;
  }
  // Inbox notes that stay land at the end, under the last heading, as an `add` would.
  for (const entry of numbered.entries) {
    if (entry.id.startsWith('i') && out.get(entry.id)) lines.push(out.get(entry.id)!);
  }
  return { memory: normalizeTail(lines.join('\n')), moves, counts };
}

/** Why text a plan writes may not be written, or `null` when it may. */
function textProblem(text: string, check: TidyTextCheck): string | null {
  if (LINE_BREAK.test(text)) return 'the text has a line break';
  if (looksLikeStamp(text)) return 'the text carries a stamp of its own';
  return check(text);
}

/** The ids an operation names. */
function idsOf(op: TidyOp): string[] {
  return op.op === 'merge' ? op.ids : [op.id];
}

/** `m` notes in file order first, then inbox notes in theirs. */
function byPosition(a: string, b: string): number {
  if (a[0] !== b[0]) return a[0] === 'm' ? -1 : 1;
  return Number(a.slice(1)) - Number(b.slice(1));
}

/** A note line with its stamp: `- text (sources)`, or bare when it had none. */
function noteLine(text: string, sources: readonly string[]): string {
  return sources.length > 0 ? `- ${text.trim()} ${renderStamp(sources)}` : `- ${text.trim()}`;
}
