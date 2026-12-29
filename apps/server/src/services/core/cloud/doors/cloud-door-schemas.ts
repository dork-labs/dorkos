/**
 * The answers of the DorkOS account's organization, credits, link and hosted-space doors
 * (`cloud-org-reads.ts`, `hosted-space-reads.ts`, `cloud-owner-writes.ts`) as schemas the API
 * document can describe. Each mirrors its `@dorkos/shared/cloud-schemas` type; the service's own
 * records are `@dork-labs/cloud-api`'s schemas, and a move's tolerant parse steps are restated
 * as what they read as once parsed. Moved here from the hand routes' API entries (DOR-4978).
 *
 * @module services/core/cloud/doors/cloud-door-schemas
 */
import { z } from 'zod';
import {
  CommunityMoveReportSchema,
  MemberSchema,
  OrgSchema,
  SeatSchema,
} from '@dork-labs/cloud-api';

import {
  HostedSpaceSchema,
  SpaceRefusals,
  StartLinkResultSchema,
} from '../cloud-account-schemas.js';

/** What a read answers when this computer is not linked, or the service does not serve it. */
const Unavailable = z.object({ available: z.literal(false) });

/** `GET /api/cloud/orgs`: the organizations, or nothing to show. */
export const CloudOrgsSchema = z.union([
  Unavailable,
  z.object({ available: z.literal(true), orgs: z.array(OrgSchema) }),
]);

/** `GET /api/cloud/orgs/{orgId}/seats`: one organization's seats, or nothing to show. */
export const CloudSeatsSchema = z.union([
  Unavailable,
  z.object({ available: z.literal(true), seats: z.array(SeatSchema) }),
]);

/** `GET /api/cloud/orgs/{orgId}/members`: who could hold a person seat, or nothing to show. */
export const CloudMembersSchema = z.union([
  Unavailable,
  z.object({ available: z.literal(true), members: z.array(MemberSchema) }),
]);

/** `GET /api/cloud/communities/sign-in-hosts`: bare origins, or nothing to show. */
export const CloudSignInHostsSchema = z.union([
  Unavailable,
  z.object({ available: z.literal(true), origins: z.array(z.string()) }),
]);

/** Whether credits reach one runtime yet. */
const RuntimeState = z.enum(['wired', 'follow-up']);

/** `GET /api/cloud/credits`: whether credits can be chosen, and what is owed the person. */
export const CreditsStatusSchema = z.object({
  enabled: z.boolean().describe('Whether DorkOS credits can be chosen here: linked and not off.'),
  killed: z.boolean().describe('Whether credits are switched off on this server.'),
  linked: z.boolean(),
  ready: z.boolean().describe('Whether a live credits token is held. Never the token itself.'),
  runtimes: z
    .object({
      'claude-code': RuntimeState,
      opencode: RuntimeState,
      codex: RuntimeState,
      doe: RuntimeState,
    })
    .describe('Whether credits reach each runtime yet.'),
  defaults: z
    .partialRecord(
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

/** `GET /api/cloud/account-link`, and `DELETE …/link-flows/current` as it settled: the link flow. */
export const CloudLinkStatusSchema = z.object({
  state: z.enum(['idle', 'pending', 'linked', 'expired', 'denied', 'unlinked']),
  accountLabel: z.string().optional(),
  lastHeartbeatAt: z.string().optional(),
  relinkOutcome: z
    .enum(['denied', 'expired', 'failed'])
    .optional()
    .describe(
      'Present while linked after a relink ended without replacing the key: this computer stayed linked.'
    ),
  pending: StartLinkResultSchema.optional().describe(
    'The codes of the flow waiting for approval. Present only while pending.'
  ),
  approvedCode: z
    .string()
    .optional()
    .describe(
      'The code whose approval made this link. Present only while linked by it, never after a ' +
        'relink that did not replace the link.'
    ),
  suggestedDeviceName: z
    .string()
    .optional()
    .describe('The name a link started now with no name would send.'),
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

/** `POST /api/cloud/communities/moves/{moveId}/cancel`: the move as it now stands, or a refusal. */
export const CloudMoveWriteSchema = z.union([
  z.object({ ok: z.literal(true), move: CloudMoveSchema }),
  ...SpaceRefusals,
]);

/** `GET /api/cloud/communities`: the hosted spaces and moves, or nothing to show. */
export const CloudHostedSpacesSchema = z.union([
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
]);

/** `GET /api/cloud/communities/moves/room`: whether the export fits, or why not. */
export const CloudMoveRoomSchema = z.union([z.object({ ok: z.literal(true) }), ...SpaceRefusals]);

/** `GET /api/cloud/communities/moves/{moveId}`: the move, or nothing to show. */
export const CloudMovePollSchema = z.union([
  Unavailable,
  z.object({ available: z.literal(true), move: CloudMoveSchema }),
]);
