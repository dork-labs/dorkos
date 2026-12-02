/**
 * OpenAPI entries for `api.rooms` on the server (DOR-3017): the routes a mini
 * app's page uses to read and reply in room threads as the signed-in person,
 * and the setting that picks which rooms it may use
 * (`routes/extensions-rooms.ts`). The live thread stream is documented with
 * the other streams (`services/core/openapi/served-streams-openapi.ts`).
 *
 * These entries describe what the routes answer today; they validate nothing.
 * DOR-5519 (MS13) moves these routes later.
 *
 * @module services/core/openapi/extensions/extension-rooms-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import type { RoomRef, RoomThread } from '@dorkos/extension-api';
import { StepUpRequiredBodySchema } from '@dorkos/shared/step-up';
import { problemResponse as error } from '../problem-openapi.js';
import { RoomThreadEntrySchema } from '../served-streams-openapi.js';

const TAGS = ['Extensions'];

// Written out, not imported: the services behind them load the room store and the
// config store, and this file only describes. Each mirrors its constant.
/** Mirrors `ROOM_ACCESS_MAX` (`extension-room-access.ts`). */
const ROOM_ACCESS_MAX = 50;
/** Mirrors `THREAD_REPLIES_MAX` (`extension-room-threads.ts`). */
const THREAD_REPLIES_MAX = 200;
/** Mirrors `UNREAD_THREADS_MAX` (`extension-room-threads.ts`). */
const UNREAD_THREADS_MAX = 100;

const RoomRefSchema = z
  .object({
    id: z.string().describe('The room’s id.'),
    title: z.string().describe('Its name, such as `#marketing`.'),
  })
  .openapi('ExtensionRoomRef');

const RoomThreadSchema = z
  .object({
    roomId: z.string(),
    roomTitle: z.string().describe('The room’s name, such as `#marketing`.'),
    root: RoomThreadEntrySchema.describe('The message the thread hangs off.'),
    replies: z
      .array(RoomThreadEntrySchema)
      .describe(`The newest replies, oldest first (at most ${THREAD_REPLIES_MAX}).`),
    unreadCount: z
      .number()
      .int()
      .describe('Replies from anyone but the person that they have not read.'),
  })
  .openapi('ExtensionRoomThread');

const RoomIdsSchema = z
  .object({
    roomIds: z
      .array(z.string())
      .max(ROOM_ACCESS_MAX)
      .describe(`The rooms the person picked for this mini app (at most ${ROOM_ACCESS_MAX}).`),
  })
  .openapi('ExtensionRoomAccess');

const appParams = z.object({
  id: z.string().describe('The calling mini app’s id, filled in by the app’s host code.'),
});
const roomParams = appParams.extend({ roomId: z.string() });
const threadParams = roomParams.extend({
  entryId: z.string().describe('The thread’s root entry.'),
});

/** What every `rooms` route needs, said once. */
const ROOM_RULES =
  'The mini app must be turned on, ask for rooms in its manifest (`capabilities.rooms`) and ' +
  'have the room picked for it. Only the person may call it: a caller that presents an agent ' +
  'identity is refused. The `id` is the one the request carries, so the room choice bounds a ' +
  'well-behaved mini app; it is not a sandbox.';

/** What the two writes add on top of {@link ROOM_RULES}. */
const WRITE_RULES =
  'A write must come from the person’s own window of DorkOS: an `Origin` DorkOS serves and the ' +
  'window’s `X-Client-Id`, with the person’s browser session once an owner exists. Nothing ' +
  'relayed, and no agent or approval token.';

/** The refusals every `rooms` route can answer. */
const roomRefusals = {
  400: error('`invalid_request`: not a valid mini app id, or the input broke a rule'),
  403: error(
    '`person_only` (an agent, or not the person) or `room_not_allowed` (the mini app does not ' +
      'ask for rooms, or the person has not picked this room for it)'
  ),
  404: error('`not_found`: no such mini app, room or thread, or the person cannot read it'),
  409: error('`not_running`: the mini app is turned off'),
  503: error('`temporarily_unavailable`: DorkOS could not answer; try again'),
};

