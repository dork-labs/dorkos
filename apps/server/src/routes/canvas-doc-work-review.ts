/**
 * A person's review of a canvas document's unfinished work, under `/api/canvas/docs`.
 * The list of work waiting on a person (`GET /:id/work`, a page at a time) is a
 * capability the mount serves (`canvas.list_doc_work`, `services/canvas/doc-channel/doors/`).
 *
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
 * The network keeps both writes: a replay is one run under a route that is already
 * allowed (by a person, or the opener's own route), clearing only narrows, and
 * allowing a route stays refused there. Both are network-reachable by design
 * (`http/hand-routes/allowlist.ts`, Security's ruling, DOR-5267). A replay from
 * a held device (the owner's sign-in on a device not let run agents,
 * `heldNetworkOwner`) is refused `person_only` ({@link HELD_DEVICE_REPLAY}): it
 * never proves the person, and a replay asks an agent to run.
 *
 * @module routes/canvas-doc-work-review
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  DOC_WORK_REVIEWED_EVENT,
  type CanvasDocWorkChange,
  type DocWorkReviewedMetadata,
} from '@dorkos/shared/canvas-doc-routes';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody } from '@dorkos/http-kit';
import { readQuery } from '../http/request-query.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { heldNetworkOwner } from '../services/todos/caller.js';
import type { ActivityService } from '../services/record/activity/activity-service.js';
import {
  decideAsPerson,
  type DocRoutePersonDecision,
} from '../services/canvas/doc-channel/route-controls/person-decision.js';
import { logger } from '../lib/logger.js';
import { writerFor } from './canvas-doc-route-controls.js';
import type { DocChannelHttpSource } from './canvas-doc-events.js';
import { docRefusalProblem } from './canvas-doc-refusal.js';
import { workRefusal } from '../services/canvas/doc-channel/doors/doc-refusals.js';

const IdSchema = z.string().min(1).max(200);

/**
 * What a held device reads when it asks to run document work again.
 *
 * @internal Exported for testing.
 */
export const HELD_DEVICE_REPLAY =
  'Run this work again at this computer, or from a device allowed to run agents.';

/** Translate a refusal without echoing payloads, paths or authority evidence. */
function failure(c: Context<ApiEnv>, error: unknown): Response {
  const refusal = workRefusal(error);
  if (refusal.status === 500) logger.error('[canvas-doc-work-review] request failed', error);
  return docRefusalProblem(c, refusal);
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

  const reviewWork = (action: 'replay' | 'clear') => async (c: Context<ApiEnv>) => {
    c.header('Cache-Control', 'no-store');
    // A held device never proves the person, and a replay asks an agent to run (Security, t1j).
    if (action === 'replay' && heldNetworkOwner(honoRequestFacts(c))) {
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
