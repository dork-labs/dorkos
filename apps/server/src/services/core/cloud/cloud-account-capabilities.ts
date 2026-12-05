/**
 * The DorkOS account's writes as doors the capability mount serves, on the
 * paths the app always used (ADR 261123-170830, DOR-4978; Security t2d R1):
 *
 * | Capability                        | Path                                                 |
 * | --------------------------------- | ---------------------------------------------------- |
 * | `cloud.start_link_flow`           | `POST /api/cloud/link-flows`                         |
 * | `cloud.assign_seat`               | `POST /api/cloud/seats/{seatId}/assign`              |
 * | `cloud.open_billing_page`         | `POST /api/cloud/billing/{page}`                     |
 * | `cloud.request_account_export`    | `POST /api/cloud/account/exports`                    |
 * | `cloud.request_account_deletion`  | `POST /api/cloud/account/deletion`                   |
 * | `cloud.start_community`           | `POST /api/cloud/communities`                        |
 * | `cloud.take_community_claim_link` | `POST /api/cloud/communities/{communityId}/claim-link` |
 * | `cloud.keep_community`            | `POST /api/cloud/communities/{communityId}/keep`     |
 * | `cloud.restore_community`         | `POST /api/cloud/communities/{communityId}/restorations` |
 *
 * ## Who may call them: the account owner, in person
 *
 * Each acts as the DorkOS account, on the one key this computer holds, so each
 * is the owner's and nobody else's, exactly as its hand route was:
 *
 * - **Only a person** (`http.audience: 'person'`): no MCP surface, and the
 *   registry refuses a call without a person's proof.
 * - **The account owner hold** (`confirmFirst`, bar `account-owner`): the mount
 *   runs the owner bar every account write runs (`routes/cloud-owner-bar.ts`),
 *   in each door's own words, before it reads the input; then it holds the call
 *   for "Confirm it's you" through `runAccountWrite`, whose front-door half
 *   refuses anyone not at this computer, and which runs both bars again on the
 *   confirm and refuses a confirm after the account link changed.
 * - **Not from the network** (no `network` mode): the mount refuses a network sign-in
 *   `not_from_network` before the hold, where the hold's front-door half refused it
 *   (`http/hand-routes/network-reach.baseline.json`, `refused`).
 *
 * A call the hand route answered without holding still is not held: each
 * hold's `when` holds only a call that would reach the account, so an unlinked
 * computer, an unknown billing page or a checkout with no offer answers at
 * once, as before. The gates the `/api/cloud` groups ran first stay first
 * (`http.precheck`, `routes/cloud-account-prechecks.ts`): a hub refuses a link
 * start, and every hosted-space door answers `spaces_disabled` while spaces are off.
 *
 * Every answer is the hand route's: a refusal the service described, or one we
 * could not get, answers 200 with its envelope (`cloud-write-refusals.ts`).
 * Nothing here names a plan or prints a price. On an agent computer the
 * account is the hub's: the path gate refuses `/api/cloud/*`, and no agent
 * reaches a person-only door through invoke.
 *
 * @module services/core/cloud/cloud-account-capabilities
 */
import { z } from 'zod';
import { normalizeDeviceName } from '@dorkos/shared/device-name';
import type {
  CloudAccountDeletionResponse,
  CloudAccountExportResponse,
  CloudBillingPage,
  CloudBillingSessionResponse,
  CloudCommunityClaimLinkResponse,
  CloudCommunityKeepResponse,
  CloudCommunityRestoreResponse,
  CloudCommunityStartResponse,
  CloudSeatActionResponse,
  StartLinkResult,
} from '@dorkos/shared/cloud-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import type { ConfirmFirstOwnerWording } from '../capabilities/declarations/confirm-first.js';
import { logger, logError } from '../../../lib/logger.js';
import { assignSeat } from './plan.js';
import { openBillingPage, requestAccountDeletion, requestAccountExport } from './billing-pages.js';
import {
  keepCommunity,
  restoreCommunity,
  startCommunity,
  takeClaimLink,
} from './hosted-communities.js';
import { isCloudLinked } from './v1-client.js';
import {
  NOT_LINKED,
  SPACE_NOT_LINKED,
  cloudWriteRefusal,
  spaceWriteRefusal,
} from './cloud-write-refusals.js';
import { CLOUD_READ_SENTENCES as SAYS } from './cloud-read-refusals.js';
import {
  CloudAccountDeletionSchema,
  CloudAccountExportSchema,
  CloudBillingSessionSchema,
  CloudSeatActionSchema,
  SeatSubjectSchema,
  SpaceClaimLinkSchema,
  SpaceKeepSchema,
  SpaceRestoreSchema,
  SpaceKeepBodySchema,
  SpaceStartBodySchema,
  SpaceStartSchema,
  StartLinkResultSchema,
} from './cloud-account-schemas.js';

