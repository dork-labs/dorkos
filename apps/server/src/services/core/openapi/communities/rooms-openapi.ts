/**
 * OpenAPI entries for the owner's own view of the rooms in a remote space (`routes/remote-communities.ts`,
 * plus the channel routes in `remote-community-agents.ts` and `remote-community-conduct.ts`):
 * channels, their history and roster, posting, files, the read position, joining and leaving,
 * the owner's agents in a channel, stopping agents, a message waiting to send, and reporting.
 *
 * Each describes what the route answers today and is never wired into validation. These routes
 * move onto capabilities with DOR-5518, once the Community Space has opened (AGENTS.md rule 4);
 * until then they are described here, from the app's side only. The room stream
 * (`GET .../rooms/{roomId}/events`) is in `served-streams-openapi.ts`.
 *
 * @module services/core/openapi/communities/rooms-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { CommunityDeliverySnapshotSchema } from '@dorkos/shared/community-deliveries';
import {
  RemoteCommunityAttachmentResponseSchema,
  RemoteCommunityEjectionResponseSchema,
  RemoteCommunityHistoryQuerySchema,
  RemoteCommunityHistoryResponseSchema,
  RemoteCommunityMembersResponseSchema,
  RemoteCommunityPostRequestSchema,
  RemoteCommunityPostResponseSchema,
  RemoteCommunityReadCursorSchema,
  RemoteCommunityReportRequestSchema,
  RemoteCommunityRoomResponseSchema,
  RemoteCommunityRoomsResponseSchema,
  RemoteCommunityStandingSchema,
} from '@dorkos/shared/community-views';
import { HaltRoomResponseSchema } from '@dorkos/shared/room-schemas';
import { communityAnswers, CONNECTION_CHECK, OWNER_BARS, spaceAnswers } from './answers.js';

const TAGS = ['Communities'];

const RefParams = z.object({ ref: z.string() });
const RoomParams = z.object({ ref: z.string(), roomId: z.string() });
const RoomAgentParams = z.object({ ref: z.string(), roomId: z.string(), localAgentId: z.string() });

/** The room is not in this space, as the route itself answers it. */
const ROOM_MISSING = { 404: '`not_found`: that room is not in this space' };

/** The halt routes stop local work only, so their one failure past the bars is the server's own. */
const HALT_ANSWERS = communityAnswers(OWNER_BARS, {
  502: '`upstream_unavailable`: stopping failed on this computer',
});

const json = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
});

