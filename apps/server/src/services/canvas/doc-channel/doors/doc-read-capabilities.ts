/**
 * A canvas document's reads, as capabilities the mount serves under
 * `/api/canvas/docs/{id}` (DOR-5595, PR 2 of 2): its channel, one event's
 * receipt, its routes, its waiting work and its file-save evidence.
 *
 * ## Who the caller is: `context.caller`, nothing else
 *
 * Each read hands the document channel the caller `context.caller` names,
 * through the channel's one mapping (`DocChannelHttp.actorOf`), the same one the
 * hand routes still served by hand use after their own caller order: the
 * person, or a program key of the owner's account, is the owner; an agent is
 * its own agent; a peer key, an approval token and nobody are never the owner.
 *
 * An agent's document token stays bound to the same agent through
 * `context.callerBinding` (ADR 261125-114705, amendment 16): the value the
 * mount makes from the token the gate verified, only on this REST path. The
 * channel stores it and compares it, and decides nothing else from it. Where
 * there is none (`/invoke`, or a caller that is not a verified agent), an agent
 * is refused. An agent token that does not verify is refused `401`, as the
 * room routes' ladder refused it on the hand routes.
 *
 * ## Same answers as the hand routes
 *
 * Every refusal is the hand route's own status, code and sentence
 * (`doc-refusals.ts`), checked in the hand route's order, and the channel and
 * receipt reads count their outcomes in the document metrics as before. The
 * routes, work and file-save reads answer `Cache-Control: no-store`. A network
 * device reads as it did; the file-save evidence stays refused from the
 * network by the central list (`network-level.ts`), before routing.
 *
 * No MCP surface: an agent reaches its documents through its own in-session
 * tools; these are the app's doors.
 *
 * @module services/canvas/doc-channel/doors/doc-read-capabilities
 */