/**
 * What each door says when it refuses a caller that is not the person who owns
 * this install, word for word as its hand route said it. `seats` is shared with
 * the seat release, still a hand route (`routes/cloud.ts`).
 */
export const ACCOUNT_DOOR_WORDING = {
  linkStart: {
    personOnly: 'Only you can link this computer to a DorkOS account, from the DorkOS app.',
    action: 'link this computer to a DorkOS account',
  },
  seats: {
    personOnly: 'Only you can change who holds a seat, from the DorkOS app.',
    action: 'change who holds a seat',
  },
  billing: {
    personOnly: 'Only you can open billing for your DorkOS account, from the DorkOS app.',
    action: 'open billing for the DorkOS account',
  },
  export: {
    personOnly: 'Only you can export your DorkOS account’s data, from the DorkOS app.',
    action: 'export the DorkOS account’s data',
  },
  deletion: {
    personOnly: 'Only you can delete your DorkOS account, from the DorkOS app while signed in.',
    action: 'delete the DorkOS account',
  },
  start: {
    personOnly: 'Only you can start a space on your DorkOS account, from the DorkOS app.',
    action: 'start a space on the DorkOS account',
  },
  claimLink: {
    personOnly: 'Only you can open the link that makes you a space’s owner, from the DorkOS app.',
    action: 'open the link that makes someone a space’s owner',
  },
  keep: {
    personOnly: 'Only you can choose which spaces stay open, from the DorkOS app.',
    action: 'choose which spaces stay open',
  },
} as const satisfies Record<string, ConfirmFirstOwnerWording>;

/** Why these doors need no permission area: no agent can call them. */
const AREA_NOTE = 'the owner’s own DorkOS account; no agent can call it';

/** Refuse with one of the account doors' fixed sentences (`cloud-read-refusals.ts`). */
function refuse(code: string): never {
  throw new CapabilityToolError({ code, error: code });
}

/** Hold a call only while this computer is linked: unlinked, it answers at once. */
const whileLinked = () => isCloudLinked();

/** The pages `POST /api/cloud/billing/{page}` opens. */
const BILLING_PAGES: readonly CloudBillingPage[] = ['portal', 'checkout', 'topup'];

/** What each billing page is called when it is not available on this account. */
const BILLING_ABSENT: Record<CloudBillingPage, string> = {
  portal: 'Billing isn’t available on your account yet.',
  // Not found here is as likely an offer that left the list as a route not
  // served, so the sentence says only what is true of both.
  checkout: 'That plan isn’t available right now.',
  topup: 'Adding credits isn’t available on your account yet.',
};

/** The billing door's input, as its hand route read it: the page from the path, an offer from the body. */
const BillingInputSchema = z.object({
  page: z.string().describe('Which page: `portal`, `checkout` or `topup`.'),
  skuId: z
    .string()
    .optional()
    .describe('For `checkout`, one offer identifier from `GET /api/cloud/offers`.'),
});

/**
 * Why a billing call answers without reaching the account, or `undefined`
 * when it would: the same order the hand route asked in.
 *
 * @param input - The parsed input.
 */
function billingRefusal(input: z.infer<typeof BillingInputSchema>): string | undefined {
  if (!BILLING_PAGES.includes(input.page as CloudBillingPage)) return 'CLOUD_BILLING_PAGE_UNKNOWN';
  if (input.page === 'checkout' && !input.skuId) return 'CLOUD_BILLING_OFFER_MISSING';
  return undefined;
}

/**
 * What the doors take from other domains, handed over at the composition root
 * (`self-description/dorkos-registry.ts`), as the account reads take theirs.
 */
