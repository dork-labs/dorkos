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

/** A program's level by name: "Read only", then the agent Files & commands picker's three. */
export type ProgramLevelName = 'Read only' | 'Ask first' | 'Act' | 'Full autonomy';

/**
 * The four levels a program may have, each one fixed pair of how often its
 * turns ask and how far they reach. "Read only" is the lowest, which every
 * program has until its owner sets one; the other three are the agent Files &
 * commands picker's stops, word for word and pair for pair
 * (`CANONICAL_TRUST_STOPS` in the client's trust dial). No pair in between is
 * a program's level, so a name never hides a reach.
 */
export const PROGRAM_LEVELS = {
  'Read only': { asks: 'always', reach: 'read' },
  'Ask first': { asks: 'always', reach: 'edit' },
  Act: { asks: 'when-risky', reach: 'edit' },
  'Full autonomy': { asks: 'never', reach: 'everything' },
} as const satisfies Record<ProgramLevelName, { asks: string; reach: string }>;

/** One named level as its exact pair, described for the API document. */
function namedLevel<L extends { readonly asks: string; readonly reach: string }>(
  name: ProgramLevelName,
  level: L,
  what: string
) {
  return z
    .strictObject({
      asks: z.literal(level.asks as L['asks']),
      reach: z.literal(level.reach as L['reach']),
    })
    .describe(`${name}: ${what}`);
}

/**
 * A program's level: one of the four named levels, as the pair a turn's
 * ceiling takes. Any other pair is refused. `null` in a program's view is
 * "Read only".
 */
export const ProgramLevelSchema = z
  .union(
    [
      namedLevel(
        'Read only',
        PROGRAM_LEVELS['Read only'],
        'reads and answers; every action past reading waits.'
      ),
      namedLevel('Ask first', PROGRAM_LEVELS['Ask first'], 'asks before it changes anything.'),
      namedLevel('Act', PROGRAM_LEVELS.Act, 'gets on with the work and stops for the risky parts.'),
      namedLevel(
        'Full autonomy',
        PROGRAM_LEVELS['Full autonomy'],
        'edits files and runs commands without asking.'
      ),
    ],
    { error: 'Use one of the four levels: Read only, Ask first, Act or Full autonomy.' }
  )
  .describe('How far a program’s turns may go. The agent’s own level is always a bound too.');

/** One {@link ProgramLevelSchema}. */
export type ProgramLevel = z.infer<typeof ProgramLevelSchema>;

/**
 * A program's level by name: exact, since each name is one pair.
 *
 * @param level - A level, or `null` for "Read only".
 */
export function programLevelName(level: ProgramLevel | null): ProgramLevelName {
  if (level === null) return 'Read only';
  const names = Object.keys(PROGRAM_LEVELS) as ProgramLevelName[];
  return (
    names.find(
      (name) =>
        PROGRAM_LEVELS[name].asks === level.asks && PROGRAM_LEVELS[name].reach === level.reach
    ) ?? 'Read only'
  );
}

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
    'The level its owner set; null for Read only, the lowest, where every action past reading waits.'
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
  lastUsedRemotelyAt: z
    .string()
    .nullable()
    .optional()
    .describe(
      'When a remote tool last used the key over MCP from another device, ISO 8601, or null for ' +
        'never. On the list only.'
    ),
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
    .describe('Its level; left out or null for Read only, the lowest.'),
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
      .describe('Its new level; null for Read only, the lowest.'),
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
