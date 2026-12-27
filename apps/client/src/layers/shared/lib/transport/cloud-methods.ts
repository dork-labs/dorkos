/**
 * Cloud Transport methods factory — the local `/api/cloud/*` routes: the account
 * link (accounts-and-auth P2) and the plan-aware reads beside it (DOR-2027).
 * These are independent of local login: the panels that drive them are always
 * available.
 *
 * Every plan-aware read answers `{ available: false }` rather than failing when
 * this instance has no cloud account, so a caller renders an empty state instead
 * of an error. Amounts arrive as the contract's micro-unit decimal strings and
 * are formatted once, at the edge — never parsed into a float here.
 *
 * @module shared/lib/transport/cloud-methods
 */
import type {
  CloudBillingPage,
  CloudAccountDeletionResponse,
  CloudAccountExportResponse,
  CloudBillingSessionResponse,
  CloudCommunityClaimLinkResponse,
  CloudCommunityKeepResponse,
  CloudCommunityMovePollResponse,
  CloudCommunityMoveRoomResponse,
  CloudCommunityMoveResponse,
  CloudCommunityMoveStartInput,
  CloudCommunityNameCheckResponse,
  CloudCommunitySignInResponse,
  CloudCommunityRestoreResponse,
  CloudCommunityStartResponse,
  CloudCreditsNoticeDismissRequest,
  CloudCreditsStatus,
  CloudHostedCommunitiesResponse,
  CloudLinkStatus,
  CloudLinkSummary,
  CloudMembersResponse,
  CloudNudgeResponse,
  CloudOffersResponse,
  CloudOrgsResponse,
  CloudPlanResponse,
  CloudSeatActionResponse,
  CloudSeatsResponse,
  CloudUsageResponse,
  StartLinkResult,
} from '@dorkos/shared/cloud-schemas';
import { isProblem } from '@dorkos/shared/problem';
import { createTransportApiClient } from './api-client';
import { fetchJSON } from './http-client';
import { startHostedCommunityMoveOverHttp } from './community-move-methods';

/**
 * Answer a write whose reply is an `ok` envelope, handing back the server's
 * refusal of the request instead of throwing it.
 *
 * Every DorkOS account write is for the owner of this DorkOS, and the
 * server answers anyone else, and a request it can't take, with a `4xx`
 * problem document carrying one sentence in `detail` (DOR-4979). `fetchJSON`
 * throws on every non-2xx, so without this the sentence would be lost and the
 * surface would say the account could not be reached. A `5xx` still throws.
 *
 * @param send - The write, as a `fetchJSON` call.
 */
async function refusalOrAnswer<T>(
  send: () => Promise<T>
): Promise<T | { ok: false; message: string }> {
  try {
    return await send();
  } catch (err) {
    const body = (err as { body?: unknown }).body;
    if (isProblem(body) && body.status < 500 && err instanceof Error) {
      return { ok: false, message: err.message };
    }
    throw err;
  }
}

/**
 * Create the cloud-account-link methods bound to a base URL.
 *
 * @param baseUrl - Server base URL (already includes `/api`).
 */