export interface CloudAccountPorts {
  /**
   * Begin the device flow on the link manager; answers the codes to show and
   * the name it links as. `deviceName` is the tidy name the person chose; with
   * none, the manager keeps the name the computer was last linked under, or
   * names it by its kind (`Mac 4F2`).
   */
  startLink(options: { deviceName?: string }): Promise<StartLinkResult>;
}

/** The link start's input: the name the account will call this computer, if one was chosen. */
const StartLinkInputSchema = z.object({
  deviceName: z
    .string()
    .optional()
    .describe(
      'What the account calls this computer. Tidied and cut to 64 characters; a blank name ' +
        'is refused. With none, the name it was last linked under, unless that is its host ' +
        'name, else a name for its kind of computer (`Mac 4F2`). The host name is never sent.'
    ),
});

/**
 * Whether a link start's chosen name, if any, leaves something once tidied.
 *
 * @param input - The parsed input.
 */
const deviceNameUsable = (input: z.infer<typeof StartLinkInputSchema>) =>
  input.deviceName === undefined || normalizeDeviceName(input.deviceName) !== null;

/**
 * `cloud.start_link_flow`: begin the device flow; answers the codes to show.
 *
 * @param ports - Where the link flow starts.
 */
const startLinkFlowCapability = (ports: CloudAccountPorts) =>
  defineCapability({
    id: 'cloud.start_link_flow',
    title: 'Link this computer to a DorkOS account',
    description:
      'Asks the DorkOS account service for a device code and starts waiting for the owner to ' +
      'approve it; poll `GET /api/cloud/account-link` for the outcome. The account calls this ' +
      'computer by `deviceName`, never by its host name. Only the owner, in the DorkOS app at ' +
      'this computer, after confirming it’s them. A hub is linked by DorkOS Cloud.',
    tier: 'act',
    area: null,
    areaNote: AREA_NOTE,
    confirmFirst: {
      bar: 'account-owner',
      kind: 'cloud.link',
      target: 'account-link',
      reason: 'Link this computer to a DorkOS account.',
      // Linking mints the account key this computer holds: a front-door change (DOR-2969).
      subject: 'the DorkOS account link',
      accountOwner: ACCOUNT_DOOR_WORDING.linkStart,
      // A blank name is refused at once, never held for "Confirm it's you" first.
      when: deviceNameUsable,
    },
    input: StartLinkInputSchema,
    output: StartLinkResultSchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/cloud/link-flows',
        audience: 'person',
        precheck: 'hub-account-link',
      },
    },
    invoke: async (_deps, input): Promise<StartLinkResult> => {
      if (!deviceNameUsable(input)) refuse('CLOUD_DEVICE_NAME_MISSING');
      const deviceName = normalizeDeviceName(input.deviceName);
      try {
        return await ports.startLink(deviceName ? { deviceName } : {});
      } catch (err) {
        logger.error('[Cloud] Failed to start device link', logError(err));
        throw new CapabilityToolError({
          code: 'CLOUD_ACCOUNT_UNREACHABLE',
          error: SAYS.linkUnreachable,
        });
      }
    },
  });

/** `cloud.assign_seat`: give a seat to a person or an agent. */
const assignSeatCapability = defineCapability({
  id: 'cloud.assign_seat',
  title: 'Give a DorkOS account seat to someone',
  description:
    'Gives one seat of the DorkOS account to a person or an agent. Only the owner, in the ' +
    'DorkOS app at this computer, after confirming it’s them. A refusal answers 200 with the ' +
    'service’s own words, or one plain sentence when this computer is not linked.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  confirmFirst: {
    bar: 'account-owner',
    kind: 'cloud.seats',
    target: (input) => input.seatId,
    reason: 'Assign this DorkOS account seat.',
    accountOwner: ACCOUNT_DOOR_WORDING.seats,
    when: (input) => isCloudLinked() && SeatSubjectSchema.safeParse(input.subject).success,
  },
  input: z.object({
    seatId: z.string().describe('The seat, as `GET /api/cloud/orgs/{orgId}/seats` lists it.'),
    // Read raw: an unlinked computer answers before the body is checked, as by hand.
    subject: z
      .unknown()
      .optional()
      .describe('Who gets the seat: `{ "kind": "agent" | "user", "id": "…" }`. Ids stay opaque.'),
  }),
  output: CloudSeatActionSchema,
  surfaces: {
    http: { method: 'post', path: '/api/cloud/seats/{seatId}/assign', audience: 'person' },
  },
  invoke: async (_deps, { seatId, subject }): Promise<CloudSeatActionResponse> => {
    if (!isCloudLinked()) return NOT_LINKED;
    const holder = SeatSubjectSchema.safeParse(subject);
    if (!holder.success) refuse('CLOUD_SEAT_HOLDER_INVALID');
    try {
      return { ok: true, seat: await assignSeat(seatId, holder.data) };
    } catch (err) {
      return cloudWriteRefusal(err, { what: 'change a seat' });
    }
  },
});

