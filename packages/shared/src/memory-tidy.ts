/**
 * The memory tidy's shared shapes: the plan a model proposes, the refusals a
 * note's text can earn, and how full a memory file is.
 *
 * **The model proposes; DorkOS writes.** A tidy shows a model an agent's notes
 * as numbered data, with their stamps cut off, and gets back a plan of small
 * operations on those numbers. The server checks the plan and writes every byte
 * itself, carrying each note's stamp forward. So a plan can never invent where a
 * note came from, and never mix a note saved beside an outsider's words into one
 * that was not (DOR-4308, PM research note 2026-11-13 §3a).
 *
 * @module shared/memory-tidy
 */
import { z } from 'zod';

import { MEMORY_MAX_CHARS } from './convention-files.js';
import { MemoryNoteDescriptionSchema } from './memory-provider.js';
import { nextCursorOutput } from './paging.js';

// ---------------------------------------------------------------------------
// Fullness
// ---------------------------------------------------------------------------

/**
 * How full `MEMORY.md` may get before a write queues a tidy: 85% of the cap.
 *
 * Below the cap on purpose. One note can be 2,000 characters, so a mark at the
 * cap itself would fire only once a write had nowhere left to go.
 */
export const MEMORY_HIGH_WATER = 0.85;

/** The same mark for a notes file, which is four times bigger and read on demand. */
export const MEMORY_NOTE_HIGH_WATER = 0.9;

/** What a tidy aims to bring `MEMORY.md` down to, as a share of the cap. */
export const MEMORY_TIDY_TARGET = 0.75;

/** The most of an agent's notes one tidy may drop, as a share of them. */
export const MEMORY_TIDY_MAX_DROP = 0.25;

/** The most notes one merge may join. More would make a stamp longer than the note. */
export const MEMORY_TIDY_MAX_MERGE = 3;

/** The notes file a note goes to when `MEMORY.md` has no room left for it. */
export const MEMORY_INBOX_NOTE = 'inbox';

/** The notes file a marked turn's pending memory edits wait in (fewer-asks §8.3). Only DorkOS writes it. */
export const MEMORY_PENDING_EDITS_NOTE = 'pending-edits';

/** The inbox's one-line description, written when the inbox is created. */
export const MEMORY_INBOX_DESCRIPTION =
  'Notes saved while your memory file was full. The next tidy folds them in.';

/**
 * A whole number from 0 to 100: how much of `cap` `chars` uses.
 *
 * @param chars - The file's size, in characters.
 * @param cap - Its limit.
 */
export function fullnessPercent(chars: number, cap: number): number {
  if (cap <= 0) return 100;
  return Math.min(100, Math.floor((chars / cap) * 100));
}

/**
 * The DorkOS-written line on the memory block in every prompt: how full the file
 * is, so an agent writes tighter as it fills (Hermes's usage header, adopted).
 *
 * It promises no tidy: the tidy is a person's setting and may be off, so the
 * line says only what is true either way.
 *
 * @param chars - `MEMORY.md`'s size, in characters.
 */
export function memoryFullnessLine(chars: number): string {
  const percent = fullnessPercent(chars, MEMORY_MAX_CHARS);
  const tail =
    chars >= MEMORY_MAX_CHARS * MEMORY_HIGH_WATER
      ? ' Keep notes short; a note that does not fit goes to your inbox notes file.'
      : '';
  return `Your memory file is ${percent}% full (${chars.toLocaleString('en-US')} of ${MEMORY_MAX_CHARS.toLocaleString('en-US')} characters).${tail}`;
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

/**
 * Why a note's text was refused before anything was saved.
 *
 * - `stamp-shaped`: it carries text shaped like the stamp DorkOS writes on a
 *   note. Only DorkOS says where a note came from (DOR-4309).
 * - `hidden-characters`, `secret-shaped`, `instruction-shaped`: the write-time
 *   scan (DOR-4310).
 */
export type MemoryTextRefusalKind =
  'stamp-shaped' | 'hidden-characters' | 'secret-shaped' | 'instruction-shaped';

/** Rejected when a note's own words are not something memory may hold. */
export class MemoryTextRefusedError extends Error {
  /**
   * Build the refusal.
   *
   * @param kind - Which rule the text broke.
   * @param reason - One plain sentence for the caller, ending "Nothing was saved."
   */
  constructor(
    readonly kind: MemoryTextRefusalKind,
    reason: string
  ) {
    super(reason);
    this.name = 'MemoryTextRefusedError';
  }
}

/** The refusal for stamp-shaped text, shared by the engine and the scan. */
export const STAMP_SHAPED_MESSAGE =
  'This note contains text shaped like the stamp DorkOS adds to say where a note came from. ' +
  'Only DorkOS writes that part. Save the note without it. Nothing was saved.';

/**
 * Rejected when a turn that read words DorkOS can't vouch for edits a note it
 * may not edit (DOR-5634).
 *
 * - `clean-note`: the note was not itself saved beside outside words, so a
 *   marked turn may not change or remove it.
 * - `adds-words`: the change does more than take characters out.
 */
export class MemoryHeldError extends Error {
  /**
   * Build the refusal.
   *
   * @param kind - Which half of the rule the edit broke.
   */
  constructor(readonly kind: 'clean-note' | 'adds-words') {
    super(
      kind === 'clean-note'
        ? "This turn read words DorkOS can't vouch for, so it can only remove or shorten a note " +
            'that was itself saved beside such words. This note was not. Nothing was changed.'
        : "This turn read words DorkOS can't vouch for, so it can shorten a note but not reword " +
            'it: the new text may only take characters out of the old. Nothing was changed.'
    );
    this.name = 'MemoryHeldError';
  }
}

/** Rejected when a tidy's commit finds the memory changed after the tidy read it. */
export class MemoryTidyConflictError extends Error {
  /**
   * Build the refusal.
   *
   * @param file - Which file moved: `'memory'`, `'inbox'` or a notes file's name.
   */
  constructor(readonly file: string) {
    super(`The memory changed while it was being tidied (${file}). Nothing was written.`);
    this.name = 'MemoryTidyConflictError';
  }
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

/** A note's number in a tidy: `m1…mN` for `MEMORY.md`, `i1…iN` for the inbox. */
export const TidyIdSchema = z.string().regex(/^[mi][1-9]\d{0,3}$/);

/** The text a plan may write: one line, a note's length at most. */
const TidyTextSchema = z.string().trim().min(1).max(2000);

/** A notes file's name, as `memory_write` takes it. */
const TidyNoteNameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/);

/** One operation in a tidy plan. Every note is named by exactly one. */
export const TidyOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('keep'), id: TidyIdSchema }),
  z.object({
    op: z.literal('merge'),
    ids: z.array(TidyIdSchema).min(2).max(MEMORY_TIDY_MAX_MERGE),
    text: TidyTextSchema,
  }),
  z.object({ op: z.literal('shorten'), id: TidyIdSchema, text: TidyTextSchema }),
  z.object({ op: z.literal('redate'), id: TidyIdSchema, text: TidyTextSchema }),
  z.object({
    op: z.literal('drop'),
    id: TidyIdSchema,
    reason: z.enum(['done', 'duplicate', 'superseded']),
    /** For `duplicate` and `superseded`: the note that survives in its place. */
    of: TidyIdSchema.optional(),
  }),
  z.object({
    op: z.literal('move'),
    id: TidyIdSchema,
    note: TidyNoteNameSchema,
    /**
     * A one-line description, used only when the move creates the notes file.
     * The same rule as `memory_write`'s: no line break of any kind.
     */
    description: MemoryNoteDescriptionSchema.optional(),
  }),
]);
/** One operation in a tidy plan. See {@link TidyOpSchema}. */
export type TidyOp = z.infer<typeof TidyOpSchema>;

