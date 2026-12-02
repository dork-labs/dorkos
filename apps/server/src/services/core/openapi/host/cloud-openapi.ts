/**
 * The DorkOS account routes the app still calls by hand, in the API document:
 * organizations and seats, the credits view and its notices (`routes/cloud.ts`),
 * and the hosted spaces and their moves (`routes/cloud-communities.ts`). These
 * entries describe what the routes answer; they validate nothing.
 *
 * Nothing here names a plan or an amount. A refusal the service described is
 * passed through in the service's own words, inside a `200` answer
 * (`cloud-write-refusals.ts` says why).
 *
 * @module services/core/openapi/host/cloud-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  CommunityMoveReportSchema,
  MemberSchema,
  OrgSchema,
  SeatSchema,
} from '@dork-labs/cloud-api';
import { INTERNAL_ERROR_RESPONSE, problemResponse } from '../problem-openapi.js';
import type * as account from '../../cloud/cloud-account-schemas.js';

const TAGS = ['Cloud'];

/*
 * The refusals and the hosted space are written out again here, because `core/openapi` may not
 * import `core/cloud` at run time. The `typeof` types keep each one equal to the shape the
 * account capabilities answer (`cloud-account-schemas.ts`): a drift fails to compile.
 */

/** The service's own refusal, in its own words. */
const CloudProblemSchema = z
  .looseObject({
    code: z.string(),
    status: z.number().int(),
    title: z.string(),
    detail: z.string().optional(),
    requiredPlanDisplayName: z.string().optional(),
    actionUrl: z.string().optional(),
    actionLabel: z.string().optional(),
  })
  .describe('The service’s own refusal, in its own words.');

/** Handing a seat back: the seat as it now stands, or a refusal. */
const CloudSeatActionSchema: typeof account.CloudSeatActionSchema = z.union([
  z.object({
    ok: z.literal(true),
    seat: z.looseObject({}).optional().describe('The seat, as the service sent it.'),
  }),
  z.object({ ok: z.literal(false), problem: CloudProblemSchema }),
  z.object({ ok: z.literal(false), message: z.string() }),
]);

/** The options of a hosted-space write: the space, then its two refusals. */
type SpaceWrite = (typeof account.SpaceRestoreSchema)['options'];

/** A hosted space, as the service sent it. */
const HostedSpaceSchema: SpaceWrite[0]['shape']['community'] = z
  .looseObject({ communityId: z.string(), name: z.string() })
  .describe('The hosted space, as the service sent it.');

const mayExist = z.literal(true).optional().describe('The write may still have gone through.');

/** What a hosted-space write says when it did not happen, with HTTP 200. */
const SpaceRefusals: readonly [SpaceWrite[1], SpaceWrite[2]] = [
  z.object({ ok: z.literal(false), problem: CloudProblemSchema, mayExist }),
  z.object({ ok: z.literal(false), message: z.string(), mayExist }),
];

/** What a read answers when this computer is not linked, or the service does not serve it. */
const Unavailable = z.object({ available: z.literal(false) });

/** A read the service could not answer. */
const UNREACHABLE_502 = {
  502: problemResponse(
    '`upstream_unavailable`: the DorkOS account could not be reached, or answered with an error. ' +
      'Nothing from its answer is passed on'
  ),
};

/** The owner bar every account write here runs first (`routes/cloud-owner-bar.ts`). */
const OWNER_ONLY_403 = {
  403: problemResponse(
    'Only the owner of this DorkOS may do this: never an agent (`person_only`), and with ' +
      'login on never an API key or another signed-in account (`owner_only`)'
  ),
};

/** Said on every route under `/api/cloud/communities`. */
const SPACES =
  'Behind the spaces experiment: while it is off this route answers 404 `spaces_disabled`. ' +
  'Every answer is sent `Cache-Control: no-store`. ';

