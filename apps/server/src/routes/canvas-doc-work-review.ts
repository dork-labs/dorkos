/**
 * A person's review of a canvas document's unfinished work, under `/api/canvas/docs`.
 *
 * - `GET  /:id/work` — work that expired or ended in doubt, waiting on a person, a page at a time
 * - `POST /:id/work/:batchId/replay` — run it again as new work (`confirmRepeat` for in-doubt)
 * - `PATCH /:id/work/:batchId` `{ status: 'set-aside' }` — set it aside without running it
 *
 * The same bars as the route controls beside it (`canvas-doc-route-controls.ts`):
 * the operator principal for every route, and for the writes the person bars an
 * approval decision needs, minted by `decideAsPerson`. An agent cannot replay its
 * own work here. Each write records one `doc_work.reviewed` Activity line, in
 * the `permissions` category beside the route controls' own lines: it is a
 * person's decision about what an agent is asked to do, and that history is
 * kept past the retention prune.
 *
 * Wi-Fi keeps both writes: a replay is one run under a route that is already
 * allowed (by a person, or the opener's own route), clearing only narrows, and
 * allowing a route stays refused there. Both are network-reachable by design
 * (`http/hand-routes/allowlist.ts`, Security's ruling, DOR-5267). A replay from
 * a held device (the owner's sign-in on a device not let run agents,
 * `heldWifiOwner`) is refused `person_only` ({@link HELD_DEVICE_REPLAY}): it
 * never proves the person, and a replay asks an agent to run.
 *
 * @module routes/canvas-doc-work-review
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { INVALID_CURSOR_DETAIL, pageCursorInput, pageLimitInput } from '@dorkos/shared/paging';
import {
  CANVAS_DOC_WORK_PAGE_MAX,
  DOC_WORK_REVIEWED_EVENT,
  type CanvasDocWorkChange,
  type DocWorkReviewedMetadata,
} from '@dorkos/shared/canvas-doc-routes';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody } from '@dorkos/http-kit';
import { readQuery } from '../http/request-query.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { heldWifiOwner } from '../services/todos/caller.js';
import type { ActivityService } from '../services/activity/activity-service.js';
import {
  decideAsPerson,
  type DocRoutePersonDecision,
} from '../services/canvas/doc-channel/route-controls/person-decision.js';
import { logger } from '../lib/logger.js';
import { encodePageCursor, openPageCursor } from '../lib/paging/keyset-page.js';
import { writerFor } from './canvas-doc-route-controls.js';
import type { DocChannelHttpSource } from './canvas-doc-events.js';
import { docRefusalProblem } from './canvas-doc-refusal.js';

const IdSchema = z.string().min(1).max(200);

/** The work list's query: a page of at most {@link CANVAS_DOC_WORK_PAGE_MAX}, nothing else. */
const WorkPageQuerySchema = z
  .object({ cursor: pageCursorInput, limit: pageLimitInput(CANVAS_DOC_WORK_PAGE_MAX) })
  .strict();

/** A cursor the work list did not give. */
class BadCursorError extends Error {}
const badCursor = () => new BadCursorError();

/** What a held device reads when it asks to run document work again. */
export const HELD_DEVICE_REPLAY =
  'Run this work again at this computer, or from a device allowed to run agents.';

/** One honest sentence per refusal code; a code not listed falls back by status. */
const CODE_MESSAGES: Record<string, string> = {
  INVALID_DOC_WORK_REQUEST: 'The request is not valid.',
  PERSON_REQUIRED: 'Only a person in DorkOS can run or clear document work.',
  WORK_NOT_FOUND: 'That work is not on this document.',
  WORK_NOT_REVIEWABLE: 'That work is not waiting on review.',
  WORK_ALREADY_REVIEWED: 'That work was already run again or cleared.',
  WORK_STILL_RUNNING: 'This work may still be running. Try again once it stops.',
  CONFIRM_REPEAT_REQUIRED: 'This may already have run. Confirm before running it again.',
  GRANT_REQUIRED: 'This route is off. Allow it before running the work again.',
  ROUTE_CHANGED: 'The route changed. It no longer takes this work.',
  INPUTS_GONE: 'Some of this work’s events are no longer kept.',
  ROUTE_BUSY: 'Newer work is waiting on this route, so this can’t run again now.',
  GRANT_REVOKED: 'This route is off. Allow it before running the work again.',
  GRANT_EXPIRED: 'This route’s approval ended. Allow it again first.',
  MANIFEST_CHANGED: 'The document’s app changed. Allow the route again first.',
  CANVAS_DOCUMENT_NOT_FOUND: 'The document is not available.',
  DOC_CHANNEL_UNAVAILABLE: 'Document work is not available yet.',
};
const STATUS_MESSAGES: Record<number, string> = {
  400: 'The request is not valid.',
  401: 'Sign in to review document work.',
  403: 'This work cannot be changed right now.',
  404: 'The document or work is not available.',
  409: 'The work changed. Refresh and try again.',
  503: 'Document work is not available yet.',
};