import { z } from 'zod';
import {
  CanvasChannelEventIdSchema,
  CanvasChannelEventReceiptSchema,
  CanvasChannelEventSchema,
  CanvasChannelFrameSchema,
  CanvasChannelReplayQuerySchema,
  CanvasChannelReplayResponseSchema,
} from '@dorkos/shared/canvas-channel-schemas';
import {
  CANVAS_DOC_WORK_PAGE_MAX,
  CanvasDocRoutesSchema,
  CanvasDocWorkPageSchema,
} from '@dorkos/shared/canvas-doc-routes';
import { FileSaveDiscoverySchema } from '@dorkos/shared/file-save/recovery';
import { INVALID_CURSOR_DETAIL, pageCursorInput, pageLimitInput } from '@dorkos/shared/paging';
import {
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../../core/capabilities/registry.js';
import type { CallerIdentity } from '../../../core/capabilities/context/caller.js';
import { logger } from '../../../../lib/logger.js';
import { encodePageCursor, openPageCursor } from '../../../../lib/paging/keyset-page.js';
import type { DocChannelService } from '../service.js';
import type { DocChannelActor } from '../authorization.js';
import { DocChannelNotFoundError } from '../authorization.js';
import type { DocRouteControls } from '../route-controls/controls.js';
import type { DocWorkReview } from '../route-controls/work-review.js';
import {
  discoverOriginalDocumentFileSaves,
  type InstallationFileWrites,
} from '../writes/installation-file-writes.js';
import type { DocChannelMetrics } from '../../../observability/doc-channel-metrics.js';
import {
  eventRefusal,
  fileSaveRefusal,
  refusalClass,
  routeControlRefusal,
  workRefusal,
  type DocRefusal,
} from './doc-refusals.js';
import { docToolError } from './doc-read-refusals.js';

/** The document channel as the reads use it, read per call. */
export interface DocReadChannel {
  readonly service: Pick<DocChannelService, 'replay' | 'receipt'>;
  readonly metrics?: Pick<DocChannelMetrics, 'recordHttpResult'>;
  readonly routeControls?: Pick<DocRouteControls, 'list'>;
  readonly workReview?: Pick<DocWorkReview, 'list'>;
  readonly fileWrites?: InstallationFileWrites;
  /**
   * Who a caller is to the document channel, from the server's one caller and,
   * for an agent, its binding (`http-composition.ts`). It refuses a caller that
   * is not the owner and an agent with no binding.
   */
  actorOf(caller: CallerIdentity | undefined, binding: string | undefined): DocChannelActor;
}

/** What the document reads need: the channel, which boot hands over once it is composed. */
export interface CanvasDocReadDeps {
  /** The document channel, or `undefined` until it is up (the reads answer `503`). */
  readonly channel: () => DocReadChannel | undefined;
}

declare module '../../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** A canvas document's reads, on `/api/canvas/docs/{id}` (DOR-5595). */
    canvasDocReadDeps?: CanvasDocReadDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function readDepsOf(deps: CapabilityDeps): CanvasDocReadDeps {
  if (!deps.canvasDocReadDeps) throw new Error('Canvas document reads are unavailable.');
  return deps.canvasDocReadDeps;
}

/** A refusal with the status and code the channel's own errors carry. */
function refusal(code: string, status: number): Error {
  return Object.assign(new Error(), { code, status });
}

/**
 * Who the caller is to the document channel: `context.caller`, and for an
 * agent its binding. An agent token that does not verify is refused first,
 * as the room routes' ladder refused it on the hand routes.
 *
 * @param channel - The document channel.
 * @param context - Who calls, as the mount worked it out.
 */
function actorFor(channel: DocReadChannel, context: CapabilityHandlerContext): DocChannelActor {
  if (context.agentIdentityPresented && (!context.identity || context.identity.inactive))
    throw refusal('AGENT_IDENTITY_UNVERIFIED', 401);
  return channel.actorOf(context.caller, context.callerBinding?.());
}

/**
 * Run one read, answering its refusal as its hand route did.
 *
 * @param translate - The hand route's refusal words.
 * @param read - The read.
 * @param refused - What else a refusal does before it is answered (a metric, a log line).
 */
async function answer<T>(
  translate: (error: unknown) => DocRefusal,
  read: () => Promise<T>,
  refused?: (refusal: DocRefusal, error: unknown) => void
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    const words = translate(error);
    refused?.(words, error);
    throw docToolError(words);
  }
}

/** The input every read takes: the document's id from the path, and any query field. */
const documentInput = { id: z.string().describe('The document’s id.') };

/** The id a document event route accepts, as `routes/canvas-doc-events.ts` checked it. */
function documentIdOf(id: unknown): string {
  if (typeof id !== 'string' || id.length === 0 || id.length > 200)
    throw refusal('INVALID_DOC_QUERY', 400);
  return id;
}

/** The query fields a read was sent, without the path's. */
function queryOf(input: Record<string, unknown>, path: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([key]) => !path.includes(key)));
}

/** The channel, or the `503` a read answers while it is not up. */
function channelOf(deps: CapabilityDeps): DocReadChannel {
  const channel = readDepsOf(deps).channel();
  if (!channel) throw refusal('DOC_CHANNEL_UNAVAILABLE', 503);
  return channel;
}

/** Count one channel or receipt answer, as the hand route counted it once sent. */
function count(
  channel: DocReadChannel | undefined,
  operation: 'replay' | 'receipt',
  outcome: Parameters<DocChannelMetrics['recordHttpResult']>[1]
): void {
  try {
    channel?.metrics?.recordHttpResult(operation, outcome);
  } catch {
    /* A completed answer cannot be changed or retried by observability. */
  }
}

/** The metric and log line a channel or receipt refusal leaves, as the hand route left them. */
function countRefusal(
  deps: CapabilityDeps,
  operation: 'replay' | 'receipt'
): (words: DocRefusal, error: unknown) => void {
  return (words, error) => {
    count(readDepsOf(deps).channel(), operation, {
      kind: 'refused',
      reason: refusalClass(words.status),
    });
    if (words.status === 500) logger.error('[canvas-doc-events] request failed', error);
  };
}

