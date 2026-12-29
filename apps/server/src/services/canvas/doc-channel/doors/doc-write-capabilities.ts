/**
 * Writing to a canvas document's channel, as capabilities the mount serves on the paths they
 * always had (DOR-4978):
 *
 * | Capability                     | Path                                                     |
 * | ------------------------------ | -------------------------------------------------------- |
 * | `canvas.send_doc_event`        | `POST /api/canvas/docs/{id}/events`                       |
 * | `canvas.recover_doc_file_save` | `POST /api/canvas/docs/{id}/file-saves/{eventId}/recover` |
 * | `canvas.allow_doc_route`       | `PUT /api/canvas/docs/{id}/routes/{routeId}/grant`        |
 *
 * ## Who the caller is: the document channel's own answer
 *
 * Each asks the channel's one caller function at write (`http.documentActor`,
 * `context.documentActor`), made by the server from the real request, so the person, an agent in
 * the document's room and nobody else write as before. It is asked in the handler's turn, after
 * the checks the hand routes ran first. A document grant is tied to the request that carried it,
 * so `/invoke`, `dorkos call` and every tool are refused: only the document's own path writes.
 *
 * Allowing a route is a person's alone: the `decision-authority` bar runs on the real request, and
 * the route controls take only the decision minted from that bar's own pass (`person-decision.ts`).
 * It then waits for the owner to confirm it's them, and the bar, the document channel's caller and
 * the decision are all the confirming request's.
 *
 * ## Same answers as the hand routes
 *
 * Every refusal is the hand route's own status, code and sentence (`doc-refusals.ts`). Each body
 * is handed over whole (`http.bodyField`) and checked here, after what the hand route checked
 * first. The body's size limit stays the group's own rule (`canvasDocBodyRule`), which answers
 * before any route. A device on your network sends events as it did; the recovery stays refused
 * from the network by the central list (`network-level.ts`), and so does allowing a route.
 *
 * No MCP surface: an agent reaches its documents through its own in-session tools.
 *
 * @module services/canvas/doc-channel/doors/doc-write-capabilities
 */
