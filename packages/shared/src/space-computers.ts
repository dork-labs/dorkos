/**
 * The computer record's public shapes (spec `space-computer-contract` §8,
 * step W5, DOR-5168): what a link code makes a computer, the record's id and
 * its events, and the views `space-computers.list`, `space-computers.get` and
 * `space-computers.rename` answer with.
 *
 * **What a code makes, and its role.** A code names what the computer that
 * redeems it becomes ({@link LinkCodeTarget}), with no default; its role
 * follows from that, by one fixed table ({@link ROLE_OF_LINK_CODE}), never from
 * what the computer sends. A Mac linking to a hub for the chat operations gets
 * no record: it is a home of its own, not a computer this space's agents run
 * on. No code makes the home's own record.
 *
 * **Who sees what.** A person reads every field. Every other caller (an agent,
 * a program key, a call with no caller) reads the allow-listed fields of
 * {@link SPACE_COMPUTER_SHARED_FIELDS} only. No view carries a hash, a key,
 * the pipe a computer linked over or an address.
 *
 * @module shared/space-computers
 */
import { z } from 'zod';
import { PageQuerySchema, nextCursorOutput } from './paging.js';
import { RelayAdvertisedFeaturesSchema, RelayDisplayNameSchema } from './session-relay.js';
import type { ComputerRole } from './wire/link.js';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/** What a computer is to the space; the machine store's `SPACE_COMPUTER_KINDS`, pinned to it. */
export const SPACE_COMPUTER_KINDS = ['own', 'added', 'local-sealed', 'cloud'] as const;

/** One of {@link SPACE_COMPUTER_KINDS}. */
export const SpaceComputerKindSchema = z
  .enum(SPACE_COMPUTER_KINDS)
  .describe(
    '`own`: the home itself. `added`: a machine a person added. `local-sealed`: the sealed ' +
      'computer on this Mac. `cloud`: a cloud agent computer.'
  );

/** One of {@link SPACE_COMPUTER_KINDS}. */
export type SpaceComputerKind = z.infer<typeof SpaceComputerKindSchema>;

/**
 * What a link code makes the computer that redeems it, one closed type with no
 * default: a Mac linking for the chat operations, or an agent computer of one
 * kind. `own` is never one: no code makes the home's own record.
 */
export type LinkCodeTarget =
  | { readonly kind: 'chats' }
  | { readonly kind: 'added' }
  | { readonly kind: 'local-sealed' }
  | { readonly kind: 'cloud'; readonly cloudComputerId: string };

/** The kinds a link code can carry. */
export type LinkCodeKind = LinkCodeTarget['kind'];

/** The one fixed table a code's role is read from. */
export const ROLE_OF_LINK_CODE: Readonly<Record<LinkCodeKind, ComputerRole>> = Object.freeze({
  chats: 'computer',
  added: 'agent-computer',
  'local-sealed': 'agent-computer',
  cloud: 'agent-computer',
});

/** A cloud computer's id, as the public contract's `CloudComputerSchema.id` bounds it here. */
export const CloudComputerIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

/**
 * A link code's target checked whole: a kind from the closed list, a cloud
 * computer's id only on `cloud`, and nothing else.
 */
export const LinkCodeTargetSchema: z.ZodType<LinkCodeTarget> = z.union([
  z.strictObject({ kind: z.literal('chats') }),
  z.strictObject({ kind: z.literal('added') }),
  z.strictObject({ kind: z.literal('local-sealed') }),
  z.strictObject({ kind: z.literal('cloud'), cloudComputerId: CloudComputerIdSchema }),
]);

/** A record's id: a ULID the home minted. */
export const HOST_ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** A record's id, as a request names it. */
export const HostIdSchema = z
  .string()
  .regex(HOST_ID_PATTERN)
  .describe('The computer’s id: a ULID its home made when it linked.');

/** The prefix of a record's reference. */
const HOST_REF_PREFIX = 'dork:host:';

/** A record's reference, exactly `dork:host:` and its ULID, as a linked computer's row holds it. */
export const HostRefSchema = z
  .string()
  .regex(new RegExp(`^${HOST_REF_PREFIX}[0-9A-HJKMNP-TV-Z]{26}$`));

/**
 * A record's reference from its id.
 *
 * @param hostId - The record's ULID.
 */
export function hostRefOf(hostId: string): string {
  return `${HOST_REF_PREFIX}${hostId}`;
}