const json = (schema: z.ZodType, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

/** One move, as the service reports it, plus how the upload from this computer is going. */
const CloudMoveSchema = z.object({
  moveId: z.string(),
  communityId: z
    .string()
    .describe('The new space the export fills. Gone once a move has failed or been cancelled.'),
  communityUrl: z.string().describe('The new space’s link.'),
  name: z.string(),
  state: z
    .string()
    .describe(
      'Where the move is: `awaiting_upload`, `importing`, `ready`, `failed`, `cancelled` or ' +
        '`claimed`. A state this release does not know reads as `unrecognised`.'
    ),
  failureCode: z
    .string()
    .nullable()
    .describe('Why the move failed; always set when it failed. Unknown codes read `unrecognised`.'),
  report: CommunityMoveReportSchema.nullable().describe(
    'What the export holds, in counts and sizes, once it has been read. Null before then.'
  ),
  pollAfterMs: z
    .number()
    .int()
    .nullable()
    .describe('How long to wait before reading the move again. Null once it has finished.'),
  updatedAt: z.string(),
  upload: z
    .object({
      state: z.enum(['sending', 'sent', 'failed']),
      sentBytes: z.number().int(),
      totalBytes: z.number().int(),
      failure: z.enum(['rejected', 'interrupted', 'expired']).nullable(),
    })
    .nullable()
    .describe(
      'This computer sending the export on, kept in memory only: null when it sends nothing ' +
        'for this move, and after a restart.'
    ),
});

/** What a move write answers: the move as it now stands, or a refusal. */
const CloudMoveWriteSchema = z.union([
  z.object({ ok: z.literal(true), move: CloudMoveSchema }),
  ...SpaceRefusals,
]);

/** `GET /api/cloud/credits`: whether credits can be chosen, and what is owed the person. */
const CreditsStatusSchema = z.object({
  enabled: z.boolean().describe('Whether DorkOS credits can be chosen here: linked and not off.'),
  killed: z.boolean().describe('Whether credits are switched off on this server.'),
  linked: z.boolean(),
  ready: z.boolean().describe('Whether a live credits token is held. Never the token itself.'),
  runtimes: z
    .object({
      'claude-code': z.enum(['wired', 'follow-up']),
      opencode: z.enum(['wired', 'follow-up']),
      codex: z.enum(['wired', 'follow-up']),
      doe: z.enum(['wired', 'follow-up']),
    })
    .describe('Whether credits reach each runtime yet.'),
  defaults: z
    .record(
      z.string(),
      z.object({
        runsOn: z.enum(['credits', 'own-sign-in']),
        chosenBy: z.enum(['default', 'user']),
      })
    )
    .optional()
    .describe(
      'Each runtime’s recorded choice, and who made it. A runtime with none runs on its own ' +
        'sign-in.'
    ),
  notices: z
    .array(
      z.union([
        z.object({ kind: z.literal('filled'), runtimes: z.array(z.string()) }),
        z.object({ kind: z.literal('offer') }),
        z.object({ kind: z.literal('signed-in'), runtime: z.string() }),
      ])
    )
    .optional()
    .describe('Notices the app owes the person, each shown until they act on it.'),
  readiness: z
    .enum(['unlinked', 'linked', 'needs-card', 'ready', 'refused'])
    .optional()
    .describe('How far a link has got towards running the DorkOS runtime on credits.'),
});

const orgParams = z.object({ orgId: z.string().describe('The organization’s id.') });
const moveParams = z.object({ moveId: z.string().describe('The move’s id.') });

/** Organizations, seats and members (`routes/cloud.ts`). */
function registerSeatsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/cloud/orgs',
    operationId: 'cloud.list_orgs',
    tags: TAGS,
    summary: 'List the organizations this account belongs to',
    description:
      'The first page the service answers, passed on as it parsed. Any caller past the ' +
      'session gate may read it.',
    responses: {
      200: json(
        z.union([Unavailable, z.object({ available: z.literal(true), orgs: z.array(OrgSchema) })]),
        'The organizations, or `available: false` when this computer is not linked or the ' +
          'service does not serve them'
      ),
      ...UNREACHABLE_502,
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/cloud/orgs/{orgId}/seats',
    operationId: 'cloud.list_org_seats',
    tags: TAGS,
    summary: 'List one organization’s seats',
    description: 'The first page the service answers, passed on as it parsed.',
    request: { params: orgParams },
    responses: {
      200: json(
        z.union([
          Unavailable,
          z.object({ available: z.literal(true), seats: z.array(SeatSchema) }),
        ]),
        'The seats, or `available: false`'
      ),
      ...UNREACHABLE_502,
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/cloud/orgs/{orgId}/members',
    operationId: 'cloud.list_org_members',
    tags: TAGS,
    summary: 'List who could hold a person seat',
    description: 'One organization’s members: the first page the service answers.',
    request: { params: orgParams },
    responses: {
      200: json(
        z.union([
          Unavailable,
          z.object({ available: z.literal(true), members: z.array(MemberSchema) }),
        ]),
        'The members, or `available: false`'
      ),
      ...UNREACHABLE_502,
    },
  });
  registry.registerPath({
    method: 'delete',
    path: '/api/cloud/seats/{seatId}/assignment',
    operationId: 'cloud.release_seat',
    tags: TAGS,
    summary: 'Hand a seat back',
    description:
      'Hands the seat back to its organization; the service ends its assignment. A refusal ' +
      'answers 200 with `ok: false`: ' +
      'the service’s own words in `problem`, or one sentence in `message` (not linked, or ' +
      'the account could not be reached).',
    request: { params: z.object({ seatId: z.string().describe('The seat’s id.') }) },
    responses: {
      200: json(CloudSeatActionSchema, 'Handed back, or why not'),
      ...OWNER_ONLY_403,
    },
  });
}

