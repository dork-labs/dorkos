/**
 * API documentation for a person's document route controls
 * (`routes/canvas-doc-route-controls.ts`) and work review (`routes/canvas-doc-work-review.ts`).
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  CanvasDocRouteApproveRequestSchema,
  CanvasDocRouteChangeSchema,
  CanvasDocRouteReviewRequestSchema,
  CanvasDocRouteReviewSchema,
  CanvasDocRouteRevokeRequestSchema,
  CanvasDocRoutesSchema,
  CanvasDocWorkChangeSchema,
  CanvasDocWorkSetAsideRequestSchema,
  CanvasDocWorkReplayRequestSchema,
  CanvasDocWorkPageSchema,
  CANVAS_DOC_WORK_PAGE_MAX,
} from '@dorkos/shared/canvas-doc-routes';
import { pageCursorInput, pageLimitInput } from '@dorkos/shared/paging';
import { problemResponse } from '../../../core/openapi/problem-openapi.js';

/**
 * A refusal: a problem document whose `code` follows the status and whose
 * `detail` says which of the document channel's refusals it was.
 */
const refusal = problemResponse;
const id = z.string().min(1).max(200);
const PERSON =
  'Operator only. Writes also refuse an agent identity or approval token in every posture, ' +
  'and with login on accept only a signed-in session cookie, as approval decisions do.';

/** Register the four route-control paths and the three work review paths. */
export function registerDocRouteControlsOpenApi(registry: OpenAPIRegistry): void {
  const failures = {
    400: refusal('`invalid_request`: invalid path, query or body'),
    401: refusal('`unauthenticated` or `agent_identity_unverified`: sign-in required'),
    403: refusal(
      '`person_only` (not a person), `not_from_wifi` (allowing a route from Wi-Fi), or `forbidden` (the document is out of reach; `detail` says why)'
    ),
    404: refusal('`not_found`: document, route or grant unavailable (`detail` says which)'),
    503: refusal('`temporarily_unavailable`: document routes are not composed on this server'),
  };
  registry.registerPath({
    method: 'get',
    path: '/api/canvas/docs/{id}/routes',
    tags: ['Canvas'],
    summary: 'List a document’s declared event routes and their state',
    description:
      'Operator only. A route is granted only when the grant service revalidates it now; a ' +
      'declared route nobody allowed is no_grant. Approval evidence is never returned.',
    request: { params: z.object({ id }) },
    responses: {
      200: {
        description: 'Every declared route',
        content: { 'application/json': { schema: CanvasDocRoutesSchema } },
      },
      ...failures,
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/canvas/docs/{id}/routes/{routeId}/review',
    tags: ['Canvas'],
    summary: 'Show the exact details allowing a route would bind',
    description: `${PERSON} Records nothing. reviewHash covers the document, route, declaration, app, target, types, limits and expiry.`,
    request: {
      params: z.object({ id, routeId: id }),
      body: {
        required: true,
        content: { 'application/json': { schema: CanvasDocRouteReviewRequestSchema } },
      },
    },
    responses: {
      200: {
        description: 'The reviewed binding',
        content: { 'application/json': { schema: CanvasDocRouteReviewSchema } },
      },
      ...failures,
    },
  });
  registry.registerPath({
    method: 'put',
    path: '/api/canvas/docs/{id}/routes/{routeId}/grant',
    operationId: 'canvas.grant_doc_route',
    tags: ['Canvas'],
    summary: 'Allow a reviewed route',
    description: `${PERSON} Records a person's approval through the approval service and grants it only while the current binding still matches reviewHash; otherwise 412 precondition_failed.`,
    request: {
      params: z.object({ id, routeId: id }),
      body: {
        required: true,
        content: { 'application/json': { schema: CanvasDocRouteApproveRequestSchema } },
      },
    },
    responses: {
      200: {
        description: 'The route as it now stands',
        content: { 'application/json': { schema: CanvasDocRouteChangeSchema } },
      },
      ...failures,
      409: refusal('`conflict`: the route is already on'),
      412: refusal('`precondition_failed`: the route changed since it was reviewed'),
    },
  });
  registry.registerPath({
    method: 'delete',
    path: '/api/canvas/docs/{id}/routes/{routeId}/grant',
    operationId: 'canvas.revoke_doc_route',
    tags: ['Canvas'],
    summary: 'Turn a route’s grant off',
    description: `${PERSON} New events stop starting work. Work already started keeps its recorded source.`,
    request: {
      params: z.object({ id, routeId: id }),
      body: {
        content: { 'application/json': { schema: CanvasDocRouteRevokeRequestSchema } },
      },
    },
    responses: {
      200: {
        description: 'The route as it now stands',
        content: { 'application/json': { schema: CanvasDocRouteChangeSchema } },
      },
      ...failures,
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/canvas/docs/{id}/work',
    tags: ['Canvas'],
    summary: 'List a document’s expired and in-doubt work',
    description:
      'Operator only. Work that expired unadmitted after 24 hours, or reached the agent with ' +
      'its result unknown, oldest first. Nothing here replays on its own. Event payloads are ' +
      'never returned. A page at a time, at most 50: pass `nextCursor` back as `cursor` for ' +
      'the next page; null on the last one. Items go by when they last changed, so one updated ' +
      'while you page can repeat or be missed: drop repeats by `batchId`. A cursor from another ' +
      'document, or one this list did not give, is refused `invalid_request`.',
    request: {
      params: z.object({ id }),
      query: z.object({
        cursor: pageCursorInput,
        limit: pageLimitInput(CANVAS_DOC_WORK_PAGE_MAX),
      }),
    },
    responses: {
      200: {
        description: 'One page of the work waiting on a person',
        content: { 'application/json': { schema: CanvasDocWorkPageSchema } },
      },
      ...failures,
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/canvas/docs/{id}/work/{batchId}/replay',
    tags: ['Canvas'],
    summary: 'Run reviewed work again as new work',
    description: `${PERSON} Needs current ownership and the route's current grant, both checked again now. Queues the same inputs as a new batch and generation, once. In-doubt work also needs confirmRepeat: true, since it may already have run.`,
    request: {
      params: z.object({ id, batchId: id }),
      body: {
        required: true,
        content: { 'application/json': { schema: CanvasDocWorkReplayRequestSchema } },
      },
    },
    responses: {
      200: {
        description: 'What was replayed, with the new batch',
        content: { 'application/json': { schema: CanvasDocWorkChangeSchema } },
      },
      ...failures,
      409: refusal(
        '`conflict`: already reviewed, not reviewable, still running, no current grant, newer work waiting, inputs gone, or confirmation missing (`detail` says which)'
      ),
      412: refusal('`precondition_failed`: the route changed, so this work can’t run again'),
    },
  });
  registry.registerPath({
    method: 'patch',
    path: '/api/canvas/docs/{id}/work/{batchId}',
    operationId: 'canvas.set_aside_doc_work',
    tags: ['Canvas'],
    summary: 'Set reviewed work aside without running it',
    description: `${PERSON} The body is \`{ status: "set-aside" }\`, the one status a person may set; any other is a 400. Needs current ownership; no grant, since it starts nothing. In-doubt work frees its route.`,
    request: {
      params: z.object({ id, batchId: id }),
      body: {
        required: true,
        content: { 'application/json': { schema: CanvasDocWorkSetAsideRequestSchema } },
      },
    },
    responses: {
      200: {
        description: 'What was cleared',
        content: { 'application/json': { schema: CanvasDocWorkChangeSchema } },
      },
      ...failures,
      409: refusal(
        '`conflict`: already reviewed, not reviewable, or still running (`detail` says which)'
      ),
    },
  });
}