import { z } from 'zod';
import {
  CanvasChannelEventIdSchema,
  CanvasChannelEventReceiptSchema,
  CanvasChannelEventTypeSchema,
} from '@dorkos/shared/canvas-channel-schemas';
import {
  FileSaveRecoverBodySchema,
  FileSaveRecoverResultSchema,
  FileSaveRecoveryLookupSchema,
} from '@dorkos/shared/file-save/recovery';
import {
  CanvasDocRouteApproveRequestSchema,
  CanvasDocRouteChangeSchema,
  type CanvasDocRoute,
} from '@dorkos/shared/canvas-doc-routes';
import {
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../../core/capabilities/registry.js';
import { logger } from '../../../../lib/logger.js';
import type { DocChannelMetrics } from '../../../telemetry/doc-channel-metrics.js';
import { DocChannelNotFoundError, type DocChannelActor } from '../authorization.js';
import type { DocChannelService } from '../service.js';
import {
  recoverOriginalDocumentFileSave,
  type InstallationFileWrites,
} from '../writes/installation-file-writes.js';
import type { DocRouteControls } from '../route-controls/controls.js';
import { decisionOfPass, type DocRoutePersonDecision } from '../route-controls/person-decision.js';
import { answer, count, countRefusal, documentIdOf, refusal } from './doc-door.js';
import { eventRefusal, fileSaveRefusal, routeControlRefusal } from './doc-refusals.js';

/** The document channel as the writes use it, read per call. */
interface DocWriteChannel {
  readonly service: Pick<DocChannelService, 'ingestEvent'>;
  readonly metrics?: Pick<DocChannelMetrics, 'recordHttpResult'>;
  readonly fileWrites?: InstallationFileWrites;
  readonly routeControls?: Pick<DocRouteControls, 'approve'>;
}

/** Writes the Activity line for a route a person allowed (`routes/canvas-doc-route-controls.ts`). */
export type DocRouteAllowedRecorder = (
  decision: DocRoutePersonDecision,
  documentId: string,
  route: CanvasDocRoute,
  approvalId: string
) => void;

/** What the document writes need: the channel, which boot hands over once it is composed. */
interface CanvasDocWriteDeps {
  /** The document channel, or `undefined` until it is up (the writes answer `503`). */
  readonly channel: () => DocWriteChannel | undefined;
  /** Records a route a person allowed; absent, nothing is recorded. */
  readonly recordRouteAllowed?: DocRouteAllowedRecorder;
}

declare module '../../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** A canvas document's writes, on `/api/canvas/docs/{id}` (DOR-4978). */
    canvasDocWriteDeps?: CanvasDocWriteDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function writeDepsOf(deps: CapabilityDeps): CanvasDocWriteDeps {
  if (!deps.canvasDocWriteDeps) throw new Error('Canvas document writes are unavailable.');
  return deps.canvasDocWriteDeps;
}

/**
 * Who the caller is to the document channel, at write. The registry refuses every call that
 * carries no answer before the handler runs, so an absent one is a fault.
 *
 * @param context - Who calls, as the mount worked it out.
 */
function writerOf(context: CapabilityHandlerContext): DocChannelActor {
  if (!context.documentActor) throw new Error('A document write has no caller.');
  return context.documentActor();
}

/** The document a path names. Each handler checks it in its hand route's own order. */
const DocumentId = z.string().describe('The document’s id.');

/**
 * A page's event as the API document shows it. The channel parses it with `PageEventSchema`,
 * whose recursive JSON payload the generated client cannot spell, so the payload is shown as any
 * JSON value.
 */
const PageEventDoc = z
  .object({
    v: z.literal(1),
    id: CanvasChannelEventIdSchema.describe('A UUID the page makes; a repeat is a duplicate.'),
    type: CanvasChannelEventTypeSchema.describe(
      'Dot-separated. Types starting `doc.` or `state.`, and a few others, are kept for DorkOS.'
    ),
    payload: z.unknown().describe('Any JSON value.'),
    coalesceKey: z.string().min(1).max(128).optional(),
    ts: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

/** `canvas.send_doc_event`: record one event a document's page sent. */
const sendDocEventCapability = defineCapability({
  id: 'canvas.send_doc_event',
  title: 'Send an event from a document to its channel',
  description:
    'Records one event a canvas document’s page sent, and passes it to each route the ' +
    'document has on for its type. The whole event is at most 16 KB. Sending the same `id` ' +
    'again answers the first receipt with 200 and records nothing.',
  tier: 'act',
  area: null,
  areaNote: 'a document the caller already reaches, written as the document channel decides',
  input: z.object({
    id: DocumentId,
    event: z.unknown().optional().describe('The page’s event.'),
  }),
  httpBody: PageEventDoc,
  output: CanvasChannelEventReceiptSchema,
  httpErrors: {
    400: { description: '`invalid_request`: the event or the document id is not valid.' },
    404: { description: '`not_found`: the document is not available to this caller.' },
    409: { description: '`conflict`: the document changed; refresh it before trying again.' },
    413: { description: '`request_too_large`: the event is too large.' },
    422: { description: '`invalid_request`: the document’s app does not accept this event.' },
    429: {
      description:
        '`rate_limited`: the document has too many pending events; `retryAfterMs` says how long ' +
        'to wait.',
    },
    500: { description: '`internal_error`: the event could not be handled.' },
    503: { description: '`temporarily_unavailable`: document events are not up yet.' },
    507: { description: '`internal_error`: the event could not be saved.' },
  },
  // Answers a device on your network, as its hand route did; its handler keeps no network rule.
  network: 'handler-rules',
  surfaces: {
    http: {
      method: 'post',
      path: '/api/canvas/docs/{id}/events',
      success: 201,
      successes: [200, 201],
      bodyField: 'event',
      documentActor: 'write',
    },
  },
  invoke: (deps, { id, event }, context) =>
    answer(
      eventRefusal,
      async () => {
        const channel = writeDepsOf(deps).channel();
        if (!channel) throw refusal('DOC_CHANNEL_UNAVAILABLE', 503);
        const receipt = await channel.service.ingestEvent(
          documentIdOf(id),
          event,
          writerOf(context)
        );
        count(channel.metrics, 'ingest', { kind: 'success' });
        context.httpAnswer?.status(receipt.receipt.status === 'duplicate' ? 200 : 201);
        return receipt;
      },
      countRefusal(() => writeDepsOf(deps).channel()?.metrics, 'ingest')
    ),
});

/** `canvas.recover_doc_file_save`: read or finish one original-file save's receipt. */
const recoverDocFileSaveCapability = defineCapability({
  id: 'canvas.recover_doc_file_save',
  title: 'Check or finish one of a document’s file saves',
  description:
    'Inspect or complete one original save’s receipt without repeating its file effect. Takes ' +
    'only the document’s expected full incarnation. The owner, source, path and replacement ' +
    'must match exactly for a staged save to complete; one with no replacement stays manual. A ' +
    'returned receipt is historical, and whether the file matches it now is observed ' +
    'separately. Only the install owner. Takes no query.',
  tier: 'act',
  area: null,
  areaNote: 'the install owner’s own save evidence; every other caller is refused',
  input: z.object({
    id: DocumentId,
    eventId: z.string().describe('The save’s id, a UUID.'),
    recovery: z.unknown().optional().describe('What the caller expects the document to be.'),
  }),
  httpBody: FileSaveRecoverBodySchema,
  output: FileSaveRecoverResultSchema,
  httpErrors: {
    400: { description: '`invalid_request`: a query was sent, or the request is not valid.' },
    404: {
      description:
        '`not_found`: no such save or document, or not the owner; `detail` names the check that ' +
        'refused, for the owner.',
    },
    503: {
      description: '`temporarily_unavailable`: save evidence is not up right now; nothing changed.',
    },
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/canvas/docs/{id}/file-saves/{eventId}/recover',
      noStore: true,
      bodyField: 'recovery',
      refuseUnknownQuery: true,
      documentActor: 'write',
      inputRefusal: { detail: 'That save recovery request isn’t valid.' },
    },
  },
  invoke: (deps, { id, eventId, recovery }, context) =>
    answer(
      fileSaveRefusal,
      async () => {
        const body = FileSaveRecoverBodySchema.parse(recovery);
        const lookup = FileSaveRecoveryLookupSchema.parse({ ...body, documentId: id, eventId });
        const writes = writeDepsOf(deps).channel()?.fileWrites;
        if (!writes) throw undefined;
        if (!isOperator(context)) throw new DocChannelNotFoundError({ reason: 'not_operator' });
        // The writer is handed no credential: the door decided who is asking.
        return recoverOriginalDocumentFileSave(writes, lookup, { headers: {} });
      },
      (words, error) => {
        if (error instanceof DocChannelNotFoundError)
          logger.info('[file-saves] a document save check refused', {
            reason: error.reason ?? null,
          });
        else if (error !== undefined && !(error instanceof z.ZodError) && words.status === 503)
          logger.warn('[file-saves] save evidence failed', { error });
      }
    ),
});

/**
 * Whether the document channel's caller function answers the operator. An agent token that does
 * not verify is refused as any other caller that is not the operator; a write with no person
 * session keeps its own refusal, so the app asks for the password.
 */
function isOperator(context: CapabilityHandlerContext): boolean {
  try {
    return writerOf(context).principal.claims.kind === 'operator';
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'AGENT_IDENTITY_UNVERIFIED') return false;
    throw error;
  }
}

/**
 * The channel's route controls, or its `503`.
 *
 * @param deps - The registry's deps.
 */
function routeControlsOf(deps: CapabilityDeps): Pick<DocRouteControls, 'approve'> {
  const controls = writeDepsOf(deps).channel()?.routeControls;
  if (!controls) throw refusal('DOC_CHANNEL_UNAVAILABLE', 503);
  return controls;
}

/** The ids a route control's path names. */
const RoutePathId = z.string().min(1).max(200);

/** `canvas.allow_doc_route`: a person allows a route they reviewed. */
const allowDocRouteCapability = defineCapability({
  id: 'canvas.allow_doc_route',
  title: 'Allow one of a document’s routes',
  description:
    'Lets a document’s events go where one of its routes says, until `expiresAt`. Takes the ' +
    '`reviewHash` a review answered, and allows only what that review showed. Waits for the ' +
    'owner to confirm it’s them. A person’s only, at this computer or over remote access.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s own yes to a document route; agents are refused',
  input: z.object({
    id: RoutePathId.describe('The document’s id.'),
    routeId: RoutePathId.describe('The route’s id, as the document declares it.'),
    grant: z.unknown().optional().describe('What the person reviewed.'),
  }),
  httpBody: CanvasDocRouteApproveRequestSchema,
  output: CanvasDocRouteChangeSchema,
  httpErrors: {
    400: { description: '`invalid_request`: a query was sent, or the request is not valid.' },
    403: {
      description:
        '`person_only`: not a person; `operator_only`: not the owner; `not_from_network`: from ' +
        'your network; `forbidden`: the route cannot be allowed (`detail` says why).',
    },
    404: { description: '`not_found`: no such document or route (`detail` says which).' },
    409: { description: '`conflict`: the route is already on.' },
    412: { description: '`precondition_failed`: the route changed since it was reviewed.' },
    503: { description: '`temporarily_unavailable`: document routes are not up yet.' },
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/canvas/docs/{id}/routes/{routeId}/grant',
      noStore: true,
      bodyField: 'grant',
      refuseUnknownQuery: true,
      documentActor: 'write',
      inputRefusal: { detail: 'The route request is not valid.' },
      audience: 'person',
      callerBar: 'decision-authority',
      decisionSubject: 'which document routes are on',
      stepUp: { kind: 'setting', subject: 'which document routes are on' },
    },
  },
  // A standing route outlasts its request, so it waits for the owner (DOR-4355).
  stepUpHold: {
    action: 'canvas.route-approve',
    statement: (deps, { id, routeId, grant }) =>
      answer(routeControlRefusal, async () => {
        routeControlsOf(deps);
        return {
          target: `${id}:${routeId}`,
          input: { documentId: id, routeId, body: grant },
          reason: `Allow document events on route ${routeId}.`,
        };
      }),
  },
  invoke: (deps, { id, routeId, grant }, context) =>
    answer(
      routeControlRefusal,
      async () => {
        const controls = routeControlsOf(deps);
        const decision = decisionOfPass(context.personBar);
        if (!decision) throw refusal('PERSON_REQUIRED', 403);
        const { route, approvalId } = await controls.approve(
          id,
          routeId,
          grant,
          writerOf(context),
          decision
        );
        writeDepsOf(deps).recordRouteAllowed?.(decision, id, route, approvalId);
        return { route };
      },
      (words, error) => {
        if (words.status === 500) logger.error('[canvas-doc-route-controls] request failed', error);
      }
    ),
});

/** A canvas document's writes, served under `/api/canvas/docs/{id}` by the mount. */
export const canvasDocWriteDomain: CapabilityDomain = {
  name: 'canvas',
  assertDeps: writeDepsOf,
  capabilities: [sendDocEventCapability, recoverDocFileSaveCapability, allowDocRouteCapability],
};