/**
 * A record's id from its reference, or `null` for anything not exactly one.
 *
 * @param ref - A `dork:host:` reference.
 */
export function hostIdOfRef(ref: string): string | null {
  return HostRefSchema.safeParse(ref).success ? ref.slice(HOST_REF_PREFIX.length) : null;
}

/** A computer's name, bounded as the link request bounds it. */
export const SpaceComputerNameSchema = RelayDisplayNameSchema.describe(
  'The name a person sees: 1 to 64 characters, no control or invisible character, no leading or ' +
    'trailing space.'
);

/** The features a computer's hello named, bounded as the hello bounds them. */
export const SpaceComputerFeaturesSchema = RelayAdvertisedFeaturesSchema;

/** The DorkOS version a computer's hello named. */
export const SpaceComputerAppVersionSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[0-9A-Za-z.+-]+$/);

/** The events a record keeps, each a fixed code. Later steps add theirs. */
export const SPACE_COMPUTER_EVENT_CODES = [
  'linked',
  'relinked',
  'unlinked',
  'renamed',
  // Made by the boot's repair, never from a code (W5).
  'repaired',
  // A second copy dialled while the first was heard: once per run of refusals (W7).
  'duplicate',
  // A Mac home's key is gone while this computer is linked to it: link it again (W6).
  'home-key-lost',
  // The computer was refused by an address it took for its home, `count` times
  // since `at`, as it reported once it reached its home again (W6).
  'home-refused',
  // Its reports came ahead of the home's clock, so the home kept them waiting: once per run (W17).
  'clock-ahead',
  // An agent placed there had no runner lease with no move under way, `count` times since `at` (W18).
  'no-runner-lease',
  // The computer stopped `count` chats since `at` because an agent's runner lease ran out
  // there, or because the computer had slept or could not read its clock, as it reported (W18).
  'lease-lapsed',
  'lease-slept',
  'lease-clock-unreadable',
] as const;

/** The events that fold into one with a count. */
const COUNTED_EVENT_CODES: readonly string[] = [
  'home-refused',
  'no-runner-lease',
  'lease-lapsed',
  'lease-slept',
  'lease-clock-unreadable',
];

/** Most events one record keeps; the oldest go first. */
export const SPACE_COMPUTER_MAX_EVENTS = 50;

/** Most times one counted event counts; a longer run reads as this many. */
export const SPACE_COMPUTER_MAX_REFUSAL_COUNT = 1_000_000;

/** One notable event: a fixed code and when, and for a counted code how many. No text from anywhere. */
export const SpaceComputerEventSchema = z
  .strictObject({
    code: z.enum(SPACE_COMPUTER_EVENT_CODES),
    at: z.string().datetime(),
    count: z.number().int().min(1).max(SPACE_COMPUTER_MAX_REFUSAL_COUNT).optional(),
  })
  .refine((event) => (event.count !== undefined) === COUNTED_EVENT_CODES.includes(event.code), {
    message: 'only a counted event counts, and it always does',
    path: ['count'],
  });

/** One {@link SpaceComputerEventSchema}. */
export type SpaceComputerEvent = z.infer<typeof SpaceComputerEventSchema>;

/** An agent placed on a computer. */
export const SpaceComputerAgentSchema = z.object({
  agentId: z.string().describe('The agent’s id.'),
  placedAt: z.string().describe('When a person placed it there. ISO 8601.'),
});

/** A field only a person caller is answered with. */
const personOnly = (text: string) => `${text} Only for a person caller.`;

/**
 * One computer as a caller reads it. The fields a person alone reads are
 * optional and absent for every other caller.
 */
