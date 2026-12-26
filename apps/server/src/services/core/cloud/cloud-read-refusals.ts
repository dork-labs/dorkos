/**
 * How the DorkOS account reads and doors refuse over HTTP once the capability
 * mount serves them (DOR-4978): the hand routes' problem codes and sentences, kept.
 * A capability throws a `CapabilityToolError` whose problem comes from a fixed
 * table (`routes/capability-refusals.ts`); {@link CLOUD_READ_TOOL_REFUSALS} is
 * this folder's part of it, and the reads throw only these sentences.
 *
 * @module services/core/cloud/cloud-read-refusals
 */
import type { ProblemCode } from '@dorkos/shared/problem';

/** Every sentence the account reads refuse with, as the hand routes said it. */
export const CLOUD_READ_SENTENCES = {
  // Only before boot has made the link manager; the hand route crashed then.
  notReady: 'DorkOS is still starting. Try again in a moment.',
  unreachable: 'Couldn’t reach your DorkOS account. Try again shortly.',
  // The hosted-space reads' own wording (`routes/cloud-communities-common.ts`).
  spaceUnreachable: 'Couldn’t reach your DorkOS account. Try again.',
  usageGrouping: 'Group usage by seat, model or day.',
  notAnAddress: 'That isn’t a web address.',
  spacesOff: 'Spaces are switched off. Turn them on in Settings → Advanced → Experiments.',
  // The account doors' own (`cloud-account-capabilities.ts`).
  linkUnreachable: 'Couldn’t reach DorkOS to start linking. Try again shortly.',
  noSuchBillingPage: 'That billing page doesn’t exist.',
  noOffer: 'Choose an offer.',
  noSeatHolder: 'Choose a person or an agent.',
  noSpaceName: 'Give the space a name.',
  noDeviceName: 'Give this computer a name.',
  nothingToKeep: 'Nothing to confirm.',
  // The organization, credits and hosted-space doors' own (`doors/cloud-owner-writes.ts`,
  // `doors/hosted-space-reads.ts`).
  notAFileSize: 'That isn’t a file size.',
  noNotice: 'Name the notice to dismiss.',
  unlinkFailed: 'Couldn’t unlink this computer. Try again.',
} as const;

/** One refusal: its problem code, its fixed sentence, and the other sentences it may say. */
interface CloudReadRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
  readonly alsoSays?: readonly string[];
}

const S = CLOUD_READ_SENTENCES;

/** The account reads' tool codes, each with the hand route's problem code and sentence. */
export const CLOUD_READ_TOOL_REFUSALS: Readonly<Record<string, CloudReadRefusal>> = {
  CLOUD_LINK_NOT_READY: { code: 'temporarily_unavailable', detail: S.notReady },
  CLOUD_ACCOUNT_UNREACHABLE: {
    code: 'upstream_unavailable',
    detail: S.unreachable,
    alsoSays: [S.spaceUnreachable, S.linkUnreachable],
  },
  CLOUD_USAGE_GROUPING_INVALID: { code: 'invalid_request', detail: S.usageGrouping },
  CLOUD_SPACE_ADDRESS_INVALID: { code: 'invalid_request', detail: S.notAnAddress },
  CLOUD_SPACES_SWITCHED_OFF: { code: 'spaces_disabled', detail: S.spacesOff },
  CLOUD_BILLING_PAGE_UNKNOWN: { code: 'not_found', detail: S.noSuchBillingPage },
  CLOUD_BILLING_OFFER_MISSING: { code: 'invalid_request', detail: S.noOffer },
  CLOUD_SEAT_HOLDER_INVALID: { code: 'invalid_request', detail: S.noSeatHolder },
  CLOUD_SPACE_NAME_MISSING: { code: 'invalid_request', detail: S.noSpaceName },
  CLOUD_DEVICE_NAME_MISSING: { code: 'invalid_request', detail: S.noDeviceName },
  CLOUD_SPACE_KEEP_INVALID: { code: 'invalid_request', detail: S.nothingToKeep },
  CLOUD_MOVE_SIZE_INVALID: { code: 'invalid_request', detail: S.notAFileSize },
  CLOUD_CREDITS_NOTICE_INVALID: { code: 'invalid_request', detail: S.noNotice },
  CLOUD_UNLINK_FAILED: { code: 'internal_error', detail: S.unlinkFailed },
};