/** Any JSON value a page sent, as the API document shows it. */
const AnyJson = z.unknown().describe('Any JSON value the page sent.');

/**
 * The channel's answer as the API document shows it: the channel's own shape
 * (`CanvasChannelReplayResponseSchema`), with a page's event payloads and its
 * live state shown as any JSON. Their recursive JSON type is not one the
 * generated client can spell; the answer itself is unchanged.
 */
const ChannelAnswerDoc = z
  .object({
    ...CanvasChannelReplayResponseSchema.shape,
    events: z
      .array(
        z
          .object({
            ...CanvasChannelFrameSchema.shape,
            event: z.object({ ...CanvasChannelEventSchema.shape, payload: AnyJson }).strict(),
          })
          .strict()
      )
      .max(200),
    state: z.record(z.string(), AnyJson),
  })
  .strict();

/** `canvas.read_doc_channel`: a document's channel since a sequence. */
export const readDocChannelCapability = defineCapability({
  id: 'canvas.read_doc_channel',
  title: 'Read a document’s channel',
  description:
    'A canvas document’s channel: its events since `since` (at most `limit`, 200 by default), ' +
    'its state, its receipts and whether its routes are on. The person and the install owner’s ' +
    'own key read every document; an agent reads only its own, through a room it is in.',
  tier: 'observe',
  area: null,
  areaNote: 'a document the caller already reaches, read as the document channel decides',
  input: z
    .object({
      ...documentInput,
      since: z.unknown().optional().describe('Return events after this sequence (a whole number).'),
      limit: z.unknown().optional().describe('The most events to return, 1 to 200.'),
    })
    .catchall(z.unknown()),
  output: ChannelAnswerDoc,
  surfaces: { http: { method: 'get', path: '/api/canvas/docs/{id}/channel' } },
  httpErrors: {
    400: { description: '`invalid_request`: the query is not valid.' },
    404: { description: '`not_found`: the document is not available to this caller.' },
    503: { description: '`temporarily_unavailable`: document events are not up yet.' },
  },
  invoke: (deps, input, context) =>
    answer(
      eventRefusal,
      async () => {
        const channel = channelOf(deps);
        const raw = queryOf(input, ['id']);
        const numeric: Record<string, unknown> = { ...raw };
        for (const key of ['since', 'limit'])
          if (key in raw) {
            const value = raw[key];
            numeric[key] = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
          }
        const query = CanvasChannelReplayQuerySchema.safeParse(numeric);
        if (!query.success) throw refusal('INVALID_DOC_QUERY', 400);
        const snapshot = await channel.service.replay(
          documentIdOf(input.id),
          actorFor(channel, context),
          query.data.since,
          query.data.limit
        );
        count(channel, 'replay', { kind: snapshot.resetRequired ? 'retention_reset' : 'success' });
        return snapshot;
      },
      countRefusal(deps, 'replay')
    ),
});

/** `canvas.get_doc_event`: one event's receipt. */
export const getDocEventCapability = defineCapability({
  id: 'canvas.get_doc_event',
  title: 'Read a document event’s receipt',
  description:
    'Whether one event sent to a canvas document was taken, and where it went. The same ' +
    'callers as the document’s channel.',
  tier: 'observe',
  area: null,
  areaNote: 'a document the caller already reaches, read as the document channel decides',
  input: z
    .object({ ...documentInput, eventId: z.string().describe('The event’s id.') })
    .catchall(z.unknown()),
  output: CanvasChannelEventReceiptSchema,
  surfaces: { http: { method: 'get', path: '/api/canvas/docs/{id}/events/{eventId}' } },
  httpErrors: {
    400: { description: '`invalid_request`: the event id is not valid.' },
    404: { description: '`not_found`: no such event, or the document is not available.' },
    503: { description: '`temporarily_unavailable`: document events are not up yet.' },
  },
  invoke: (deps, input, context) =>
    answer(
      eventRefusal,
      async () => {
        const channel = channelOf(deps);
        const id = CanvasChannelEventIdSchema.safeParse(input.eventId);
        if (!id.success) throw refusal('INVALID_DOC_EVENT_ID', 400);
        const receipt = await channel.service.receipt(
          documentIdOf(input.id),
          id.data,
          actorFor(channel, context)
        );
        count(channel, 'receipt', { kind: 'success' });
        return receipt;
      },
      countRefusal(deps, 'receipt')
    ),
});