/**
 * Register the `api.rooms` routes and the room-access setting.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerExtensionRoomsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/extensions/{id}/rooms',
    tags: TAGS,
    summary: 'List the rooms a mini app may use',
    description:
      'What `api.rooms.listRooms()` calls: the rooms the person picked for this mini app that ' +
      `they can still read. ${ROOM_RULES}`,
    request: { params: appParams },
    responses: {
      200: {
        description: 'The rooms',
        content: { 'application/json': { schema: z.object({ rooms: z.array(RoomRefSchema) }) } },
      },
      ...roomRefusals,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/extensions/{id}/rooms/{roomId}/threads/{entryId}',
    tags: TAGS,
    summary: 'Read one room thread, for a mini app’s page',
    description:
      'What `api.rooms.readThread()` calls: the root message, its newest replies oldest first, ' +
      `and how many the person has not read. ${ROOM_RULES}`,
    request: { params: threadParams },
    responses: {
      200: {
        description: 'The thread',
        content: { 'application/json': { schema: RoomThreadSchema } },
      },
      ...roomRefusals,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/extensions/{id}/rooms/{roomId}/unread',
    tags: TAGS,
    summary: 'Count unread replies per thread, for a mini app’s page',
    description:
      'What `api.rooms.unreadCounts()` calls. A thread the person cannot read, or that does not ' +
      `exist, is left out of \`counts\`. ${ROOM_RULES}`,
    request: {
      params: roomParams,
      query: z.object({
        threads: z
          .string()
          .optional()
          .describe(
            `The threads' root entry ids, comma-separated (at most ${UNREAD_THREADS_MAX}).`
          ),
      }),
    },
    responses: {
      200: {
        description: 'The unread count of each thread asked about',
        content: {
          'application/json': {
            schema: z.object({ counts: z.record(z.string(), z.number().int()) }),
          },
        },
      },
      ...roomRefusals,
      400: error(
        `\`invalid_request\`: not a valid mini app id, or more than ${UNREAD_THREADS_MAX} threads`
      ),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/extensions/{id}/rooms/{roomId}/threads/{entryId}/replies',
    tags: TAGS,
    summary: 'Reply in a room thread as the person, from a mini app’s page',
    description:
      'What `api.rooms.reply()` calls. The reply is the person’s, in their own name, and only in ' +
      'a room on this computer: never a bridged room or one mirrored to a Community server. ' +
      'Every reply, and every refused one, is in the audit trail with the mini app named. ' +
      `${ROOM_RULES} ${WRITE_RULES}`,
    request: {
      params: threadParams,
      body: {
        content: {
          'application/json': {
            schema: z.object({ text: z.string().min(1).max(20_000) }).strict(),
          },
        },
      },
    },
    responses: {
      201: {
        description: 'The reply as posted',
        content: { 'application/json': { schema: RoomThreadEntrySchema } },
      },
      ...roomRefusals,
      400: error(
        '`invalid_request`: not a valid mini app id, or the reply is empty or over 20,000 characters'
      ),
      403: error(
        '`person_only` (not from the person’s own window, or an agent) or `room_not_allowed` ' +
          '(the room is not picked for the mini app, or is bridged or mirrored)'
      ),
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/extensions/{id}/rooms/{roomId}/threads/{entryId}/read-cursor',
    // Pinned: the derived id would read `read-cursor` as a verb without its NAMED_SEGMENTS entry.
    operationId: 'extensions.updateRoomsThreadsReadCursor',
    tags: TAGS,
    summary: 'Mark a room thread read, from a mini app’s page',
    description:
      'What `api.rooms.markRead()` calls: moves the person’s read position in the thread to its ' +
      `newest reply. Sends no body. ${ROOM_RULES} ${WRITE_RULES}`,
    request: { params: threadParams },
    responses: {
      204: { description: 'Marked read' },
      ...roomRefusals,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/extensions/{id}/room-access',
    tags: TAGS,
    summary: 'Read which rooms a mini app may use',
    description:
      'The rooms the person picked for this mini app in Settings. Withheld from agents: the ids ' +
      'can name private rooms an agent is not in.',
    request: { params: appParams },
    responses: {
      200: {
        description: 'The rooms picked',
        content: { 'application/json': { schema: RoomIdsSchema } },
      },
      400: error('`invalid_request`: not a valid mini app id'),
      403: error('`person_only`: an agent asked'),
      404: error('`not_found`: no such mini app'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/extensions/{id}/room-access',
    tags: TAGS,
    summary: 'Pick the rooms a mini app may use',
    description:
      'Replaces the list. Only rooms the person is in, and only for a mini app that asks for rooms. ' +
      'Behind the person bar, and refused from another device on your network. Giving the mini ' +
      'app a room it did not have waits for "Confirm it’s you" once an owner account exists; ' +
      'taking rooms away answers at once. Recorded in the audit trail as a settings change.',
    request: {
      params: appParams,
      body: {
        content: {
          'application/json': {
            schema: z.object({ roomIds: z.array(z.string().min(1)).max(ROOM_ACCESS_MAX) }).strict(),
          },
        },
      },
    },
    responses: {
      200: {
        description: 'The rooms now picked',
        content: { 'application/json': { schema: RoomIdsSchema } },
      },
      400: error(
        '`invalid_request`: not a valid mini app id, the mini app does not ask for rooms, more ' +
          `than ${ROOM_ACCESS_MAX} rooms, or a room the person is not in`
      ),
      403: error(
        '`person_only` (an agent, a page from another site, or not signed in while login is on) ' +
          'or `not_from_wifi` (sent from another device on your network)'
      ),
      404: error('`not_found`: no such mini app'),
      428: {
        description:
          'Confirm it’s you first. Nothing has changed yet. This answer is the step-up body as ' +
          '`application/json`; read `heldActionId` and `requestCode` from it.',
        content: { 'application/json': { schema: StepUpRequiredBodySchema } },
      },
    },
  });
}

/** True when `A` and `B` have exactly the same keys. */
type SameKeys<A, B> = [keyof A] extends [keyof B]
  ? [keyof B] extends [keyof A]
    ? true
    : false
  : false;

/** Each schema has its type's keys: a failing line means a type changed, so change its schema. */
const mirrors = {
  room: true satisfies SameKeys<z.infer<typeof RoomRefSchema>, RoomRef>,
  thread: true satisfies SameKeys<z.infer<typeof RoomThreadSchema>, RoomThread>,
};
void mirrors;