export function createCloudMethods(baseUrl: string) {
  // The calls with an operationId go through the generated client (DOR-5473).
  // The rest have none yet; `hand-written-census.json` names each one. The
  // document types some answers looser than the contract (a refusal's `code` as
  // any string) or not at all (`{}`); the casts keep today's types.
  const api = createTransportApiClient(baseUrl);
  return {
    // The bodyless writes send no body, as they always have; their routes read none.
    // A link start sends one only to carry a chosen name; with none, the server
    // picks the default for this kind of computer.
    async startCloudLink(request: { deviceName?: string } = {}): Promise<StartLinkResult> {
      const { deviceName } = request;
      return (await api.call(
        'cloud.start_link_flow',
        deviceName ? { body: { deviceName } } : {}
      )) as StartLinkResult;
    },

    async getCloudLinkStatus(): Promise<CloudLinkStatus> {
      return (await api.call('cloud.get_account_link', {})) as CloudLinkStatus;
    },

    async cancelCloudLink(): Promise<CloudLinkStatus> {
      return (await api.call('cloud.cancel_link_flow', {})) as CloudLinkStatus;
    },

    async unlinkCloud(): Promise<{ ok: boolean }> {
      return (await api.call('cloud.unlink_account', {})) as { ok: boolean };
    },

    async getCloudStatus(): Promise<CloudLinkSummary> {
      return (await api.call('cloud.link_summary', {})) as CloudLinkSummary;
    },

    async checkCloudLink(): Promise<CloudLinkSummary> {
      return (await api.call('cloud.check_account_link', {})) as CloudLinkSummary;
    },

    async getCloudPlan(): Promise<CloudPlanResponse> {
      return (await api.call('cloud.plan', {})) as CloudPlanResponse;
    },

    async getCloudUsage(groupBy: 'seat' | 'model' | 'day'): Promise<CloudUsageResponse> {
      return (await api.call('cloud.usage', { query: { groupBy } })) as CloudUsageResponse;
    },

    async getCloudNudge(): Promise<CloudNudgeResponse> {
      return (await api.call('cloud.nudge', {})) as CloudNudgeResponse;
    },

    async getCloudOrgs(): Promise<CloudOrgsResponse> {
      return (await api.call('cloud.list_orgs', {})) as CloudOrgsResponse;
    },

    async getCloudMembers(orgId: string): Promise<CloudMembersResponse> {
      return (await api.call('cloud.list_org_members', {
        path: { orgId },
      })) as CloudMembersResponse;
    },

    async getCloudSeats(orgId: string): Promise<CloudSeatsResponse> {
      return (await api.call('cloud.list_org_seats', { path: { orgId } })) as CloudSeatsResponse;
    },

    assignCloudSeat(
      seatId: string,
      subject: { kind: 'agent' | 'user'; id: string }
    ): Promise<CloudSeatActionResponse> {
      return refusalOrAnswer(
        async () =>
          (await api.call('cloud.assign_seat', {
            path: { seatId },
            body: { subject },
          })) as CloudSeatActionResponse
      );
    },

    releaseCloudSeat(seatId: string): Promise<CloudSeatActionResponse> {
      return refusalOrAnswer(
        async () =>
          (await api.call('cloud.release_seat', { path: { seatId } })) as CloudSeatActionResponse
      );
    },

    async getCloudOffers(): Promise<CloudOffersResponse> {
      return (await api.call('cloud.offers', {})) as CloudOffersResponse;
    },

    createCloudBillingSession(
      page: CloudBillingPage,
      skuId?: string
    ): Promise<CloudBillingSessionResponse> {
      return refusalOrAnswer(
        async () =>
          (await api.call('cloud.open_billing_page', {
            path: { page },
            body: skuId === undefined ? {} : { skuId },
          })) as CloudBillingSessionResponse
      );
    },

    requestCloudAccountExport(): Promise<CloudAccountExportResponse> {
      return refusalOrAnswer(
        async () =>
          (await api.call('cloud.request_account_export', {})) as CloudAccountExportResponse
      );
    },

    requestCloudAccountDeletion(): Promise<CloudAccountDeletionResponse> {
      return refusalOrAnswer(
        async () =>
          (await api.call('cloud.request_account_deletion', {})) as CloudAccountDeletionResponse
      );
    },

    async getCloudCredits(): Promise<CloudCreditsStatus> {
      return (await api.call('cloud.get_credits', {})) as CloudCreditsStatus;
    },

    async setCloudCreditsDefault(
      runtime: string,
      useCredits: boolean
    ): Promise<CloudCreditsStatus> {
      const body = { runtime, useCredits };
      return (await api.call('cloud.updateCreditsDefault', { body })) as CloudCreditsStatus;
    },

    async undoFilledCloudCredits(): Promise<CloudCreditsStatus> {
      return (await api.call('cloud.undo_filled_credits', {})) as CloudCreditsStatus;
    },

    async dismissCloudCreditsNotice(
      request: CloudCreditsNoticeDismissRequest
    ): Promise<CloudCreditsStatus> {
      return (await api.call('cloud.dismiss_credits_notice', {
        body: request,
      })) as CloudCreditsStatus;
    },

    async listHostedCommunities(): Promise<CloudHostedCommunitiesResponse> {
      return (await api.call(
        'cloud.list_hosted_communities',
        {}
      )) as CloudHostedCommunitiesResponse;
    },

    async getCommunityAccountSignIn(): Promise<CloudCommunitySignInResponse> {
      return (await api.call(
        'cloud.get_community_sign_in_hosts',
        {}
      )) as CloudCommunitySignInResponse;
    },

    async checkHostedCommunityName(name: string): Promise<CloudCommunityNameCheckResponse> {
      return (await api.call('cloud.check_community_name', {
        query: { name },
      })) as CloudCommunityNameCheckResponse;
    },

    startHostedCommunity(input: {
      idempotencyKey: string;
      name: string;
      shortName?: string;
    }): Promise<CloudCommunityStartResponse> {
      return refusalOrAnswer(
        async () =>
          (await api.call('cloud.start_community', {
            body: input,
          })) as CloudCommunityStartResponse
      );
    },

    getHostedCommunityClaimLink(communityId: string): Promise<CloudCommunityClaimLinkResponse> {
      return refusalOrAnswer(() =>
        fetchJSON<CloudCommunityClaimLinkResponse>(
          baseUrl,
          `/cloud/communities/${encodeURIComponent(communityId)}/claim-link`,
          { method: 'POST', cache: 'no-store' }
        )
      );
    },

    keepHostedCommunity(
      communityId: string,
      expectedHeldCommunityIds: string[]
    ): Promise<CloudCommunityKeepResponse> {
      return refusalOrAnswer(
        async () =>
          (await api.call('cloud.keep_community', {
            path: { communityId },
            body: { expectedHeldCommunityIds },
          })) as CloudCommunityKeepResponse
      );
    },

    restoreHostedCommunity(communityId: string): Promise<CloudCommunityRestoreResponse> {
      const path = { communityId };
      return refusalOrAnswer(
        async () =>
          (await api.call('cloud.restore_community', { path })) as CloudCommunityRestoreResponse
      );
    },

    async checkHostedCommunityMoveRoom(
      bytes: number,
      signal?: AbortSignal
    ): Promise<CloudCommunityMoveRoomResponse> {
      return (await api.call(
        'cloud.check_move_room',
        { query: { bytes: String(bytes) } },
        { signal }
      )) as CloudCommunityMoveRoomResponse;
    },

    startHostedCommunityMove(
      file: Blob,
      input: CloudCommunityMoveStartInput,
      onProgress?: (progress: { loaded: number; total: number }) => void,
      signal?: AbortSignal
    ): Promise<CloudCommunityMoveResponse> {
      return startHostedCommunityMoveOverHttp(baseUrl, file, input, onProgress, signal);
    },

    async getHostedCommunityMove(moveId: string): Promise<CloudCommunityMovePollResponse> {
      return (await api.call('cloud.get_move', {
        path: { moveId },
      })) as CloudCommunityMovePollResponse;
    },

    cancelHostedCommunityMove(moveId: string): Promise<CloudCommunityMoveResponse> {
      const path = { moveId };
      return refusalOrAnswer(
        async () => (await api.call('cloud.cancel_move', { path })) as CloudCommunityMoveResponse
      );
    },

    retryHostedCommunityMoveUpload(moveId: string): Promise<CloudCommunityMoveResponse> {
      const path = { moveId };
      return refusalOrAnswer(
        async () => (await api.call('cloud.send_move_file', { path })) as CloudCommunityMoveResponse
      );
    },
  };
}
