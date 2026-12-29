import { createCanvasDocRouteControlRoutes } from './canvas-doc-route-controls.js';
import { createCanvasDocWorkReviewRoutes } from './canvas-doc-work-review.js';
import type { DocRouteControls } from '../services/canvas/doc-channel/route-controls/controls.js';
import type { DocWorkReview } from '../services/canvas/doc-channel/route-controls/work-review.js';
import type { ActivityService } from '../services/record/activity/activity-service.js';
import type { InstallationFileWrites } from '../services/canvas/doc-channel/writes/installation-file-writes.js';
/**
 * The document group, behind the app's host, origin and session gates: its body
 * rule, a person's route controls and work review. The document's reads, the
 * events its page sends and finishing one of its file saves are capabilities the
 * mount serves (`services/canvas/doc-channel/doors/`).
 */
import type { ServerResponse } from 'node:http';
import bodyParser from 'body-parser';
import { Hono } from 'hono';
import type { ApiEnv } from '../http/api-chain.js';
import { problemBody, underMount, type BodyRule } from '@dorkos/http-kit';
import type { RequestFacts } from '../http/request-facts.js';
import type { CallerIdentity } from '../services/core/capabilities/context/caller.js';
import type { DocChannelActor } from '../services/canvas/doc-channel/authorization.js';
import type { DocChannelAccess } from '../services/canvas/doc-channel/http-composition.js';
import type { DocChannelService } from '../services/canvas/doc-channel/service.js';
import type {
  DocChannelMetrics,
  DocChannelHttpOutcome,
} from '../services/telemetry/doc-channel-metrics.js';

/** Where the routes read the document channel from, at request time. */
export type DocChannelHttpSource = () => DocChannelHttp | undefined;

/** Record one answer's outcome once it has gone out. */
function observeResult(
  res: ServerResponse,
  metrics: DocChannelMetrics | undefined,
  operation: 'ingest',
  outcome: DocChannelHttpOutcome
): void {
  res.once('finish', () => {
    try {
      metrics?.recordHttpResult(operation, outcome);
    } catch {
      /* A completed response cannot be changed or retried by observability. */
    }
  });
}
/** The composition root resolves authenticated callers; page envelopes carry no authority. */
export interface DocChannelHttp {
  fileWrites?: InstallationFileWrites;
  service: DocChannelService;
  metrics?: DocChannelMetrics;
  /** A person's route controls (`routes/canvas-doc-route-controls.ts`). */
  routeControls?: DocRouteControls;
  /** A person's review of expired and in-doubt work (`routes/canvas-doc-work-review.ts`). */
  workReview?: DocWorkReview;
  /** Who a request is to the document channel, at the access it asks for (`http-composition.ts`). */
  actor(caller: RequestFacts, access: DocChannelAccess): DocChannelActor;
  /** Who a caller the server already named is to the document channel (`http-composition.ts`). */
  actorOf(caller: CallerIdentity | undefined, binding: string | undefined): DocChannelActor;
}

/**
 * Who a request is to the document channel, for the doors the mount serves
 * (`http.documentActor`). Those doors answer `503` before they ask it when the channel is not up,
 * so an absent one is refused as one.
 *
 * @param channel - The document channel, if it is up.
 * @param facts - The request, as the server read it.
 * @param access - What it asks to do.
 */
export function documentActorOf(
  channel: Pick<DocChannelHttp, 'actor'> | undefined,
  facts: RequestFacts,
  access: DocChannelAccess
): DocChannelActor {
  if (!channel) throw Object.assign(new Error(), { code: 'DOC_CHANNEL_UNAVAILABLE', status: 503 });
  return channel.actor(facts, access);
}

/** The ingest path, `/api/canvas/docs/:id/events`. */
const INGEST_PATH = /^\/api\/canvas\/docs\/[^/]+\/events\/?$/i;

/**
 * The body rule for every path under `/api/canvas/docs`: page envelopes have a
 * smaller wire ceiling than ordinary API requests, and a malformed one gets
 * this group's own 400 rather than the chain's.
 *
 * @param metrics - The document metrics, read when a body is refused.
 */
export function canvasDocBodyRule(metrics: () => DocChannelMetrics | undefined): BodyRule {
  return {
    matches: (_method, path) => underMount(path, '/api/canvas/docs'),
    parse: bodyParser.json({ limit: '16kb' }),
    answerFailure: (error, { method, path, outgoing }) => {
      const tooLarge = (error as { type?: unknown }).type === 'entity.too.large';
      if (method === 'POST' && INGEST_PATH.test(path)) {
        observeResult(outgoing, metrics(), 'ingest', {
          kind: 'refused',
          reason: tooLarge ? 'too_large' : 'invalid',
        });
      }
      return tooLarge
        ? {
            status: 413,
            body: problemBody('request_too_large', {
              detail: 'The document event is too large. Send a smaller one.',
            }),
          }
        : {
            status: 400,
            body: problemBody('malformed_request', {
              detail: 'The document event is not valid JSON.',
            }),
          };
    },
  };
}

/**
 * Build the document group's hand routes.
 *
 * @param source - The document channel, read per request; `undefined` answers 503.
 * @param activity - The Activity feed the route controls record answers in.
 */
export function createCanvasDocEventRoutes(
  source: DocChannelHttpSource,
  activity?: () => Pick<ActivityService, 'emit'> | undefined
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  // Claim every path under `/api/canvas/docs`, served or not, so a request to
  // one no route serves still gets this group's body limit before its `/api`
  // 404, as it always had.
  router.route('/', createCanvasDocRouteControlRoutes(source, activity));
  router.route('/', createCanvasDocWorkReviewRoutes(source, activity));
  router.all('*', (c) => c.notFound());
  return router;
}