/** The credits view and its notices (`routes/cloud.ts`). */
function registerCreditsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/cloud/credits',
    operationId: 'cloud.get_credits',
    tags: TAGS,
    summary: 'Read whether DorkOS credits can be chosen here',
    description:
      'Which runtimes credits reach, who chose them as a default, and the notices owed about ' +
      'choices made for the person. Carries no credential, address or amount.',
    responses: {
      200: json(CreditsStatusSchema, 'The credits view'),
      500: INTERNAL_ERROR_RESPONSE,
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/cloud/credits/undo-filled',
    operationId: 'cloud.undo_filled_credits',
    tags: TAGS,
    summary: 'Undo every credits default DorkOS chose',
    description:
      'Puts back every runtime DorkOS set to credits on a new link. The person’s own choices ' +
      'stay. Answers the credits view as it now stands.',
    responses: {
      200: json(CreditsStatusSchema, 'The credits view after the undo'),
      ...OWNER_ONLY_403,
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/cloud/credits/notices/dismiss',
    operationId: 'cloud.dismiss_credits_notice',
    tags: TAGS,
    summary: 'Dismiss a credits notice',
    description:
      'Settles one notice without changing any choice. Answers the credits view as it now stands.',
    request: {
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({
              kind: z.enum(['filled', 'offer', 'signed-in']),
              runtime: z
                .string()
                .min(1)
                .optional()
                .describe('For `signed-in`, the runtime the notice is about.'),
            }),
          },
        },
      },
    },
    responses: {
      200: json(CreditsStatusSchema, 'The credits view after the dismissal'),
      400: problemResponse(
        '`invalid_request` (the body names no notice) or `malformed_request` (it is not JSON)'
      ),
      ...OWNER_ONLY_403,
    },
  });
}

/** Hosted spaces and their moves (`routes/cloud-communities.ts`). */
function registerHostedSpacesOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/cloud/communities',
    operationId: 'cloud.list_hosted_communities',
    tags: TAGS,
    summary: 'List this account’s hosted spaces and moves',
    description:
      SPACES +
      'Every hosted space, every move the service still lists, and how many spaces the ' +
      'account may keep when the service says. No owner-claim link is ever in it.',
    responses: {
      200: json(
        z.union([
          Unavailable,
          z.object({
            available: z.literal(true),
            communities: z.array(HostedSpaceSchema),
            moves: z.array(CloudMoveSchema),
            allowance: z
              .object({
                maxCommunities: z.number().int().nullable(),
                usedCommunities: z.number().int().nullable(),
              })
              .nullable()
              .describe('How many hosted spaces the account may keep, when the service says.'),
          }),
        ]),
        'The spaces and moves, or `available: false` when this computer is not linked or the ' +
          'service does not serve them'
      ),
      ...UNREACHABLE_502,
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/cloud/communities/sign-in-hosts',
    operationId: 'cloud.get_community_sign_in_hosts',
    tags: TAGS,
    summary: 'List the space servers where the account signs a person in',
    description:
      'Bare origins. While the spaces experiment is off, only this route answers under ' +
      '`/api/cloud/communities`, and only about the official space’s server. Every answer is ' +
      'sent `Cache-Control: no-store`.',
    responses: {
      200: json(
        z.union([
          Unavailable,
          z.object({ available: z.literal(true), origins: z.array(z.string()) }),
        ]),
        'The origins, or `available: false` when this computer is not linked, the service does ' +
          'not offer this sign-in, or (spaces off) the official space’s server is not among them'
      ),
      ...UNREACHABLE_502,
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/cloud/communities/moves/room',
    operationId: 'cloud.check_move_room',
    tags: TAGS,
    summary: 'Check that an export of this size fits on this computer',
    description:
      SPACES +
      'Asked before the export is sent. Nothing is held back for it: sending the file checks ' +
      'again. No room answers 200 with `ok: false` and a sentence a person can act on.',
    request: {
      query: z.object({
        bytes: z.string().regex(/^\d+$/).describe('The export’s size in bytes.'),
      }),
    },
    responses: {
      200: json(z.union([z.object({ ok: z.literal(true) }), ...SpaceRefusals]), 'Fits, or why not'),
      400: problemResponse('`invalid_request`: `bytes` is not a size'),
      500: INTERNAL_ERROR_RESPONSE,
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/cloud/communities/moves/{moveId}',
    operationId: 'cloud.get_move',
    tags: TAGS,
    summary: 'Read one move',
    description: SPACES + 'Read from the service every time.',
    request: { params: moveParams },
    responses: {
      200: json(
        z.union([Unavailable, z.object({ available: z.literal(true), move: CloudMoveSchema })]),
        'The move, or `available: false` when this computer is not linked or the service does ' +
          'not have it'
      ),
      ...UNREACHABLE_502,
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/cloud/communities/moves/{moveId}/cancel',
    operationId: 'cloud.cancel_move',
    tags: TAGS,
    summary: 'Cancel a move that is not ready yet',
    description:
      SPACES +
      'While linked, this computer stops sending the export first, whatever the service ' +
      'answers. A refusal answers 200 with `ok: false`.',
    request: { params: moveParams },
    responses: {
      200: json(CloudMoveWriteSchema, 'The move as it now stands, or why it was not cancelled'),
      ...OWNER_ONLY_403,
    },
  });
}

/**
 * Register the DorkOS account routes the app calls by hand: organizations and
 * seats, credits, and hosted spaces with their moves.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerCloudOpenApi(registry: OpenAPIRegistry): void {
  registerSeatsOpenApi(registry);
  registerCreditsOpenApi(registry);
  registerHostedSpacesOpenApi(registry);
}
