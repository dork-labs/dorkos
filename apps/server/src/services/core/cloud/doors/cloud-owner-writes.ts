/**
 * The DorkOS account's writes that take no hold, as capabilities the mount serves on the paths
 * the app always used (ADR 261123-170830, DOR-4978). Beside them is `cloud.set_default_credits`,
 * which holds only to turn credits on (`credits-default-capability.ts`):
 *
 * | Capability                     | Path                                                  |
 * | ------------------------------ | ----------------------------------------------------- |
 * | `cloud.cancel_link_flow`       | `DELETE /api/cloud/link-flows/current`                |
 * | `cloud.check_account_link`     | `POST /api/cloud/account-link/checks`                 |
 * | `cloud.unlink_account`         | `DELETE /api/cloud/account-link`                      |
 * | `cloud.release_seat`           | `DELETE /api/cloud/seats/{seatId}/assignment`         |
 * | `cloud.undo_filled_credits`    | `POST /api/cloud/credits/undo-filled`                 |
 * | `cloud.dismiss_credits_notice` | `POST /api/cloud/credits/notices/dismiss`             |
 * | `cloud.cancel_move`            | `POST /api/cloud/communities/moves/{moveId}/cancel`   |
 *
 * ## Who may call them: the install's owner
 *
 * Each acts as the DorkOS account, on the one key this computer holds, so each is the owner's
 * and nobody else's, exactly as its hand route was (`routes/cloud-owner-bar.ts`):
 *
 * - **The account-owner bar** (`http.callerBar: 'account-owner'`, `lib/http/account-owner-bar.ts`):
 *   `refuseUnlessAccountOwner` on the real request, before the input is read, answered `403
 *   person_only` or `403 owner_only` in the hand route's own two sentences, on the REST path and
 *   on `/invoke`. Below the mount a call has no pass and is refused. There is no MCP tool.
 * - **The network, as before** (`network: 'handler-rules'`, no rule of its own): the owner signed
 *   in on another device may make them, as the hand routes let them
 *   (`http/hand-routes/network-reach.baseline.json`).
 * - **Unlinking is a front-door change** (`http.callerBar: 'front-door'`): the account-owner bar in
 *   its own two sentences, then the front door (`lib/http/front-door-bar.ts`). It clears the key
 *   this computer holds, so the network never reaches it, and it declares no network mode.
 * - **The groups' first answers stay first** (`http.precheck`): a hub refuses to stop a link flow
 *   and to unlink (`hub-account-link`), and cancelling a move answers `spaces_disabled` while spaces are off
 *   (`hosted-spaces`). The link check stays open on a hub and reports it unlinked.
 *
 * A refusal the service described, or one we could not get, answers 200 with its envelope
 * (`cloud-write-refusals.ts`).
 *
 * @module services/core/cloud/doors/cloud-owner-writes
 */
import { z } from 'zod';
import type { AccountOwnerCopy } from '@dorkos/shared/capabilities';
import type {
  CloudCommunityMoveResponse,
  CloudCreditsStatus,
  CloudLinkStatus,
  CloudLinkSummary,
  CloudSeatActionResponse,
} from '@dorkos/shared/cloud-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import { releaseSeat } from '../plan.js';
import { cancelMove } from '../hosted-communities.js';
import type { CommunityMoveUploads } from '../community-move-upload.js';
import { dismissCreditsNotice, undoFilledDefaults } from '../credits-defaults.js';
import { creditsStatus } from '../credits-runtimes.js';
import { logError, logger } from '../../../../lib/logger.js';
import { isCloudLinked } from '../v1-client.js';
import {
  NOT_LINKED,
  SPACE_NOT_LINKED,
  cloudWriteRefusal,
  spaceWriteRefusal,
} from '../cloud-write-refusals.js';
import { CLOUD_READ_SENTENCES as SAYS } from '../cloud-read-refusals.js';
import { withUpload } from './hosted-space-reads.js';
import { CREDITS_OWNER_COPY, setDefaultCreditsCapability } from './credits-default-capability.js';
import { CloudSeatActionSchema } from '../cloud-account-schemas.js';
import { CloudLinkSummarySchema } from '../cloud-read-schemas.js';
import {
  CloudLinkStatusSchema,
  CloudMoveWriteSchema,
  CreditsStatusSchema,
} from './cloud-door-schemas.js';

/**
 * What each write says when it refuses a caller that is not the person who owns this install,
 * word for word as its hand route said it.
 */
const OWNER_ONLY = {
  linkCancel: {
    personOnly: 'Only you can stop linking this computer to a DorkOS account, from the DorkOS app.',
    ownerOnly: 'Only the owner of this DorkOS can stop linking this computer to a DorkOS account.',
  },
  linkCheck: {
    personOnly: 'Only you can check this computer’s DorkOS account link, from the DorkOS app.',
    ownerOnly: 'Only the owner of this DorkOS can check this computer’s DorkOS account link.',
  },
  seats: {
    personOnly: 'Only you can change who holds a seat, from the DorkOS app.',
    ownerOnly: 'Only the owner of this DorkOS can change who holds a seat.',
  },
  credits: CREDITS_OWNER_COPY,
  creditsNotice: {
    personOnly: 'Only you can dismiss a note about your DorkOS credits, from the DorkOS app.',
    ownerOnly: 'Only the owner of this DorkOS can dismiss a note about DorkOS credits.',
  },
  move: {
    personOnly: 'Only you can move a space to your DorkOS account, from the DorkOS app.',
    ownerOnly: 'Only the owner of this DorkOS can move a space to the DorkOS account.',
  },
} as const satisfies Record<string, AccountOwnerCopy>;

