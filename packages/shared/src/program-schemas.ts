/**
 * The wire shapes of a program: one of a person's API keys, with the level, the
 * "Trust its words" switch and the reach its owner set for it (spec
 * `send-to-an-agent` §8, DOR-5313). The four `program.*` capabilities answer
 * with these, and the CLI reads them.
 *
 * A program's key is shown once, in {@link ProgramCreatedSchema}'s `key`, and
 * never again: no list, update or error carries it, nor its first characters.
 *
 * A program's claims on work (DOR-5463) answer with the shapes at the end.
 *
 * @module shared/program-schemas
 */
import { z } from 'zod';
import { PageQuerySchema, nextCursorOutput } from './paging.js';
import { isNoLooserThan } from './permission-semantics.js';
import { CLAIM_NOTE_MAX_LENGTH, parseWorkItemRef } from './work-graph-reads.js';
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
  .describe(
    'Which chats it may read: `own` its own conversations, `all` every chat on this computer.'
  );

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
  files: z
    .boolean()
    .nullable()
    .describe(
      'Whether its owner turned on Files on this computer; null when never asked, which counts ' +
        'as off. A key at Full autonomy that reads all chats has files either way.'
    ),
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

/** What a write says when it turns files on for a key that reads only its own chats. */
export const PROGRAM_FILES_NEED_ALL_CHATS =
  'Files on this computer needs All chats. Set What it may read to All chats too.';

/** The switch a write turns on or off. */
const ProgramFilesSchema = z
  .boolean()
  .describe(
    'Files on this computer: whether it may read files, list folders, add agents, and start ' +
      'chats in any folder DorkOS can open. Needs `all` reach.'
  );

/** `program.create`'s input. */
export const ProgramCreateInputSchema = z
  .strictObject({
    name: ProgramNameSchema,
    level: ProgramLevelSchema.nullable()
      .optional()
      .describe('Its level; left out or null for Read only, the lowest.'),
    wordsTrusted: z
      .boolean()
      .optional()
      .describe('Whether its messages count as the owner’s own. Off unless set.'),
    reach: ProgramReachSchema.optional().describe('What it may read; `own` unless set.'),
    files: ProgramFilesSchema.optional(),
  })
  .refine((input) => input.files !== true || input.reach === 'all', {
    message: PROGRAM_FILES_NEED_ALL_CHATS,
    path: ['files'],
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
    files: ProgramFilesSchema.optional(),
  })
  .refine(
    (input) =>
      input.name !== undefined ||
      input.level !== undefined ||
      input.wordsTrusted !== undefined ||
      input.reach !== undefined ||
      input.files !== undefined,
    { message: 'Say what to change: a name, a level, Trust its words, a reach or files.' }
  )
  .refine((input) => input.files !== true || input.reach !== 'own', {
    message: PROGRAM_FILES_NEED_ALL_CHATS,
    path: ['files'],
  });

/** One {@link ProgramUpdateInputSchema}. */
export type ProgramUpdateInput = z.infer<typeof ProgramUpdateInputSchema>;

/** `program.revoke`'s input. */
export const ProgramRevokeInputSchema = z.strictObject({ programId: ProgramIdSchema });

/**
 * What the server says when the command line's own key would be raised or
 * trusted (spec §7.4), word for word; the app shows it in that key's sheet.
 */
export const PROGRAM_SAVED_KEY_LINE =
  'This is the command line’s own key. Make a separate key to do more.';

/** One thing a change gives a program that it doesn't have now. */
export type ProgramGain = 'level' | 'wordsTrusted' | 'reach' | 'files';

/**
 * What a change gives a program that it doesn't have, decided from the
 * program as stored: a looser level, Trust its words turned on, a reach
 * widened from its own conversations to all chats, or Files on this computer
 * turned on. The one list the server's
 * "Confirm it's you" hold and the app's sheet both read, so what is held and
 * what the sheet names can't drift apart.
 *
 * @param stored - The program as stored now.
 * @param change - The change asked for: only the fields it names.
 */
