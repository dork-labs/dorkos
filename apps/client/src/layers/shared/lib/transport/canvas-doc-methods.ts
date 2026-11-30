import { createFileSaveRecoveryMethods } from './file-saves/recovery-methods';
/**
 * Thin document event calls. Scope and caller identity are resolved by the server.
 * The route and work calls go through the generated API client (DOR-5473).
 */
import type {
  PageEvent,
  CanvasChannelEventReceipt,
  CanvasChannelReplayResponse,
} from '@dorkos/shared/canvas-channel-schemas';
import {
  CanvasDocRouteChangeSchema,
  CanvasDocRouteReviewSchema,
  CanvasDocRoutesSchema,
  CanvasDocWorkChangeSchema,
  CanvasDocWorkPageSchema,
  CANVAS_DOC_WORK_PAGE_MAX,
  type CanvasDocRouteApproveRequest,
  type CanvasDocRouteChange,
  type CanvasDocRouteReview,
  type CanvasDocRouteReviewRequest,
  type CanvasDocRoutes,
  type CanvasDocWork,
  type CanvasDocWorkChange,
  type CanvasDocWorkReplayRequest,
} from '@dorkos/shared/canvas-doc-routes';
import { createTransportApiClient } from './api-client';
import { readAllPages } from '../read-all-pages';
import { fetchJSON, fetchResponse } from './http-client';
import type { Transport } from '@dorkos/shared/transport';
/** Bind document event methods to an API URL. */
export function createCanvasDocMethods(baseUrl: string): Pick<
  Transport,
  | 'ingestCanvasEvent'
  | 'getCanvasChannel'
  | 'getCanvasEventReceipt'
  | 'getCanvasDocRoutes'
  | 'reviewCanvasDocRoute'
  | 'approveCanvasDocRoute'
  | 'revokeCanvasDocRoute'
  | 'getCanvasDocWork'
  | 'replayCanvasDocWork'
  | 'clearCanvasDocWork'