/** The id a route-control or work route accepts. */
const IdSchema = z.string().min(1).max(200);

/** `canvas.list_doc_routes`: every route a document declares, with its state. */
export const listDocRoutesCapability = defineCapability({
  id: 'canvas.list_doc_routes',
  title: 'List a document’s routes',
  description:
    'Every route a canvas document declares, where its events go and whether it is on. Takes ' +
    'no query.',
  tier: 'observe',
  area: null,
  areaNote: 'a document the caller already reaches, read as the document channel decides',
  input: z.object(documentInput).catchall(z.unknown()),
  output: CanvasDocRoutesSchema,
  surfaces: { http: { method: 'get', path: '/api/canvas/docs/{id}/routes', noStore: true } },
  httpErrors: {
    400: { description: '`invalid_request`: a query was sent, or the id is not valid.' },
    404: { description: '`not_found`: the document is not available to this caller.' },
    503: { description: '`temporarily_unavailable`: document routes are not up yet.' },
  },
  invoke: (deps, input, context) =>
    answer(
      routeControlRefusal,
      async () => {
        if (Object.keys(queryOf(input, ['id'])).length) throw new z.ZodError([]);
        const id = IdSchema.parse(input.id);
        const channel = readDepsOf(deps).channel();
        if (!channel?.routeControls) throw refusal('DOC_CHANNEL_UNAVAILABLE', 503);
        return channel.routeControls.list(id, actorFor(channel, context));
      },
      (words, error) => {
        if (words.status === 500) logger.error('[canvas-doc-route-controls] request failed', error);
      }
    ),
});

/** The work list's query: a page of at most {@link CANVAS_DOC_WORK_PAGE_MAX}, nothing else. */
const WorkPageQuerySchema = z
  .object({ cursor: pageCursorInput, limit: pageLimitInput(CANVAS_DOC_WORK_PAGE_MAX) })
  .strict();

/** A cursor the work list did not give. */
class BadCursorError extends Error {}

/** `canvas.list_doc_work`: a page of a document's work waiting on a person. */
export const listDocWorkCapability = defineCapability({
  id: 'canvas.list_doc_work',
  title: 'List a document’s waiting work',
  description:
    'A page of a canvas document’s work that expired or ended in doubt and waits on a person, ' +
    'oldest change first. Pass `nextCursor` back as `cursor` for the next page.',
  tier: 'observe',
  area: null,
  areaNote: 'a document the caller already reaches, read as the document channel decides',
  input: z
    .object({
      ...documentInput,
      cursor: z.unknown().optional().describe('The `nextCursor` of the page before.'),
      limit: z
        .unknown()
        .optional()
        .describe(`The most items on a page, 1 to ${CANVAS_DOC_WORK_PAGE_MAX}.`),
    })
    .catchall(z.unknown()),
  output: CanvasDocWorkPageSchema,
  surfaces: { http: { method: 'get', path: '/api/canvas/docs/{id}/work', noStore: true } },
  httpErrors: {
    400: { description: '`invalid_request`: the query or cursor is not valid.' },
    404: { description: '`not_found`: the document is not available to this caller.' },
    503: { description: '`temporarily_unavailable`: document work is not up yet.' },
  },
  invoke: (deps, input, context) =>
    answer(
      (error) =>
        error instanceof BadCursorError
          ? { status: 400, refusal: 'INVALID_CURSOR', detail: INVALID_CURSOR_DETAIL }
          : workRefusal(error),
      async () => {
        const { cursor, limit } = WorkPageQuerySchema.parse(queryOf(input, ['id']));
        const id = IdSchema.parse(input.id);
        // Only the operator reads it, so the cursor is plain, bound to its document.
        const list = `canvas-doc-work:${id}`;
        const after =
          cursor === undefined
            ? undefined
            : openPageCursor(list, cursor, () => new BadCursorError());
        const channel = readDepsOf(deps).channel();
        if (!channel?.workReview) throw refusal('DOC_CHANNEL_UNAVAILABLE', 503);
        const { next, ...work } = await channel.workReview.list(id, actorFor(channel, context), {
          ...(after && { after }),
          limit,
        });
        return { ...work, nextCursor: next ? encodePageCursor(list, next) : null };
      },
      (words, error) => {
        if (words.status === 500) logger.error('[canvas-doc-work-review] request failed', error);
      }
    ),
});