/** Translate a refusal without echoing payloads, paths or authority evidence. */
function failure(c: Context<ApiEnv>, error: unknown): Response {
  const refusal = error as { code?: unknown; status?: unknown };
  let status =
    typeof refusal?.status === 'number' && refusal.status >= 400 && refusal.status <= 599
      ? refusal.status
      : 500;
  let code = typeof refusal?.code === 'string' ? refusal.code : 'DOC_WORK_FAILED';
  if (error instanceof z.ZodError) {
    status = 400;
    code = 'INVALID_DOC_WORK_REQUEST';
  } else if (refusal?.code === 'AGENT_IDENTITY_UNVERIFIED') status = 401;
  if (status === 500) logger.error('[canvas-doc-work-review] request failed', error);
  const message =
    CODE_MESSAGES[code] ?? STATUS_MESSAGES[status] ?? 'The request could not be completed.';
  return docRefusalProblem(c, { status, refusal: code, detail: message });
}

/**
 * Build the work review routes, mounted inside the document routes so they
 * share that group's body limit and its `/api/canvas/docs` claim.
 *
 * @param source - The document channel, read per request; `undefined` answers 503.
 * @param activity - The Activity feed, read per request; absent writes nothing.
 */
export function createCanvasDocWorkReviewRoutes(
  source: DocChannelHttpSource,
  activity: () => Pick<ActivityService, 'emit'> | undefined = () => undefined
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  function review() {
    const deps = source();
    if (!deps?.workReview)
      throw Object.assign(new Error(), { code: 'DOC_CHANNEL_UNAVAILABLE', status: 503 });
    return { review: deps.workReview, actor: deps.actor };
  }

  function params(c: Context<ApiEnv>): { id: string; batchId: string } {
    if (Object.keys(readQuery(c)).length) throw new z.ZodError([]);
    return {
      id: IdSchema.parse(c.req.param('id')),
      batchId: IdSchema.parse(c.req.param('batchId')),
    };
  }

  /** The person bars, before anything is read off the body. */
  function personOrRefuse(c: Context<ApiEnv>): DocRoutePersonDecision | Response {
    const result = decideAsPerson(honoRequestFacts(c), 'unfinished document work');
    if ('decision' in result) return result.decision;
    const { status, error, code } = result.refusal;
    return docRefusalProblem(c, { status, refusal: code, detail: error });
  }

  /** One line per replay or clear, naming who did it by the permission honesty rule. */
  function audit(
    decision: DocRoutePersonDecision,
    documentId: string,
    change: CanvasDocWorkChange
  ): void {
    const feed = activity();
    if (!feed) return;
    const { writer, who } = writerFor(decision);
    const metadata: DocWorkReviewedMetadata = {
      documentId,
      routeId: change.routeId,
      batchId: change.batchId,
      action: change.action,
      previousStatus: change.previousStatus,
      posture: decision.posture,
    };
    const what =
      change.action === 'replayed'
        ? change.previousStatus === 'in_doubt'
          ? 'ran uncertain document work again'
          : 'ran expired document work again'
        : change.previousStatus === 'in_doubt'
          ? 'cleared uncertain document work'
          : 'cleared expired document work';
    void feed.emit({
      actorType: writer.actorType,
      actorLabel: writer.actorLabel,
      ...(writer.actorId ? { actorId: writer.actorId } : {}),
      category: 'permissions',
      eventType: DOC_WORK_REVIEWED_EVENT,
      resourceType: 'canvas_document',
      resourceId: documentId,
      resourceLabel: change.routeId,
      summary: `${who} ${what} on route ${change.routeId}`,
      linkPath: null,
      metadata: metadata as unknown as Record<string, unknown>,
    });
  }

  // A page at a time, oldest first by when each item last changed (a key that
  // can move, so an item can repeat across pages), cut in SQL (DOR-4982). Only
  // the operator reads it, so the cursor is plain, bound to its document.
  router.get('/:id/work', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const { cursor, limit } = WorkPageQuerySchema.parse(readQuery(c));
      const id = IdSchema.parse(c.req.param('id'));
      const list = `canvas-doc-work:${id}`;
      const after = cursor === undefined ? undefined : openPageCursor(list, cursor, badCursor);
      const { review: service, actor } = review();
      const { next, ...work } = await service.list(id, actor(honoRequestFacts(c), 'read'), {
        ...(after && { after }),
        limit,
      });
      return c.json({ ...work, nextCursor: next ? encodePageCursor(list, next) : null });
    } catch (error) {
      if (error instanceof BadCursorError)
        return problem(c, 'invalid_request', { detail: INVALID_CURSOR_DETAIL });
      return failure(c, error);
    }
  });

  const reviewWork = (action: 'replay' | 'clear') => async (c: Context<ApiEnv>) => {
    c.header('Cache-Control', 'no-store');
    // A held device never proves the person, and a replay asks an agent to run (Security, t1j).
    if (action === 'replay' && heldWifiOwner(honoRequestFacts(c))) {
      return problem(c, 'person_only', { detail: HELD_DEVICE_REPLAY });
    }
    const person = personOrRefuse(c);
    if (person instanceof Response) return person;
    try {
      const { id, batchId } = params(c);
      const { review: service, actor } = review();
      const change = await service[action](
        id,
        batchId,
        readJsonBody(c, { emptyAs: {} }),
        actor(honoRequestFacts(c), 'write'),
        person
      );
      audit(person, id, change);
      return c.json(change);
    } catch (error) {
      return failure(c, error);
    }
  };
  // Replay asks for a new run; setting aside changes the work's own status.
  router.post('/:id/work/:batchId/replay', reviewWork('replay'));
  router.patch('/:id/work/:batchId', reviewWork('clear'));

  return router;
}