/** `cloud.open_billing_page`: start a session on one billing page and answer its address. */
const openBillingPageCapability = defineCapability({
  id: 'cloud.open_billing_page',
  title: 'Open a DorkOS account billing page',
  description:
    'Opens one billing page and answers its web address, to open in the ' +
    'person’s own browser: `portal` changes or ends a plan and holds invoices, `checkout` starts ' +
    'one offer (`skuId`), `topup` buys credits. Nothing is paid in the app. Only the owner, in ' +
    'the DorkOS app at this computer, after confirming it’s them. Sent `no-store`.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  confirmFirst: {
    bar: 'account-owner',
    kind: 'cloud.billing',
    target: (input) => input.page,
    reason: 'Open the DorkOS account billing page.',
    accountOwner: ACCOUNT_DOOR_WORDING.billing,
    when: (input) => billingRefusal(input) === undefined && isCloudLinked(),
  },
  input: BillingInputSchema,
  output: CloudBillingSessionSchema,
  surfaces: {
    http: { method: 'post', path: '/api/cloud/billing/{page}', audience: 'person', noStore: true },
  },
  invoke: async (_deps, input): Promise<CloudBillingSessionResponse> => {
    const refused = billingRefusal(input);
    if (refused) refuse(refused);
    const page = input.page as CloudBillingPage;
    if (!isCloudLinked()) return NOT_LINKED;
    try {
      const skuId = page === 'checkout' ? input.skuId : undefined;
      return { ok: true, url: await openBillingPage({ kind: page, skuId }) };
    } catch (err) {
      return cloudWriteRefusal(err, {
        what: `open the ${page} page`,
        absent: BILLING_ABSENT[page],
      });
    }
  },
});

/** `cloud.request_account_export`: ask for a copy of everything the account holds. */
const requestExportCapability = defineCapability({
  id: 'cloud.request_account_export',
  title: 'Export the DorkOS account’s data',
  description:
    'Asks for a copy of everything the DorkOS account holds. The answer carries the download ' +
    'link once the export is ready; until then, ask again. Only the owner, in the DorkOS app ' +
    'at this computer, after confirming it’s them. Sent `no-store`.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  confirmFirst: {
    bar: 'account-owner',
    kind: 'cloud.export',
    target: 'account-export',
    reason: 'Export your DorkOS account data.',
    accountOwner: ACCOUNT_DOOR_WORDING.export,
    when: whileLinked,
  },
  input: z.object({}),
  output: CloudAccountExportSchema,
  surfaces: {
    http: { method: 'post', path: '/api/cloud/account/exports', audience: 'person', noStore: true },
  },
  invoke: async (): Promise<CloudAccountExportResponse> => {
    if (!isCloudLinked()) return NOT_LINKED;
    try {
      const job = await requestAccountExport();
      const { requestedAt, readyAt, downloadUrl, emailRequested } = job;
      return { ok: true, export: { requestedAt, readyAt, downloadUrl, emailRequested } };
    } catch (err) {
      return cloudWriteRefusal(err, {
        what: 'request an account export',
        absent: 'Exporting your data isn’t available on your account yet.',
      });
    }
  },
});