export function programGains(
  stored: Pick<ProgramView, 'level' | 'wordsTrusted' | 'reach' | 'files'>,
  change: {
    level?: ProgramLevel | null;
    wordsTrusted?: boolean;
    reach?: ProgramReach;
    files?: boolean;
  }
): ProgramGain[] {
  const lowest = PROGRAM_LEVELS['Read only'];
  const gains: ProgramGain[] = [];
  if (
    change.level !== undefined &&
    !isNoLooserThan(stored.level ?? lowest, change.level ?? lowest)
  ) {
    gains.push('level');
  }
  if (change.wordsTrusted === true && !stored.wordsTrusted) gains.push('wordsTrusted');
  if (change.reach === 'all' && stored.reach === 'own') gains.push('reach');
  if (change.files === true && stored.files !== true) gains.push('files');
  return gains;
}

/**
 * Whether Full autonomy gives a program files whatever its switch says: at
 * Full, for a key that reads all chats. Never saved, so a key whose level is
 * lowered goes back to its own switch.
 *
 * @param program - Its level and reach.
 */
export function fullIncludesFiles(program: Pick<ProgramView, 'level' | 'reach'>): boolean {
  return program.reach === 'all' && programLevelName(program.level) === 'Full autonomy';
}

// === A program's claims on work (DOR-5463) ===

/** The ticket or pull request a program claims, as a person writes it. */
export const ProgramClaimRefSchema = z
  .string()
  .min(1)
  .max(300)
  .refine((value) => parseWorkItemRef(value) !== null, {
    message: 'Name a ticket (DOR-1234) or a pull request (owner/repo#42 or PR #42).',
  })
  .describe('The ticket (DOR-1234) or pull request (owner/repo#42 or PR #42).');

/** A program's claim on a ticket or pull request, as the program that holds it reads it. */
export const ProgramClaimSchema = z
  .object({
    /** The ticket or pull request, in its canonical spelling. */
    ref: z.string(),
    /** What the program said it is doing, or null. */
    note: z.string().nullable(),
    /** When it was claimed (ISO 8601). */
    claimedAt: z.string(),
    /** When the program last made a call DorkOS verified (ISO 8601). */
    lastSeenAt: z.string(),
    /** When it lapses, two hours after that, unless the program calls again (ISO 8601). */
    lapsesAt: z.string(),
  })
  .openapi('ProgramClaim');

/** A program's claim. */
export type ProgramClaim = z.infer<typeof ProgramClaimSchema>;

/**
 * Another live holder of the same item, outside the caller's claim space: a
 * chat or a program, and the day its claim began. Never which chat, which
 * program, or its note.
 */
export const OtherClaimHolderSchema = z
  .object({
    /** A chat or a program holds it. */
    holder: z.enum(['chat', 'program']),
    /** The day its claim began (`YYYY-MM-DD`). */
    startDay: z.string(),
    /** How to say who holds it. */
    label: z.enum(['a chat', 'a program key']),
  })
  .openapi('OtherClaimHolder');

/** Another live holder of an item. */
export type OtherClaimHolder = z.infer<typeof OtherClaimHolderSchema>;

/** What `work-claims.create_program_claim` takes. */
export const ProgramClaimCreateInputSchema = z.strictObject({
  ref: ProgramClaimRefSchema,
  note: z
    .string()
    .max(CLAIM_NOTE_MAX_LENGTH)
    .optional()
    .describe(
      'What you are doing, shown only to the owner. Claiming again without one keeps it; an empty one clears it.'
    ),
});

/** What `work-claims.create_program_claim` answers. */
export const ProgramClaimCreatedSchema = z.object({
  /** True when this program already held it, and claiming again renewed it. */
  renewed: z.boolean(),
  /** The claim. */
  claim: ProgramClaimSchema,
  /** The other live holders of the item: none of them blocks this claim. */
  others: z.array(OtherClaimHolderSchema),
});

/** A program's claim, as it was taken or renewed. */
export type ProgramClaimCreated = z.infer<typeof ProgramClaimCreatedSchema>;

/** What `work-claims.delete_program_claim` takes. */
export const ProgramClaimDeleteInputSchema = z.strictObject({ ref: ProgramClaimRefSchema });

/** One page of a program's own live claims, newest first. */
export const ProgramClaimListPageSchema = z.object({
  /** The claims. */
  claims: z.array(ProgramClaimSchema),
  /** Pass as `cursor` for the next page; null on the last one. */
  nextCursor: nextCursorOutput,
});

/** One page of a program's claims. */
export type ProgramClaimListPage = z.infer<typeof ProgramClaimListPageSchema>;
