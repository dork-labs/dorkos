/**
 * The global event stream, `GET /api/events` (`routes/events.ts`), in the API
 * document: every frame's `data:` is one `DorkOsEvent` envelope, with the
 * per-type payload union inside it; `event:` repeats the type and `id:` is an
 * opaque cursor (DOR-5474). Beside it, one run's stream,
 * `GET /api/runs/{runId}/events` (`routes/run-events.ts`, spec
 * `send-to-an-agent` §9.2).
 *
 * @module services/core/openapi/events-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { DorkOsEventSchema } from '@dorkos/shared/dorkos-events';
import { RunStreamEventSchema } from '@dorkos/shared/agent-send-schemas';
import { EVENT_REPLAY_LIMITS } from '../../../lib/event-stream/event-replay-buffer.js';
import { problemResponse } from './problem-openapi.js';

const CURSOR =
  'The `id:` of the last frame you received, whole and unchanged (it is opaque). ' +
  'Sends the events after it that you may read, then live ones. A cursor older than the ' +
  'window the server keeps, from before a restart, or for another stream starts a fresh ' +
  'connect instead, which is the snapshot to rebuild from.';

/**
 * Register `GET /api/events`.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerEventsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/events',
    tags: ['Events'],
    summary: 'The global event stream (SSE, or WebSocket at the same path)',
    description: [
      'One stream for the chat list and everything else that changes: rooms, tasks, agents,',
      "settings, approvals, Relay, extensions. Each SSE frame's `data:` is one event,",
      '`{ seq, at, type, payload }` (described below): `seq` is its place in this stream (it',
      'only grows and may skip). `seq` is `null` on a frame outside the numbering (the opening',
      'frames, the cold-connect snapshot, the heartbeat): never store it as a position, and never',
      'use it to order or drop a frame. `at` is when the server',
      'emitted it, `type` the event type and `payload` its data. `event:` repeats the type and,',
      'on every event after the opening frames, `id:` is an opaque resume cursor (send it back',
      'whole; read `seq` from `data:`, never from the id). Every connect opens with',
      '`connected` (with `resumed: true` when it picked up from your cursor), then any missed',
      'events, then `tunnel_status` with remote access as it is now, then one',
      '`session_status` for each chat that is working, waiting on a person or stopped with an',
      'error; those opening frames have no `id:`. The server keeps the last',
      `${EVENT_REPLAY_LIMITS.maxEvents} events (at most ${EVENT_REPLAY_LIMITS.maxBytes / 1024} KiB,`,
      'so fewer when events are large) for replay, filtered with the rights you have when you reconnect; a replayed event keeps',
      'its first `at`. A `heartbeat` event arrives every 15 seconds. The same path answers a',
      'WebSocket upgrade, which is what the DorkOS app uses: each message is the same event,',
      '`{ seq, at, type, payload }`, with the cursor beside it as `id`, resuming from `?resume=`.',
      'Only a person reads it: an agent identity or an approval token, a page on another site and,',
      'with login on, an API key without a browser session are refused with `person_only` (a',
      '`4403` close frame on the socket). Who may read each event (a room, a read cursor) is',
      'checked as each frame is written, live or replayed; a cursor gives no rights of its own.',
    ].join(' '),
    request: {
      query: z.object({
        resume: z
          .string()
          .optional()
          .openapi({
            description: `${CURSOR} For WebSocket clients, which cannot set headers; \`Last-Event-ID\` wins when both are sent.`,
          }),
      }),
      headers: z.object({
        'Last-Event-ID': z.string().optional().openapi({ description: CURSOR }),
      }),
    },
    responses: {
      200: {
        description: "An SSE stream; each frame's `data:` is one `DorkOsEvent`.",
        content: { 'text/event-stream': { schema: DorkOsEventSchema } },
      },
      403: problemResponse(
        '`person_only`: an agent, a page on another site, or (with login on) a key without a browser session.'
      ),
      503: problemResponse(
        '`temporarily_unavailable`: too many live connections are open. Try again soon.'
      ),
    },
  });
}

/**
 * Register `GET /api/runs/{runId}/events`, one run's stream.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerRunStreamOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/runs/{runId}/events',
    tags: ['Runs'],
    'x-stability': 'preview',
    summary: 'One run’s status and reply, as it happens (SSE)',
    description: [
      'A narrow view of one run, for a caller that may read it: the caller that started it,',
      'the person, or a key with all-chats reach. Anyone else, and a run that does not exist,',
      'get the same `404 not_found`. Each frame’s `data:` is one event, `{ seq, at, type,',
      'payload }`, of four types: `run.status` (first, and on every change), `run.text` (words',
      'of the reply as they are written), `run.held` (an action waits for a person; nothing of',
      'it is sent) and `run.ended` (last, with how it ended and its reply; the stream then',
      'closes). No tool call, tool result or thinking is ever sent. `id:` is an opaque cursor:',
      'reconnect with it as `Last-Event-ID` to get what you missed. A cursor the server no',
      'longer holds gets a snapshot instead: one `run.status`, then, once the reply has begun,',
      'one `run.text` with `snapshot: true` holding it so far (replace what you have).',
      'An agent gets no `run.text`: it reads the reply once, in `run.ended`.',
      'Snapshot frames have `seq: null` and no `id:`. Comment lines keep an idle stream open;',
      'the server never ends one for time.',
    ].join(' '),
    request: {
      params: z.object({ runId: z.string().openapi({ description: 'The run id.' }) }),
      headers: z.object({
        'Last-Event-ID': z.string().optional().openapi({ description: CURSOR }),
      }),
    },
    responses: {
      200: {
        description: "An SSE stream; each frame's `data:` is one run event.",
        content: { 'text/event-stream': { schema: RunStreamEventSchema } },
      },
      403: problemResponse('`forbidden`: the owner blocked this for you.'),
      404: problemResponse('`not_found`: no run you can read has that id.'),
      503: problemResponse(
        '`temporarily_unavailable`: too many live connections are open. Try again soon.'
      ),
      429: problemResponse('`rate_limited`: too many reads; wait and try again.'),
    },
  });
}
