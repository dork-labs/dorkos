/**
 * The inputs and answers of the DorkOS account doors
 * (`cloud-account-capabilities.ts`) as schemas the API document can describe.
 * The answers mirror `@dorkos/shared/cloud-schemas`; the service's own refusal
 * and a hosted space are simplified mirrors of `@dork-labs/cloud-api`, passed
 * through as the service sent them, since the contract's tolerant parse steps
 * cannot be described.
 *
 * @module services/core/cloud/cloud-account-schemas
 */
import { z } from 'zod';
import { CommunityShortNameSchema } from '@dork-labs/cloud-api';

/** The codes a started link shows: `POST /api/cloud/link-flows`, and a pending link's state. */
export const StartLinkResultSchema = z.object({
  userCode: z.string().describe('The 8-character code the human enters at the cloud.'),
  verificationUri: z.string().describe('Where the human goes to approve the link.'),
  verificationUriComplete: z
    .string()
    .optional()
    .describe('The approval page with the code already filled in, when the service sent one.'),
  expiresAt: z.string().describe('ISO timestamp after which the code is dead.'),
  deviceName: z
    .string()
    .optional()
    .describe('The name the account will call this computer once the code is approved.'),
});

/** The service's own refusal, in its own words (`ProblemSchema` in `@dork-labs/cloud-api`). */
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

/** The two refusals every account write answers with HTTP 200. */
const AccountWriteRefusals = [
  z.object({ ok: z.literal(false), problem: CloudProblemSchema }),
  z.object({ ok: z.literal(false), message: z.string() }),
] as const;

/** `POST /api/cloud/billing/{page}`: the page's address, or a refusal. */
export const CloudBillingSessionSchema = z.union([
  z.object({
    ok: z.literal(true),
    url: z.string().describe('A short-lived https address to open.'),
  }),
  ...AccountWriteRefusals,
]);

/** `POST /api/cloud/account/exports`: where the export stands, or a refusal. */
export const CloudAccountExportSchema = z.union([
  z.object({
    ok: z.literal(true),
    export: z.object({
      requestedAt: z.string(),
      readyAt: z.string().nullable(),
      downloadUrl: z
        .string()
        .nullable()
        .describe(
          'An https link the person opens in their own browser to get the export; it may ask them to sign in. Null until the export is ready.'
        ),
      emailRequested: z
        .boolean()
        .describe(
          'Whether an email for when the export is ready was asked for. Asked only when the first answer had no link.'
        ),
    }),
  }),
  ...AccountWriteRefusals,
]);

/** `POST /api/cloud/account/deletion`: where the confirmation link went, or a refusal. */
export const CloudAccountDeletionSchema = z.union([
  z.object({
    ok: z.literal(true),
    deletion: z.object({
      requestedAt: z.string(),
      confirmationSentTo: z
        .string()
        .describe('Where the confirmation link went, as the service chose to show it.'),
      confirmBy: z
        .string()
        .nullable()
        .describe('When the emailed link stops working, or null for no limit.'),
    }),
  }),
  ...AccountWriteRefusals,
]);

/** `POST /api/cloud/seats/{seatId}/assign`'s body: who gets the seat. Ids stay opaque. */
export const SeatSubjectSchema = z
  .object({ kind: z.enum(['agent', 'user']), id: z.string().min(1) })
  .describe('The person or agent to give the seat to.');

/** `POST /api/cloud/seats/{seatId}/assign`: the seat as it now stands, or a refusal. */
export const CloudSeatActionSchema = z.union([
  z.object({
    ok: z.literal(true),
    seat: z.looseObject({}).optional().describe('The seat, as the service sent it.'),
  }),
  ...AccountWriteRefusals,
]);

/** A hosted space, as the service sent it (`HostedCommunitySchema` in `@dork-labs/cloud-api`). */
export const HostedSpaceSchema = z
  .looseObject({ communityId: z.string(), name: z.string() })
  .describe('The hosted space, as the service sent it.');

/** What a hosted-space write says when it did not happen, with HTTP 200. */
export const SpaceRefusals = [
  z.object({
    ok: z.literal(false),
    problem: CloudProblemSchema,
    mayExist: z.literal(true).optional().describe('The write may still have gone through.'),
  }),
  z.object({
    ok: z.literal(false),
    message: z.string(),
    mayExist: z.literal(true).optional().describe('The write may still have gone through.'),
  }),
] as const;

/** `POST /api/cloud/communities`'s body, as the door checks it once the computer is linked. */
export const SpaceStartBodySchema = z.object({
  idempotencyKey: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(80),
  shortName: CommunityShortNameSchema.optional(),
});

/** `POST /api/cloud/communities/{communityId}/keep`'s body, checked the same way. */
export const SpaceKeepBodySchema = z.object({
  expectedHeldCommunityIds: z.array(z.string().min(1)).max(1000),
});

/** `POST /api/cloud/communities`: the started space, or a refusal. The claim link stays here. */
export const SpaceStartSchema = z.union([
  z.object({
    ok: z.literal(true),
    community: HostedSpaceSchema,
    claimReady: z.boolean().describe('Whether this server already holds its owner-claim link.'),
  }),
  ...SpaceRefusals,
]);

/** `POST /api/cloud/communities/{communityId}/claim-link`: the owner-claim link, or a refusal. */
export const SpaceClaimLinkSchema = z.union([
  z.object({
    ok: z.literal(true),
    claimUrl: z.string().describe('The one-time link to open at once in the person’s browser.'),
    expiresAt: z.string(),
  }),
  ...SpaceRefusals,
]);

/** `POST /api/cloud/communities/{communityId}/keep`: the kept space and those it held. */
export const SpaceKeepSchema = z.union([
  z.object({
    ok: z.literal(true),
    community: HostedSpaceSchema,
    heldCommunityIds: z.array(z.string()).describe('The other spaces this choice put on hold.'),
  }),
  ...SpaceRefusals,
]);

/** `POST /api/cloud/communities/{communityId}/restorations`: the reopened space. */
export const SpaceRestoreSchema = z.union([
  z.object({ ok: z.literal(true), community: HostedSpaceSchema }),
  ...SpaceRefusals,
]);