/**
 * Whether the channel answers the operator for this caller. An agent token
 * that does not verify is refused as any other caller that is not the
 * operator, as the file-save routes always answered it.
 */
function isOperator(channel: DocReadChannel, context: CapabilityHandlerContext): boolean {
  try {
    return actorFor(channel, context).principal.claims.kind === 'operator';
  } catch (error) {
    if (
      error instanceof DocChannelNotFoundError ||
      (error as { code?: unknown } | null)?.code === 'AGENT_IDENTITY_UNVERIFIED'
    )
      return false;
    throw error;
  }
}

/** `canvas.list_doc_file_saves`: the original-file save evidence of a chat's local document. */
export const listDocFileSavesCapability = defineCapability({
  id: 'canvas.list_doc_file_saves',
  title: 'List a document’s file saves',
  description:
    'The saves a chat’s local document made to its original file, each with whether it ' +
    'finished, and the document’s incarnation for a recovery. Only the install owner reads it. ' +
    'Takes no query.',
  tier: 'observe',
  area: null,
  areaNote: 'the install owner’s own save evidence; every other caller is refused',
  input: z.object(documentInput).catchall(z.unknown()),
  output: FileSaveDiscoverySchema,
  surfaces: { http: { method: 'get', path: '/api/canvas/docs/{id}/file-saves', noStore: true } },
  httpErrors: {
    400: { description: '`invalid_request`: a query was sent, or the id is not valid.' },
    404: { description: '`not_found`: no such document, or not the owner.' },
    503: { description: '`temporarily_unavailable`: save evidence is not up right now.' },
  },
  invoke: (deps, input, context) =>
    answer(
      fileSaveRefusal,
      async () => {
        if (Object.keys(queryOf(input, ['id'])).length) throw new z.ZodError([]);
        const channel = readDepsOf(deps).channel();
        const writes = channel?.fileWrites;
        if (!channel || !writes) throw undefined;
        if (!isOperator(channel, context))
          throw new DocChannelNotFoundError({ reason: 'not_operator' });
        const id = z.string().min(1).max(200).parse(input.id);
        // The writer is handed no credential: the door decided who is asking.
        return discoverOriginalDocumentFileSaves(writes, id, { headers: {} });
      },
      (words, error) => {
        if (words.refusal === 'PERSON_SESSION_REQUIRED') return;
        if (error instanceof DocChannelNotFoundError)
          logger.info('[file-saves] a document save check refused', {
            reason: error.reason ?? null,
          });
        else if (error !== undefined && !(error instanceof z.ZodError))
          logger.warn('[file-saves] save evidence failed', { error });
      }
    ),
});

/** A canvas document's reads, served under `/api/canvas/docs/{id}` by the mount. */
export const canvasDocReadDomain: CapabilityDomain = {
  name: 'canvas',
  assertDeps: readDepsOf,
  capabilities: [
    readDocChannelCapability,
    getDocEventCapability,
    listDocRoutesCapability,
    listDocWorkCapability,
    listDocFileSavesCapability,
  ],
};