/** Why these writes need no permission area. */
const AREA_NOTE = 'the owner’s own DorkOS account; no agent can call it';

/**
 * The owner writes' shared HTTP declaration: only a person, behind the account-owner bar in
 * the write's own two sentences.
 *
 * @param copy - The write's two sentences.
 */
const ownerDoor = (copy: AccountOwnerCopy) =>
  ({ audience: 'person', callerBar: 'account-owner', accountOwnerCopy: copy }) as const;

/** The notices a dismissal names, as the hand route read its body. */
const CreditsNoticeBodySchema = z.object({
  kind: z.enum(['filled', 'offer', 'signed-in']),
  runtime: z.string().min(1).optional(),
});

/** What the writes take from other domains, handed over at the composition root. */
export interface CloudOwnerWritePorts {
  /** Stop a link flow in progress; answers the state it settled in. */
  cancelLink(): Promise<CloudLinkStatus>;
  /** Ask the account now whether it still accepts this computer; answers the settled summary. */
  checkLink(): Promise<CloudLinkSummary>;
  /** Withdraw this computer's key here, then ask the service to revoke it as best it can. */
  unlink(): Promise<unknown>;
  /** Where moves' uploads run: the process-wide registry, or a test's own. */
  uploads: CommunityMoveUploads;
}

/**
 * The DorkOS account's writes that take no hold, and the credits default, in the cloud domain.
 *
 * @param ports - What they take from other domains; see {@link CloudOwnerWritePorts}.
 */