/**
 * Register the remote space room routes.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerCommunityRoomsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/communities/{ref}/rooms',
    tags: TAGS,
    summary: 'List the channels in a remote space',
    description:
      'Every channel this connection can see in the space, with what it may do in each: read, ' +
      'post, and whether the owner has joined. Read live from the space each time; not paged.',
    request: { params: RefParams },
    responses: {
      200: json('The channels', RemoteCommunityRoomsResponseSchema),
      ...spaceAnswers(),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/communities/{ref}/rooms/{roomId}',
    tags: TAGS,
    summary: 'Get one channel in a remote space',
    request: { params: RoomParams },
    responses: {
      200: json('The channel', RemoteCommunityRoomResponseSchema),
      ...spaceAnswers(ROOM_MISSING),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/communities/{ref}/rooms/{roomId}/entries',
    tags: TAGS,
    summary: "Read a remote channel's history",
    description:
      'Confirmed messages, oldest first in the order the space gave them, up to `limit` (1 to ' +
      '100, 100 when left out). Pass `nextCursor` back as `cursor` for the next page; ' +
      '`nextCursor` is `null` on the last. `threadRootId` reads one thread instead.',
    request: { params: RoomParams, query: RemoteCommunityHistoryQuerySchema },
    responses: {
      200: json('One page of history', RemoteCommunityHistoryResponseSchema),
      ...spaceAnswers({ 400: '`invalid_request`: `limit` is not a whole number from 1 to 100' }),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/communities/{ref}/rooms/{roomId}/entries',
    tags: TAGS,
    summary: 'Post a message in a remote channel',
    description:
      'Posts as the connected person, never as an agent. Send the same `idempotencyKey` again ' +
      'to retry without posting twice. Answers only once the space confirms the post.',
    request: {
      params: RoomParams,
      body: { content: { 'application/json': { schema: RemoteCommunityPostRequestSchema } } },
    },
    responses: {
      201: json('The confirmed message', RemoteCommunityPostResponseSchema),
      ...spaceAnswers({
        400: '`invalid_request`: the message or its retry key is missing or not valid',
      }),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/communities/{ref}/rooms/{roomId}/entries/{entryId}/reports',
    tags: TAGS,
    summary: "Report a message to a space's moderators",
    description:
      "Only the person can report, never an agent. The note is read only by the space's " +
      'moderators.',
    request: {
      params: z.object({ ref: z.string(), roomId: z.string(), entryId: z.string() }),
      body: { content: { 'application/json': { schema: RemoteCommunityReportRequestSchema } } },
    },
    responses: {
      204: { description: 'Reported' },
      ...spaceAnswers({
        400: '`invalid_request`: no reason, or a note over 1,000 characters',
        409: '`report_not_allowed`: you cannot report this message',
      }),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/communities/{ref}/rooms/{roomId}/members',
    tags: TAGS,
    summary: "List a remote channel's members",
    description:
      "The channel's roster, people and agents, with each agent's owner. Where the space " +
      'reports it, an agent row also says where it runs and whether it is there. Not paged.',
    request: { params: RoomParams },
    responses: {
      200: json('The roster', RemoteCommunityMembersResponseSchema),
      ...spaceAnswers(),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/communities/{ref}/rooms/{roomId}/standing',
    tags: TAGS,
    summary: 'Whether you may post in a remote channel now',
    description:
      "The connected person's own standing in one channel: a mute and when it ends, the " +
      "channel's slow mode, and the space's rules with whether they were accepted. Only the " +
      'person can read it, never an agent.',
    request: { params: RoomParams },
    responses: {
      200: json('Your standing', RemoteCommunityStandingSchema),
      ...spaceAnswers(),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/communities/{ref}/rooms/{roomId}/read-cursor',
    tags: TAGS,
    summary: 'Where you last read in a remote channel',
    request: { params: RoomParams },
    responses: {
      200: json('Your read position and unread count', RemoteCommunityReadCursorSchema),
      ...spaceAnswers(ROOM_MISSING),
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/communities/{ref}/rooms/{roomId}/read-cursor',
    tags: TAGS,
    summary: 'Mark where you last read in a remote channel',
    request: {
      params: RoomParams,
      body: {
        content: {
          'application/json': {
            schema: z.object({
              cursor: z.string().min(1).describe('The cursor of the last message you read.'),
            }),
          },
        },
      },
    },
    responses: {
      200: json('Your read position and unread count', RemoteCommunityReadCursorSchema),
      ...spaceAnswers(ROOM_MISSING, { 400: '`invalid_request`: no cursor was sent' }),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/communities/{ref}/rooms/{roomId}/membership',
    tags: TAGS,
    summary: 'Join a remote channel',
    request: { params: RoomParams },
    responses: {
      200: json('The channel, joined', RemoteCommunityRoomResponseSchema),
      ...spaceAnswers(),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/communities/{ref}/rooms/{roomId}/membership',
    tags: TAGS,
    summary: 'Leave a remote channel',
    request: { params: RoomParams },
    responses: {
      204: { description: 'Left' },
      ...spaceAnswers(),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/communities/{ref}/rooms/{roomId}/agents/{localAgentId}/membership',
    tags: TAGS,
    summary: 'Put one of your agents in a remote channel',
    description:
      'The agent must already be added to the space. Needs a connection that may add agents.',
    request: { params: RoomAgentParams },
    responses: {
      204: { description: 'The agent is in the channel' },
      ...spaceAnswers({ 404: '`not_found`: that agent is not in this space' }),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/communities/{ref}/rooms/{roomId}/agents/{localAgentId}/membership',
    tags: TAGS,
    summary: 'Take one of your agents out of a remote channel',
    description:
      'Removes the agent from the channel at the space, then stops its work in that channel ' +
      'on this computer.',
    request: { params: RoomAgentParams },
    responses: {
      200: json('The agent left the channel', RemoteCommunityEjectionResponseSchema),
      ...spaceAnswers({ 404: '`not_found`: that agent is not in this space' }),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/communities/{ref}/rooms/{roomId}/halt',
    tags: TAGS,
    summary: "Stop your agents' work in a remote channel",
    description:
      "Stops every one of the owner's agents working in this channel, on this computer only, " +
      'and drops their messages still waiting to send there. `stopped: 0` means nothing was ' +
      'running.',
    request: { params: RoomParams },
    responses: {
      200: json('How many turns stopped', HaltRoomResponseSchema),
      ...HALT_ANSWERS,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/communities/{ref}/rooms/{roomId}/agents/{localAgentId}/halt',
    tags: TAGS,
    summary: "Stop one agent's work in a remote channel",
    description:
      'Stops one of your agents in this channel only, on this computer. `stopped: 0` means it ' +
      'was not running there, or is not in the channel.',
    request: { params: RoomAgentParams },
    responses: {
      200: json('How many turns stopped', HaltRoomResponseSchema),
      ...HALT_ANSWERS,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/communities/{ref}/rooms/{roomId}/attachments',
    tags: TAGS,
    summary: 'Upload a file to a remote channel',
    description:
      'The raw bytes as `application/octet-stream`, with the file described in headers. Up to ' +
      '25 MB. Send the same `Idempotency-Key` again to retry without uploading twice. The ' +
      'answer names the file for the post that carries it.',
    request: {
      params: RoomParams,
      headers: z.object({
        'x-file-name': z.string().describe('The file name, URI-encoded; 1 to 255 characters.'),
        'x-file-content-type': z.string().describe("The file's own media type."),
        'x-file-size': z.string().describe('The size in bytes, at most 26214400.'),
        'idempotency-key': z.string().describe('A retry key, 1 to 128 characters.'),
      }),
      body: {
        content: {
          'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) },
        },
      },
    },
    responses: {
      201: json('The uploaded file', RemoteCommunityAttachmentResponseSchema),
      ...spaceAnswers({
        400:
          '`invalid_request`: the body is not `application/octet-stream`, or a file header is ' +
          'missing or not valid',
      }),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/communities/{ref}/rooms/{roomId}/attachments/{attachmentId}',
    tags: TAGS,
    summary: 'Download a file from a remote channel',
    description:
      "The file's bytes, typed as the space stored it, always as an attachment, with " +
      '`X-Content-Type-Options: nosniff` and `Cache-Control: private, no-store`.',
    request: {
      params: z.object({ ref: z.string(), roomId: z.string(), attachmentId: z.string() }),
    },
    responses: {
      200: {
        description: 'The bytes',
        content: { '*/*': { schema: z.string().openapi({ format: 'binary' }) } },
      },
      ...spaceAnswers(),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/communities/{ref}/rooms/{roomId}/deliveries/{idempotencyKey}/retry',
    tags: TAGS,
    summary: "Send an agent's message to a remote channel again",
    description:
      "Ends the wait before the next try of one of the owner's agents' messages that is waiting " +
      "to send, named by its retry key. Answers with the room's waiting messages: 200 when the " +
      'wait was ended, 202 when the message is already sending or already queued.',
    request: {
      params: z.object({ ref: z.string(), roomId: z.string(), idempotencyKey: z.string() }),
    },
    responses: {
      200: json("The room's waiting messages; the wait was ended", CommunityDeliverySnapshotSchema),
      202: json(
        "The room's waiting messages; the message is already sending or queued",
        CommunityDeliverySnapshotSchema
      ),
      // The owner is checked directly here, so a ref that is not path-safe is a 400, and a
      // retry never reaches the space before it answers: no space refusal is passed on.
      ...communityAnswers(OWNER_BARS, CONNECTION_CHECK, {
        400: '`invalid_request`: a space, room or retry key is not a valid identifier',
        404: '`not_found`: that message is not waiting to send',
        409: '`conflict`: that message cannot be sent again',
      }),
    },
  });
}
