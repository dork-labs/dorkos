/**
 * The prompt text blocks a turn on another computer reads (spec
 * `space-computer-contract` §5.2; the lead's ruling on W15). Their words are
 * the space side's (step 6 §5.3, C18): the home builds each with the very
 * code that builds it for a turn on this Mac (the agent facts port's
 * renderers), and `turn.start` carries the text as built. The computer never
 * builds one.
 *
 * Each block has a cap of its own on its encoded bytes
 * ({@link TURN_PROMPT_BLOCK_CAPS}); a start whose block passes its cap is
 * refused, naming the block and the cap. Nothing is ever cut short.
 *
 * The agent's memory (`memory`) rides only to the computer the agent is
 * placed on; the home leaves it out of a start for any other computer.
 *
 * @module shared/wire/turn-prompt
 */
import { z } from 'zod';
import { MemorySnapshotSchema } from '../memory-provider.js';

/** Each block's cap, in bytes of its encoded JSON. Together under the prompt facts' 49,152. */
export const TURN_PROMPT_BLOCK_CAPS = {
  /** The agent's memory snapshot and its notes line. */
  memory: 28_672,
  /**
   * The scheduler frame a task run is told (`taskAppend`). A valid task's
   * frame with every bounded field at its most (a 64-byte name, 20 approved
   * reads with 128-byte ids) is 10,490 bytes on demand, so this leaves a cron
   * of up to 271 bytes. A task's cron has no cap of its own.
   */
  taskAppend: 10_752,
  /** The turn's document events, rendered and fenced (`renderDocEvents`). */
  docEvents: 8_192,
  /** The clause naming what carries no outsider mark in the home's boot (`unmarkedTurnClause`). */
  unmarkedTurnClause: 1_024,
} as const;

/** One prompt block, by name. See {@link TURN_PROMPT_BLOCK_CAPS}. */
export type TurnPromptBlockName = keyof typeof TURN_PROMPT_BLOCK_CAPS;

/** The prompt text blocks, as the home built them for this turn. */
export const TurnPromptBlocksSchema = z.strictObject({
  /** Only for the computer the agent is placed on. */
  memory: z
    .strictObject({
      snapshot: MemorySnapshotSchema,
      /** The one line pointing at the agent's notes files, or `''`. */
      notesLine: z.string(),
    })
    .optional(),
  /** Only for a task run. */
  taskAppend: z.string().optional(),
  /** Only for a turn that carries document events. */
  docEvents: z.string().optional(),
  unmarkedTurnClause: z.string(),
});

/** See {@link TurnPromptBlocksSchema}. */
export type TurnPromptBlocks = z.infer<typeof TurnPromptBlocksSchema>;