/** What the model returns: every note, accounted for once. */
export const TidyPlanSchema = z.object({ ops: z.array(TidyOpSchema).max(400) });
/** What the model returns. See {@link TidyPlanSchema}. */
export type TidyPlan = z.infer<typeof TidyPlanSchema>;

// ---------------------------------------------------------------------------
// Settings and status
// ---------------------------------------------------------------------------

/**
 * How an agent's memory tidy runs.
 *
 * - `on`: tidies overnight, at the high-water mark and on request.
 * - `dry-run`: plans the same tidies and keeps what it would change, writing nothing.
 * - `off`: never tidies. The inbox still catches notes saved past the cap.
 */
export const MemoryTidyModeSchema = z.enum(['on', 'dry-run', 'off']);
/** How an agent's memory tidy runs. See {@link MemoryTidyModeSchema}. */
export type MemoryTidyMode = z.infer<typeof MemoryTidyModeSchema>;

/** One past tidy, as the agent's Memory page lists it. */
export const MemoryTidyRunSchema = z.object({
  id: z.string().min(1),
  at: z.string(),
  trigger: z.enum(['nightly', 'high-water', 'manual']),
  outcome: z.enum(['tidied', 'proposed', 'skipped', 'failed', 'undone']),
  /** One plain line: "7,620 → 5,410 characters; 6 merged, 3 moved, 2 dropped". */
  summary: z.string(),
  /** Whether Undo can put this run back. */
  undoable: z.boolean(),
});
/** One past tidy. See {@link MemoryTidyRunSchema}. */
export type MemoryTidyRun = z.infer<typeof MemoryTidyRunSchema>;

/** What the Memory page shows about an agent's tidy. */
export const MemoryTidyStatusSchema = z.object({
  mode: MemoryTidyModeSchema,
  /** Whether `mode` comes from this agent or from the default for every agent. */
  inherited: z.boolean(),
  fullness: z.number().int().min(0).max(100),
  inboxNotes: z.number().int().min(0),
  /** When the last tidy that changed memory ran, or `null` when none has. */
  lastTidiedAt: z.string().nullable(),
  /** Whether a tidy is queued or running: true until its write is done. */
  queued: z.boolean(),
  /** Whether this agent can be tidied at all: only Claude Code agents, for now. */
  supported: z.boolean(),
});
/** What the Memory page shows about an agent's tidy. See {@link MemoryTidyStatusSchema}. */
export type MemoryTidyStatus = z.infer<typeof MemoryTidyStatusSchema>;

/** The most past tidies one page of the list holds. */
export const MEMORY_TIDY_RUNS_PAGE_MAX = 50;

/** One page of an agent's past tidies, newest first. */
export const MemoryTidyRunsPageSchema = z.object({
  runs: z.array(MemoryTidyRunSchema),
  nextCursor: nextCursorOutput,
});
/** One page of an agent's past tidies. See {@link MemoryTidyRunsPageSchema}. */
export type MemoryTidyRunsPage = z.infer<typeof MemoryTidyRunsPageSchema>;