/** `cloud.request_account_deletion`: ask for the account to be deleted, by emailed link. */
const requestDeletionCapability = defineCapability({
  id: 'cloud.request_account_deletion',
  title: 'Ask to delete the DorkOS account',
  description:
    'Deletes nothing: the service emails the account a confirmation link, and the account goes ' +
    'only when the person follows it. Only the owner, in the DorkOS app at this computer, after ' +
    'confirming it’s them. Sent `no-store`.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  confirmFirst: {
    bar: 'account-owner',
    kind: 'cloud.delete',
    target: 'account-deletion',
    reason: 'Request deletion of your DorkOS account.',
    accountOwner: ACCOUNT_DOOR_WORDING.deletion,
    when: whileLinked,
  },
  input: z.object({}),
  output: CloudAccountDeletionSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/cloud/account/deletion',
      audience: 'person',
      noStore: true,
    },
  },
  invoke: async (): Promise<CloudAccountDeletionResponse> => {
    if (!isCloudLinked()) return NOT_LINKED;
    try {
      const { requestedAt, confirmationSentTo, confirmBy } = await requestAccountDeletion();
      return { ok: true, deletion: { requestedAt, confirmationSentTo, confirmBy } };
    } catch (err) {
      return cloudWriteRefusal(err, {
        what: 'ask to delete the account',
        absent: 'Deleting your account from the app isn’t available on your account yet.',
        // The request may have reached the service, and the email gone, before
        // the answer was lost, so "couldn't reach" could be untrue.
        unconfirmed:
          'We couldn’t confirm your request went through. A link may already be on its way, so check your email before asking again.',
      });
    }
  },
});

/** The hosted-space doors' shared HTTP declaration: person-only, behind the spaces switch, `no-store`. */
const SPACE_DOOR = { audience: 'person', precheck: 'hosted-spaces', noStore: true } as const;

/** The space a path names. */
const CommunityId = z.string().describe('The hosted space’s permanent identifier.');

/** `cloud.start_community`: start a hosted space. The claim link stays on this server. */
const startCommunityCapability = defineCapability({
  id: 'cloud.start_community',
  title: 'Start a hosted space',
  description:
    'Starts a space on the DorkOS account. The link that makes someone its owner stays on this ' +
    'server until `claim-link` asks for it. Only the owner, in the DorkOS app at this computer, ' +
    'after confirming it’s them. Off while spaces are off.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  confirmFirst: {
    bar: 'account-owner',
    kind: 'cloud.space',
    target: 'hosted-space',
    reason: 'Create a space on your DorkOS account.',
    accountOwner: ACCOUNT_DOOR_WORDING.start,
    when: (input) => isCloudLinked() && SpaceStartBodySchema.safeParse(input).success,
  },
  // Read raw: an unlinked computer answers before the body is checked, as by hand.
  input: z.object({
    idempotencyKey: z
      .unknown()
      .optional()
      .describe('A key of the caller’s choosing, 1 to 200 characters; it starts one space once.'),
    name: z.unknown().optional().describe('The space’s display name, 1 to 80 characters.'),
    shortName: z.unknown().optional().describe('The space’s web address, as name-check takes it.'),
  }),
  output: SpaceStartSchema,
  surfaces: { http: { method: 'post', path: '/api/cloud/communities', ...SPACE_DOOR } },
  invoke: async (_deps, input): Promise<CloudCommunityStartResponse> => {
    if (!isCloudLinked()) return { ok: false, message: SPACE_NOT_LINKED };
    const body = SpaceStartBodySchema.safeParse(input);
    if (!body.success) refuse('CLOUD_SPACE_NAME_MISSING');
    try {
      const { community, claimReady } = await startCommunity(body.data);
      return { ok: true, community, claimReady };
    } catch (err) {
      return spaceWriteRefusal(err, 'start a community');
    }
  },
});

/** `cloud.take_community_claim_link`: the owner-claim link, to open at once. */
const claimLinkCapability = defineCapability({
  id: 'cloud.take_community_claim_link',
  title: 'Open the link that chooses a space’s owner',
  description:
    'The one-time link that makes someone a hosted space’s owner, to open at once in the ' +
    'person’s own browser. The only answer that carries one; sent `no-store`. Only the owner, ' +
    'in the DorkOS app at this computer, after confirming it’s them.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  confirmFirst: {
    bar: 'account-owner',
    kind: 'cloud.space',
    target: (input) => input.communityId,
    reason: 'Open the link that chooses this space’s owner.',
    accountOwner: ACCOUNT_DOOR_WORDING.claimLink,
    when: whileLinked,
  },
  input: z.object({ communityId: CommunityId }),
  output: SpaceClaimLinkSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/cloud/communities/{communityId}/claim-link',
      ...SPACE_DOOR,
    },
  },
  invoke: async (_deps, { communityId }): Promise<CloudCommunityClaimLinkResponse> => {
    if (!isCloudLinked()) return { ok: false, message: SPACE_NOT_LINKED };
    try {
      const { claimUrl, expiresAt } = await takeClaimLink(communityId);
      return { ok: true, claimUrl, expiresAt };
    } catch (err) {
      return spaceWriteRefusal(err, 'get an owner-claim link');
    }
  },
});

