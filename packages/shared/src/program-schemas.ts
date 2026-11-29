/**
 * The wire shapes of a program: one of a person's API keys, with the level, the
 * "Trust its words" switch and the reach its owner set for it (spec
 * `send-to-an-agent` §8, DOR-5313). The four `program.*` capabilities answer
 * with these, and the CLI reads them.
 *
 * A program's key is shown once, in {@link ProgramCreatedSchema}'s `key`, and
 * never again: no list, update or error carries it, nor its first characters.
 *
 * @module shared/program-schemas
 */
import { z } from 'zod';
import { PageQuerySchema, nextCursorOutput } from './paging.js';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/**
 * The longest name a program may have: what Better Auth's api-key plugin
 * accepts for a key's name (its `maximumNameLength`, 32 by default), so every
 * door that names a key holds the same limit.
 */
export const PROGRAM_NAME_MAX = 32;

/** A program's level by name, the names an agent's Files & commands picker uses. */
export type ProgramLevelName = 'Read only' | 'Ask first' | 'Act' | 'Full autonomy';

/**
 * A program's level as a person reads it: the Files & commands picker's names,
 * word for word (`stopLabel` in the client's trust dial), plus "Read only" for
 * the lowest level, which reads and changes nothing. A level between two stops
 * reads as the stop its asking matches.
 *
 * @param level - A level, or `null` for the lowest.
 */
export function programLevelName(level: ProgramLevel | null): ProgramLevelName {
  if (level === null || level.reach === 'read') return 'Read only';
  if (level.asks === 'always') return 'Ask first';
  return level.asks === 'when-risky' ? 'Act' : 'Full autonomy';
}

/**
 * A program's level: how often its turns ask and how far they reach, the shape
 * a turn's ceiling takes. `null` in a program's view is the lowest level,
 * `{ asks: 'always', reach: 'read' }`, which every program has until its owner
 * sets one.
 */
export const ProgramLevelSchema = z
  .strictObject({
    asks: z.enum(['always', 'when-risky', 'never']).describe('How often its turns ask first.'),
    reach: z.enum(['read', 'edit', 'workspace', 'everything']).describe('How far its turns reach.'),
  })
  .describe('How far a program’s turns may go. The agent’s own level is always a bound too.');

/** One {@link ProgramLevelSchema}. */
export type ProgramLevel = z.infer<typeof ProgramLevelSchema>;

/** What a program may read: its own conversations, or all chats (spec §8.7). */
export const ProgramReachSchema = z
  .enum(['own', 'all'])
  .describe('What it may read: `own` its own conversations, `all` every chat.');

/** One {@link ProgramReachSchema}. */
export type ProgramReach = z.infer<typeof ProgramReachSchema>;

/** A program's name, as its owner gave it. */
const ProgramNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(PROGRAM_NAME_MAX)
  .describe('What the owner calls it.');

/** A program's id: its key's record id, never the key. */
const ProgramIdSchema = z.string().min(1).max(200).describe('The program: its key’s record id.');

/** One program, as its owner sees it. Never its key, nor the key's first characters. */
export const ProgramViewSchema = z.object({
  programId: ProgramIdSchema,
  name: z.string().describe('What the owner calls it.'),
  level: ProgramLevelSchema.nullable().describe(
    'The level its owner set; null for the lowest level, every action past reading waits.'
  ),
  wordsTrusted: z.boolean().describe('Whether its messages count as the owner’s own.'),
  reach: ProgramReachSchema,
  carriedOver: z
    .boolean()
    .describe('True while its reach is still the `all` an upgrade kept for it, not one chosen.'),
  savedKey: z
    .boolean()
    .describe('True for the command line’s own saved key, which always runs at the lowest level.'),
  enabled: z.boolean().describe('False for a key turned off; it is refused on every call.'),
  createdAt: z.string().describe('When the key was made. ISO 8601.'),
  expiresAt: z.string().nullable().describe('When the key stops working, or null for never.'),
});

/** One {@link ProgramViewSchema}. */
export type ProgramView = z.infer<typeof ProgramViewSchema>;

/** The placeholder the API document shows for a new key. Never a real-looking key. */
export const PROGRAM_KEY_EXAMPLE = '<shown once>';

/** `program.create`'s answer: the program, and its key, this once. */
export const ProgramCreatedSchema = ProgramViewSchema.extend({
  key: z
    .string()
    .describe('The key, shown this once and never again. Send it as `Authorization: Bearer <key>`.')
    .openapi({ readOnly: true, 'x-sensitive': true, example: PROGRAM_KEY_EXAMPLE }),
});

/** One {@link ProgramCreatedSchema}. */
export type ProgramCreated = z.infer<typeof ProgramCreatedSchema>;

/** `program.create`'s input. */
export const ProgramCreateInputSchema = z.strictObject({
  name: ProgramNameSchema,
  level: ProgramLevelSchema.nullable()
    .optional()
    .describe('Its level; left out or null for the lowest level.'),
  wordsTrusted: z
    .boolean()
    .optional()
    .describe('Whether its messages count as the owner’s own. Off unless set.'),
  reach: ProgramReachSchema.optional().describe('What it may read; `own` unless set.'),
});

/** One {@link ProgramCreateInputSchema}. */
export type ProgramCreateInput = z.infer<typeof ProgramCreateInputSchema>;

/** `program.list`'s input: a page query. */
export const ProgramListInputSchema = PageQuerySchema;

/** `program.list`'s answer: one page, newest made first. */
export const ProgramListPageSchema = z.object({
  programs: z.array(ProgramViewSchema),
  nextCursor: nextCursorOutput,
});

/** One {@link ProgramListPageSchema}. */
export type ProgramListPage = z.infer<typeof ProgramListPageSchema>;

/** `program.update`'s input: the program, and at least one thing to change. */
export const ProgramUpdateInputSchema = z
  .strictObject({
    programId: ProgramIdSchema,
    name: ProgramNameSchema.optional(),
    level: ProgramLevelSchema.nullable()
      .optional()
      .describe('Its new level; null for the lowest level.'),
    wordsTrusted: z.boolean().optional().describe('Whether its messages count as the owner’s own.'),
    reach: ProgramReachSchema.optional(),
  })
  .refine(
    (input) =>
      input.name !== undefined ||
      input.level !== undefined ||
      input.wordsTrusted !== undefined ||
      input.reach !== undefined,
    { message: 'Say what to change: a name, a level, Trust its words or a reach.' }
  );

/** One {@link ProgramUpdateInputSchema}. */
export type ProgramUpdateInput = z.infer<typeof ProgramUpdateInputSchema>;

/** `program.revoke`'s input. */
export const ProgramRevokeInputSchema = z.strictObject({ programId: ProgramIdSchema });
