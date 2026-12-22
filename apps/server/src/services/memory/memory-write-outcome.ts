/**
 * What `memory_write` answers: the saved receipt, and every refusal in words a
 * caller can act on.
 *
 * @module server/services/memory/memory-write-outcome
 */
import { z } from 'zod';
import {
  MemoryCapExceededError,
  MemoryIOError,
  MemoryMatchError,
  MemoryNoteError,
  MemoryNoteShapeError,
  MemoryUnsupportedError,
} from '@dorkos/shared/memory-provider';
import { MemoryHeldError, MemoryTextRefusedError } from '@dorkos/shared/memory-tidy';

/** The typed shape every write comes back as. */
export const MemoryWriteOutcomeSchema = z.object({
  saved: z.boolean(),
  /** Present when `saved` — how big the file is now, against its limit. */
  chars: z.number().int().min(0).optional(),
  limit: z.number().int().min(0).optional(),
  /** Present when `saved` — how full the file is now, from 0 to 100. */
  fullness: z.number().int().min(0).max(100).optional(),
  /** Present when the file was created by this write. */
  created: z.boolean().optional(),
  /** True when memory was full and the note went to the `inbox` notes file instead. */
  inbox: z.boolean().optional(),
  /** True when this write queued a tidy of the agent's memory. */
  tidyQueued: z.boolean().optional(),
  /** A DorkOS-written line about the save, such as how full memory is. */
  notice: z.string().optional(),
  /**
   * True when the edit was not saved but waits for the agent's next clean turn (spec
   * `fewer-asks` §8.3); `pendingId` names it for `apply` or `drop`.
   */
  pending: z.boolean().optional(),
  pendingId: z.string().optional(),
  /** Present when `saved` is false. Plain language, addressed to the caller. */
  error: z.string().optional(),
  /** Which kind of refusal, so a caller can tell a fixable one from a fact. */
  code: z
    .enum([
      'no-agent',
      'not-found',
      'ambiguous',
      'protected-header',
      'protected-stamp',
      'multi-line',
      'too-big',
      'io',
      'outsider-held',
      'pending',
      'reserved-note',
      'needs-description',
      'no-such-note',
      'notes-unsupported',
      'stamp-shaped',
      'hidden-characters',
      'secret-shaped',
      'instruction-shaped',
    ])
    .optional(),
  /** Lines that came closest, when a `replace` or `remove` named no single note. */
  nearMatches: z.array(z.string()).optional(),
});
/** What `memory_write` answers. See {@link MemoryWriteOutcomeSchema}. */
export type MemoryWriteOutcome = z.infer<typeof MemoryWriteOutcomeSchema>;

/**
 * The refusal a `replace` or `remove` gets from a turn that read an outsider's
 * words, when the memory backend cannot tell which notes were saved beside such
 * words. The builtin backend can, and lets such a turn remove or shorten those
 * notes only (DOR-5634).
 */
export const MEMORY_OUTSIDER_HELD_MESSAGE =
  "This turn read words DorkOS can't vouch for, such as a message from outside your team, " +
  'so it can add a note but not change or remove one. Nothing was changed. If a note needs ' +
  'fixing, the operator can ask for it in a one-to-one chat.';

/** What a caller hears when the memory backend in use keeps no notes files. */
const NOTES_UNSUPPORTED_MESSAGE =
  'The memory backend in use keeps no notes files, only your main memory. Nothing was saved.';

/**
 * Turn a refusal from the engine into something a caller can act on.
 *
 * Every branch is a REFUSAL, never a partial write — the engine checks the cap
 * and the match before it writes anything — so "nothing was saved" is true in
 * all of them and each says so.
 *
 * @param err - Whatever the write threw.
 */
export function memoryWriteRefusal(err: unknown): MemoryWriteOutcome {
  if (err instanceof MemoryMatchError) {
    return { saved: false, error: err.message, code: err.kind, nearMatches: err.nearMatches };
  }
  if (err instanceof MemoryNoteShapeError) {
    return { saved: false, error: err.message, code: 'multi-line' };
  }
  if (err instanceof MemoryTextRefusedError) {
    return { saved: false, error: err.message, code: err.kind };
  }
  if (err instanceof MemoryHeldError) {
    return { saved: false, error: err.message, code: 'outsider-held' };
  }
  if (err instanceof MemoryNoteError) {
    return { saved: false, error: err.message, code: err.kind };
  }
  if (err instanceof MemoryUnsupportedError) {
    return { saved: false, error: NOTES_UNSUPPORTED_MESSAGE, code: 'notes-unsupported' };
  }
  if (err instanceof MemoryCapExceededError) {
    return { saved: false, error: err.message, code: 'too-big', limit: err.maxChars };
  }
  if (err instanceof MemoryIOError) {
    return { saved: false, error: err.message, code: 'io' };
  }
  // Anything else is unexpected, and the turn still must not die over a notes
  // file. The message is the engine's own, which is written for a reader.
  return {
    saved: false,
    error: err instanceof Error ? err.message : 'Your memory file could not be saved.',
    code: 'io',
  };
}