export function createCloudOwnerWriteDomain(ports: CloudOwnerWritePorts): CapabilityDomain {
  /** `cloud.cancel_link_flow`: stop a link flow, or dismiss the note a finished relink left. */
  const cancelLinkFlow = defineCapability({
    id: 'cloud.cancel_link_flow',
    title: 'Stop linking this computer to a DorkOS account',
    description:
      'Stops a link flow in progress, or dismisses the note a finished relink left. A token ' +
      'request already sent finishes first, and a key it issues is kept. Settles in `linked` ' +
      'while this computer holds a key, else `idle`, and answers that state. Only the owner of ' +
      'this DorkOS. A hub is linked by DorkOS Cloud.',
    tier: 'act',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({}),
    output: CloudLinkStatusSchema,
    surfaces: {
      http: {
        method: 'delete',
        path: '/api/cloud/link-flows/current',
        precheck: 'hub-account-link',
        ...ownerDoor(OWNER_ONLY.linkCancel),
      },
    },
    network: 'handler-rules',
    invoke: async (): Promise<CloudLinkStatus> => ports.cancelLink(),
  });

  /** `cloud.check_account_link`: ask the account now whether it still accepts this computer. */
  const checkAccountLink = defineCapability({
    id: 'cloud.check_account_link',
    title: 'Check this computer’s DorkOS account link',
    description:
      'Asks the DorkOS account, now, whether it still accepts this computer, and answers the ' +
      'settled summary. A key the account refuses (the account was deleted, or this computer ' +
      'was unlinked on the web) is cleared and the answer reads unlinked; an account that ' +
      'cannot be reached keeps the link. Only the owner of this DorkOS.',
    tier: 'act',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({}),
    output: CloudLinkSummarySchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/cloud/account-link/checks',
        ...ownerDoor(OWNER_ONLY.linkCheck),
      },
    },
    network: 'handler-rules',
    invoke: async (): Promise<CloudLinkSummary> => ports.checkLink(),
  });

  /** `cloud.unlink_account`: withdraw locally before the best-effort server-side revoke. */
  const unlinkAccount = defineCapability({
    id: 'cloud.unlink_account',
    title: 'Unlink this computer from its DorkOS account',
    description:
      'Clears the account key this computer holds, then asks the service to revoke it as best it ' +
      'can. Only the owner of this DorkOS, at this computer, using the app. A hub is unlinked by ' +
      'DorkOS Cloud.',
    tier: 'act',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({}),
    output: z.object({ ok: z.literal(true) }),
    surfaces: {
      http: {
        method: 'delete',
        path: '/api/cloud/account-link',
        precheck: 'hub-account-link',
        audience: 'person',
        callerBar: 'front-door',
        frontDoorSubject: 'the DorkOS account link',
      },
    },
    httpErrors: { 500: { description: '`internal_error`: the unlink did not finish.' } },
    invoke: async () => {
      try {
        await ports.unlink();
        return { ok: true as const };
      } catch (err) {
        logger.error('[Cloud] Unlink failed', logError(err));
        throw new CapabilityToolError({ code: 'CLOUD_UNLINK_FAILED', error: SAYS.unlinkFailed });
      }
    },
  });

  /** `cloud.release_seat`: hand a seat back; its assignment goes away. */
  const releaseSeatCapability = defineCapability({
    id: 'cloud.release_seat',
    title: 'Hand a DorkOS account seat back',
    description:
      'Hands the seat back to its organization; the service ends its assignment. A refusal ' +
      'answers 200 with `ok: false`: the service’s own words in `problem`, or one sentence in ' +
      '`message` (not linked, or the account could not be reached). Only the owner of this DorkOS.',
    tier: 'act',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({ seatId: z.string().describe('The seat’s id.') }),
    output: CloudSeatActionSchema,
    surfaces: {
      http: {
        method: 'delete',
        path: '/api/cloud/seats/{seatId}/assignment',
        ...ownerDoor(OWNER_ONLY.seats),
      },
    },
    network: 'handler-rules',
    invoke: async (_deps, { seatId }): Promise<CloudSeatActionResponse> => {
      if (!isCloudLinked()) return NOT_LINKED;
      try {
        await releaseSeat(seatId);
        return { ok: true };
      } catch (err) {
        return cloudWriteRefusal(err, { what: 'change a seat' });
      }
    },
  });

  /** `cloud.undo_filled_credits`: put back every runtime DorkOS set to credits on a new link. */
  const undoFilledCredits = defineCapability({
    id: 'cloud.undo_filled_credits',
    title: 'Undo every DorkOS credits default DorkOS chose',
    description:
      'Puts back every runtime DorkOS set to credits on a new link. The person’s own choices ' +
      'stay. Answers the credits view as it now stands. Only the owner of this DorkOS.',
    tier: 'act',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({}),
    output: CreditsStatusSchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/cloud/credits/undo-filled',
        ...ownerDoor(OWNER_ONLY.credits),
      },
    },
    network: 'handler-rules',
    invoke: async (): Promise<CloudCreditsStatus> => {
      undoFilledDefaults();
      return creditsStatus();
    },
  });

  /** `cloud.dismiss_credits_notice`: settle one notice without changing any choice. */
  const dismissCreditsNoticeCapability = defineCapability({
    id: 'cloud.dismiss_credits_notice',
    title: 'Dismiss a DorkOS credits notice',
    description:
      'Settles one notice without changing any choice. Answers the credits view as it now ' +
      'stands. Only the owner of this DorkOS.',
    tier: 'act',
    area: null,
    areaNote: AREA_NOTE,
    // Read raw: a body that names no notice refuses with the hand route's sentence.
    input: z.object({
      kind: z.unknown().optional().describe('Which notice: `filled`, `offer` or `signed-in`.'),
      runtime: z.unknown().optional().describe('For `signed-in`, the runtime the notice is about.'),
    }),
    output: CreditsStatusSchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/cloud/credits/notices/dismiss',
        ...ownerDoor(OWNER_ONLY.creditsNotice),
      },
    },
    network: 'handler-rules',
    invoke: async (_deps, input): Promise<CloudCreditsStatus> => {
      const notice = CreditsNoticeBodySchema.safeParse(input);
      if (!notice.success) {
        throw new CapabilityToolError({
          code: 'CLOUD_CREDITS_NOTICE_INVALID',
          error: SAYS.noNotice,
        });
      }
      dismissCreditsNotice(notice.data);
      return creditsStatus();
    },
  });

  /** `cloud.cancel_move`: cancel a move that is not ready yet. */
  const cancelMoveCapability = defineCapability({
    id: 'cloud.cancel_move',
    title: 'Cancel a space move that is not ready yet',
    description:
      'While linked, this computer stops sending the export first, whatever the service ' +
      'answers. A refusal answers 200 with `ok: false`. Only the owner of this DorkOS. Off while ' +
      'spaces are off; sent `no-store`.',
    tier: 'act',
    area: null,
    areaNote: AREA_NOTE,
    input: z.object({ moveId: z.string().describe('The move’s id.') }),
    output: CloudMoveWriteSchema,
    surfaces: {
      http: {
        method: 'post',
        path: '/api/cloud/communities/moves/{moveId}/cancel',
        precheck: 'hosted-spaces',
        noStore: true,
        ...ownerDoor(OWNER_ONLY.move),
      },
    },
    network: 'handler-rules',
    invoke: async (_deps, { moveId }): Promise<CloudCommunityMoveResponse> => {
      if (!isCloudLinked()) return { ok: false, message: SPACE_NOT_LINKED };
      // Stop sending first: whatever the service answers, this process has no
      // further use for the file or the token.
      ports.uploads.discard(moveId);
      try {
        return { ok: true, move: withUpload(await cancelMove(moveId), ports.uploads) };
      } catch (error) {
        return spaceWriteRefusal(error, 'cancel a move');
      }
    },
  });

  return {
    name: 'cloud',
    capabilities: [
      cancelLinkFlow,
      checkAccountLink,
      unlinkAccount,
      releaseSeatCapability,
      setDefaultCreditsCapability,
      undoFilledCredits,
      dismissCreditsNoticeCapability,
      cancelMoveCapability,
    ],
  };
}