/** `cloud.keep_community`: keep one space open, confirming which others it holds. */
const keepCommunityCapability = defineCapability({
  id: 'cloud.keep_community',
  title: 'Keep a hosted space open',
  description:
    'Keeps one hosted space open, naming the others the owner was told it would hold ' +
    '(`expectedHeldCommunityIds`); a stale list is refused and holds nothing. Only the owner, ' +
    'in the DorkOS app at this computer, after confirming it’s them.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  confirmFirst: {
    bar: 'account-owner',
    kind: 'cloud.space',
    target: (input) => input.communityId,
    reason: 'Choose which DorkOS spaces stay open.',
    accountOwner: ACCOUNT_DOOR_WORDING.keep,
    when: (input) => isCloudLinked() && SpaceKeepBodySchema.safeParse(input).success,
  },
  input: z.object({
    communityId: CommunityId,
    // Read raw: an unlinked computer answers before the body is checked, as by hand.
    expectedHeldCommunityIds: z
      .unknown()
      .optional()
      .describe('The spaces the owner was told this choice would hold: up to 1000 ids.'),
  }),
  output: SpaceKeepSchema,
  surfaces: {
    http: { method: 'post', path: '/api/cloud/communities/{communityId}/keep', ...SPACE_DOOR },
  },
  invoke: async (_deps, input): Promise<CloudCommunityKeepResponse> => {
    if (!isCloudLinked()) return { ok: false, message: SPACE_NOT_LINKED };
    const body = SpaceKeepBodySchema.safeParse(input);
    if (!body.success) refuse('CLOUD_SPACE_KEEP_INVALID');
    try {
      const kept = await keepCommunity(input.communityId, body.data.expectedHeldCommunityIds);
      return { ok: true, community: kept.community, heldCommunityIds: kept.heldCommunityIds };
    } catch (err) {
      return spaceWriteRefusal(err, 'keep a community');
    }
  },
});

/** `cloud.restore_community`: reopen a held space. */
const restoreCommunityCapability = defineCapability({
  id: 'cloud.restore_community',
  title: 'Reopen a hosted space',
  description:
    'Reopens a hosted space that was on hold. Only the owner, in the DorkOS app at this ' +
    'computer, after confirming it’s them.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  confirmFirst: {
    bar: 'account-owner',
    kind: 'cloud.space',
    target: (input) => input.communityId,
    reason: 'Reopen this space on your DorkOS account.',
    accountOwner: ACCOUNT_DOOR_WORDING.keep,
    when: whileLinked,
  },
  input: z.object({ communityId: CommunityId }),
  output: SpaceRestoreSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/cloud/communities/{communityId}/restorations',
      ...SPACE_DOOR,
    },
  },
  invoke: async (_deps, { communityId }): Promise<CloudCommunityRestoreResponse> => {
    if (!isCloudLinked()) return { ok: false, message: SPACE_NOT_LINKED };
    try {
      return { ok: true, community: await restoreCommunity(communityId) };
    } catch (err) {
      return spaceWriteRefusal(err, 'reopen a community');
    }
  },
});

/**
 * The DorkOS account's doors, in the cloud domain.
 *
 * @param ports - What they take from other domains; see {@link CloudAccountPorts}.
 */
export const createCloudAccountDomain = (ports: CloudAccountPorts): CapabilityDomain => ({
  name: 'cloud',
  capabilities: [
    startLinkFlowCapability(ports),
    assignSeatCapability,
    openBillingPageCapability,
    requestExportCapability,
    requestDeletionCapability,
    startCommunityCapability,
    claimLinkCapability,
    keepCommunityCapability,
    restoreCommunityCapability,
  ],
});
