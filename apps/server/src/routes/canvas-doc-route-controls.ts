/**
 * A person's route controls for one canvas document, under `/api/canvas/docs`.
 * The list of routes (`GET /:id/routes`) and allowing a reviewed one
 * (`PUT /:id/routes/:routeId/grant`) are capabilities the mount serves
 * (`canvas.list_doc_routes`, `canvas.allow_doc_route`, `services/canvas/doc-channel/doors/`).
 *
 * - `POST /:id/routes/:routeId/review` — the exact details allowing it would bind
 * - `DELETE /:id/routes/:routeId/grant` — turn a route off, every grant it holds
 *
 * Both need the operator principal the document routes already resolve
 * (`DocChannelHttp.actor`), so login, the session gate and scope authorization
 * apply exactly as they do to the document's events. The writes also need the
 * person bars an approval decision needs, and the service will not act without
 * the decision those bars mint (`route-controls/person-decision.ts`): without
 * them an agent could allow its own route to another agent from here, which is
 * the one thing `approve_doc_route` exists to stop.
 *
 * Allowing writes one `permission.answered` Activity line, as an answer on
 * `/api/approvals` does; turning off writes one `doc_route.turned_off` line of
 * its own, since it answers no request card.
 *
 * @module routes/canvas-doc-route-controls
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  PERMISSION_ANSWERED_EVENT,
  type PermissionAnsweredMetadata,
} from '@dorkos/shared/permissions';
import {
  DOC_ROUTE_TURNED_OFF_EVENT,
  type CanvasDocRoute,
  type DocRouteTurnedOffMetadata,
} from '@dorkos/shared/canvas-doc-routes';
import type { ApiEnv } from '../http/api-chain.js';
import { readJsonBody } from '@dorkos/http-kit';
import { readQuery } from '../http/request-query.js';
import { honoRequestFacts } from '../http/request-facts.js';
import type { ActivityService } from '../services/record/activity/activity-service.js';
import {
  decideAsPerson,
  type DocRoutePersonDecision,
} from '../services/canvas/doc-channel/route-controls/person-decision.js';
import { logger } from '../lib/logger.js';
import { writerForPosture } from './permissions.js';
import type { DocChannelHttpSource } from './canvas-doc-events.js';
import { docRefusalProblem } from './canvas-doc-refusal.js';
import { routeControlRefusal } from '../services/canvas/doc-channel/doors/doc-refusals.js';
import type { DocRouteAllowedRecorder } from '../services/canvas/doc-channel/doors/doc-write-capabilities.js';

const IdSchema = z.string().min(1).max(200);

/** Translate a refusal without echoing private paths, identities or evidence. */
function failure(c: Context<ApiEnv>, error: unknown): Response {
  const refusal = routeControlRefusal(error);
  if (refusal.status === 500) logger.error('[canvas-doc-route-controls] request failed', error);
  return docRefusalProblem(c, refusal);
}

/**
 * Who an Activity line about a person's document decision names, by the
 * permission honesty rule, and the word its summary starts with.
 *
 * @param decision - The person bars' proof, from `decideAsPerson`.
 */
export function writerFor(decision: DocRoutePersonDecision) {
  const writer = writerForPosture(decision.posture, decision.user);
  const who = writer.attribution === 'signed-in' ? 'You' : writer.actorLabel;
  return { writer, who };
}

/** Where a route's events go, for the Activity line. */
function destinationWords(route: CanvasDocRoute): string {
  const d = route.destination;
  if (d.kind === 'log') return 'kept on the document';
  if (d.kind === 'room') return d.agentName ? `${d.agentName} in this room` : 'this room';
  return d.agentName ?? (d.kind === 'owner' ? 'the agent that opened it' : 'an agent');
}

/**
 * Record a person's allow in the Activity feed: one `permission.answered` line, as
 * `/api/approvals` writes. `canvas.allow_doc_route` calls it, wired at boot.
 *
 * @param activity - The Activity feed, read per allow; absent writes nothing.
 */