> & {
  originalFileSaveRecovery: NonNullable<Transport['originalFileSaveRecovery']>;
} {
  const api = createTransportApiClient(baseUrl);
  const documentPath = (id: string) => `/canvas/docs/${encodeURIComponent(id)}`;
  /** A work answer must be about the work that was asked for. */
  const sameWork = (change: CanvasDocWorkChange, batchId: string): CanvasDocWorkChange => {
    if (change.batchId !== batchId) throw new Error('The work answer belongs to other work.');
    return change;
  };
  /** A route answer must be about the route that was asked for. */
  const sameRoute = (change: CanvasDocRouteChange, routeId: string): CanvasDocRouteChange => {
    if (change.route.id !== routeId) throw new Error('The route answer belongs to another route.');
    return change;
  };
  return {
    originalFileSaveRecovery: createFileSaveRecoveryMethods(baseUrl),
    async getCanvasDocRoutes(documentId: string): Promise<CanvasDocRoutes> {
      const routes = CanvasDocRoutesSchema.parse(
        await api.call('canvas.getDocsRoutes', { path: { id: documentId } })
      );
      if (routes.documentId !== documentId)
        throw new Error('The route list belongs to another document.');
      return routes;
    },
    async reviewCanvasDocRoute(
      documentId: string,
      routeId: string,
      request: CanvasDocRouteReviewRequest
    ): Promise<CanvasDocRouteReview> {
      const review = CanvasDocRouteReviewSchema.parse(
        await api.call('canvas.createDocsRoutesReview', {
          path: { id: documentId, routeId },
          body: request,
        })
      );
      if (
        review.documentId !== documentId ||
        review.routeId !== routeId ||
        review.expiresAt !== request.expiresAt
      )
        throw new Error('The review belongs to another route or expiry.');
      return review;
    },
    async approveCanvasDocRoute(
      documentId: string,
      routeId: string,
      request: CanvasDocRouteApproveRequest
    ): Promise<CanvasDocRouteChange> {
      return sameRoute(
        CanvasDocRouteChangeSchema.parse(
          await api.call('canvas.grant_doc_route', {
            path: { id: documentId, routeId },
            body: request,
          })
        ),
        routeId
      );
    },
    async revokeCanvasDocRoute(documentId: string, routeId: string): Promise<CanvasDocRouteChange> {
      return sameRoute(
        CanvasDocRouteChangeSchema.parse(
          await api.call('canvas.revoke_doc_route', { path: { id: documentId, routeId } })
        ),
        routeId
      );
    },
    // The work comes in pages of 50 (DOR-4982); the review panel shows it whole.
    async getCanvasDocWork(documentId: string): Promise<CanvasDocWork> {
      const read = async (cursor?: string) => {
        const page = CanvasDocWorkPageSchema.parse(
          await api.call('canvas.listDocsWork', {
            path: { id: documentId },
            query: { limit: CANVAS_DOC_WORK_PAGE_MAX, ...(cursor && { cursor }) },
          })
        );
        if (page.documentId !== documentId)
          throw new Error('The work list belongs to another document.');
        return page;
      };
      const { rows } = await readAllPages(read, (page) => page.items, '/canvas/docs/work');
      // Items go by when they last changed, so one updated mid-read can repeat: keep the first.
      const seen = new Set<string>();
      const items = rows.filter((item) => !seen.has(item.batchId) && !!seen.add(item.batchId));
      return { documentId, items };
    },
    async replayCanvasDocWork(
      documentId: string,
      batchId: string,
      request: CanvasDocWorkReplayRequest
    ): Promise<CanvasDocWorkChange> {
      return sameWork(
        CanvasDocWorkChangeSchema.parse(
          await api.call('canvas.createDocsWorkReplay', {
            path: { id: documentId, batchId },
            body: request,
          })
        ),
        batchId
      );
    },
    async clearCanvasDocWork(documentId: string, batchId: string): Promise<CanvasDocWorkChange> {
      return sameWork(
        CanvasDocWorkChangeSchema.parse(
          await api.call('canvas.set_aside_doc_work', {
            path: { id: documentId, batchId },
            body: { status: 'set-aside' },
          })
        ),
        batchId
      );
    },
    // Stays hand-written: sends its own generation header and runs with no timeout (DOR-5473).
    // Bound Doc operations own one deadline on this exact controller. The HTTP helper must
    // not replace its signal with a second timeout signal; replay retains the normal timeout.
    async ingestCanvasEvent(
      documentId: string,
      event: PageEvent,
      condition: { readonly expectedGeneration: string },
      signal: AbortSignal
    ): Promise<CanvasChannelEventReceipt> {
      const response = await fetchResponse(baseUrl, `${documentPath(documentId)}/events`, {
        method: 'POST',
        body: JSON.stringify(event),
        headers: { 'X-DorkOS-Doc-Generation': condition.expectedGeneration },
        signal,
        timeout: null,
      });
      return response.json() as Promise<CanvasChannelEventReceipt>;
    },
    // Stays hand-written: `GET /api/canvas/docs/{id}/channel` has no operationId (DOR-5473).
    getCanvasChannel(
      documentId: string,
      query?: { since?: number; limit?: number }
    ): Promise<CanvasChannelReplayResponse> {
      const params = new URLSearchParams();
      if (query?.since !== undefined) params.set('since', String(query.since));
      if (query?.limit !== undefined) params.set('limit', String(query.limit));
      const suffix = params.size ? `?${params}` : '';
      return fetchJSON(baseUrl, `${documentPath(documentId)}/channel${suffix}`);
    },
    // Stays hand-written: sends its own generation header and runs with no timeout (DOR-5473).
    // Inspection uses the original operation lifetime too, including ambiguous acceptance.
    async getCanvasEventReceipt(
      documentId: string,
      eventId: string,
      condition: { readonly expectedGeneration: string },
      signal: AbortSignal
    ): Promise<CanvasChannelEventReceipt> {
      const response = await fetchResponse(
        baseUrl,
        `${documentPath(documentId)}/events/${encodeURIComponent(eventId)}`,
        {
          headers: { 'X-DorkOS-Doc-Generation': condition.expectedGeneration },
          signal,
          timeout: null,
        }
      );
      return response.json() as Promise<CanvasChannelEventReceipt>;
    },
  };
}