export const SpaceComputerViewSchema = z
  .object({
    hostId: HostIdSchema,
    name: z.string().describe('The name a person sees.'),
    kind: SpaceComputerKindSchema,
    cloudComputerId: z
      .string()
      .nullable()
      .describe('For a cloud computer, its id in DorkOS Cloud; otherwise null.'),
    linkedAt: z.string().describe('When it was linked (the home: when its record was made).'),
    unlinkedAt: z.string().nullable().describe('When it was unlinked; null while linked.'),
    lastSeenAt: z.string().nullable().describe('When it was last present; null before then.'),
    present: z
      .boolean()
      .describe(
        'Whether the computer has reported in the last 90 seconds. The home itself always is; a ' +
          'computer too old to report is present while it is connected.'
      ),
    features: z
      .array(z.string())
      .nullable()
      .describe('The features its last hello named; null before one.'),
    appVersion: z.string().nullable().describe('The DorkOS version its last hello named.'),
    agents: z
      .array(SpaceComputerAgentSchema)
      .describe('The agents placed on it. An agent placed nowhere runs on the home.'),
    channelComputerId: z
      .string()
      .optional()
      .describe(personOnly('The id the computer linked with, as `/api/hub/computers` names it.')),
    linkedBy: z
      .string()
      .nullable()
      .optional()
      .describe(personOnly('The account that made the link code; null when none did.')),
    events: z
      .array(SpaceComputerEventSchema)
      .optional()
      .describe(personOnly('Notable events, newest first, at most 50.')),
  })
  .openapi('SpaceComputer');

/** One {@link SpaceComputerViewSchema}. */
export type SpaceComputerView = z.infer<typeof SpaceComputerViewSchema>;

/** The fields every caller reads; the rest only a person does. */
export const SPACE_COMPUTER_SHARED_FIELDS = [
  'hostId',
  'name',
  'kind',
  'cloudComputerId',
  'linkedAt',
  'unlinkedAt',
  'lastSeenAt',
  'present',
  'features',
  'appVersion',
  'agents',
] as const satisfies readonly (keyof SpaceComputerView)[];

/** The fields only a person caller reads. */
export const SPACE_COMPUTER_PERSON_FIELDS = [
  'channelComputerId',
  'linkedBy',
  'events',
] as const satisfies readonly (keyof SpaceComputerView)[];

/** `space-computers.list`'s input: a page, and whether unlinked ones are on it. */
export const SpaceComputerListInputSchema = PageQuerySchema.extend({
  // A boolean from an MCP agent, or its spelling in a query string; never
  // z.coerce.boolean, which reads the string 'false' as true.
  includeUnlinked: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .describe('Include computers that were unlinked (`true`), or not (`false`, the default).'),
});

/** `space-computers.list`'s answer: one page, newest linked first. */
export const SpaceComputerListPageSchema = z.object({
  computers: z.array(SpaceComputerViewSchema),
  nextCursor: nextCursorOutput,
});

/** One {@link SpaceComputerListPageSchema}. */
export type SpaceComputerListPage = z.infer<typeof SpaceComputerListPageSchema>;

/** `space-computers.get`'s input. */
export const SpaceComputerGetInputSchema = z.object({ hostId: HostIdSchema });

/** `space-computers.rename`'s input: the computer and its new name. */
export const SpaceComputerRenameInputSchema = z.strictObject({
  hostId: HostIdSchema,
  name: SpaceComputerNameSchema,
});

/** The two phases a move under way is in; a finished move is not shown. */
export const AGENT_MOVE_PHASES = ['draining', 'placed'] as const;

/** An agent’s id, as a request names it. */
const PlacedAgentIdSchema = z.string().min(1).max(200).describe('The agent’s id.');

/** `agents.placement`'s input. */
export const AgentPlacementInputSchema = z.object({ agentId: PlacedAgentIdSchema });

/** `agents.place`'s input: the agent and the computer it goes to. */
export const AgentPlaceInputSchema = z.strictObject({
  agentId: PlacedAgentIdSchema,
  hostId: HostIdSchema.describe(
    'The computer the agent goes to, by its id; the home’s own id moves it back to the home.'
  ),
});

/** Where an agent runs, and its move while one is under way. */
export const AgentPlacementSchema = z
  .object({
    agentId: z.string().describe('The agent’s id.'),
    hostId: HostIdSchema.describe('The computer the agent runs on; the home when placed nowhere.'),
    move: z
      .object({
        toHostId: HostIdSchema.describe('The computer it goes to.'),
        phase: z
          .enum(AGENT_MOVE_PHASES)
          .describe(
            '`draining`: the old computer is giving the agent up, and nothing of the agent starts. ' +
              '`placed`: it runs on the new computer as soon as that computer says it is ready.'
          ),
        askedAt: z.string().describe('When a person asked for the move. ISO 8601.'),
      })
      .nullable()
      .describe('The move under way, or null.'),
  })
  .openapi('AgentPlacement');

/** One {@link AgentPlacementSchema}. */
export type AgentPlacement = z.infer<typeof AgentPlacementSchema>;