export function docRouteAllowedRecorder(
  activity: () => Pick<ActivityService, 'emit'> | undefined
): DocRouteAllowedRecorder {
  return (decision, documentId, route, approvalId) => {
    const feed = activity();
    if (!feed) return;
    const { writer, who } = writerFor(decision);
    const metadata: PermissionAnsweredMetadata = {
      action: 'ui.approve_doc_route',
      area: null,
      answer: 'once',
      approvalId,
      blockedRequest: false,
      posture: decision.posture,
    };
    void feed.emit({
      actorType: writer.actorType,
      actorLabel: writer.actorLabel,
      ...(writer.actorId ? { actorId: writer.actorId } : {}),
      category: 'permissions',
      eventType: PERMISSION_ANSWERED_EVENT,
      resourceType: 'canvas_document',
      resourceId: documentId,
      resourceLabel: route.id,
      summary: `${who} allowed document events on route ${route.id}: ${destinationWords(route)}`,
      linkPath: null,
      metadata: metadata as unknown as Record<string, unknown>,
    });
  };
}

/**
 * Build the route-control routes, mounted inside the document routes so they
 * share that group's body limit and its `/api/canvas/docs` claim.
 *
 * @param source - The document channel, read per request; `undefined` answers 503.
 * @param activity - The Activity feed, read per request; absent writes nothing.
 */
export function createCanvasDocRouteControlRoutes(
  source: DocChannelHttpSource,
  activity: () => Pick<ActivityService, 'emit'> | undefined = () => undefined
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  function controls() {
    const deps = source();
    if (!deps?.routeControls)
      throw Object.assign(new Error(), { code: 'DOC_CHANNEL_UNAVAILABLE', status: 503 });
    return { controls: deps.routeControls, actor: deps.actor };
  }

  function params(c: Context<ApiEnv>): { id: string; routeId: string } {
    if (Object.keys(readQuery(c)).length) throw new z.ZodError([]);
    return {
      id: IdSchema.parse(c.req.param('id')),
      routeId: IdSchema.parse(c.req.param('routeId')),
    };
  }

  /** The person bars, before anything is read off the body. */
  function personOrRefuse(c: Context<ApiEnv>): DocRoutePersonDecision | Response {
    const result = decideAsPerson(honoRequestFacts(c));
    if ('decision' in result) return result.decision;
    const { status, error, code } = result.refusal;
    return docRefusalProblem(c, { status, refusal: code, detail: error });
  }

  /** One line per turn off: it answers no request card, so it has its own shape. */
  function auditTurnOff(
    decision: DocRoutePersonDecision,
    documentId: string,
    route: CanvasDocRoute,
    counts: { revokedGrants: number; cancelledApprovals: number }
  ): void {
    const feed = activity();
    if (!feed) return;
    const { writer, who } = writerFor(decision);
    const metadata: DocRouteTurnedOffMetadata = {
      documentId,
      routeId: route.id,
      ...counts,
      posture: decision.posture,
    };
    void feed.emit({
      actorType: writer.actorType,
      actorLabel: writer.actorLabel,
      ...(writer.actorId ? { actorId: writer.actorId } : {}),
      category: 'permissions',
      eventType: DOC_ROUTE_TURNED_OFF_EVENT,
      resourceType: 'canvas_document',
      resourceId: documentId,
      resourceLabel: route.id,
      summary: `${who} turned off document events on route ${route.id}`,
      linkPath: null,
      metadata: metadata as unknown as Record<string, unknown>,
    });
  }

  router.post('/:id/routes/:routeId/review', async (c) => {
    c.header('Cache-Control', 'no-store');
    const person = personOrRefuse(c);
    if (person instanceof Response) return person;
    try {
      const { id, routeId } = params(c);
      const { controls: service, actor } = controls();
      return c.json(
        await service.review(
          id,
          routeId,
          readJsonBody(c),
          actor(honoRequestFacts(c), 'write'),
          person
        )
      );
    } catch (error) {
      return failure(c, error);
    }
  });

  router.delete('/:id/routes/:routeId/grant', async (c) => {
    c.header('Cache-Control', 'no-store');
    const person = personOrRefuse(c);
    if (person instanceof Response) return person;
    try {
      const { id, routeId } = params(c);
      const { controls: service, actor } = controls();
      const { route, revokedGrantIds, cancelledApprovalIds } = await service.revoke(
        id,
        routeId,
        readJsonBody(c, { emptyAs: {} }),
        actor(honoRequestFacts(c), 'write'),
        person
      );
      auditTurnOff(person, id, route, {
        revokedGrants: revokedGrantIds.length,
        cancelledApprovals: cancelledApprovalIds.length,
      });
      return c.json({ route });
    } catch (error) {
      return failure(c, error);
    }
  });

  return router;
}
