/**
 * OpenAPI entries for the files in a remote space's rooms (`routes/remote-communities.ts`):
 * uploading one and downloading one. Each describes what the route answers today and is never
 * wired into validation. The rooms themselves are the `spaces.*` capabilities, and the room stream
 * (`GET .../rooms/{roomId}/events`) is in `served-streams-openapi.ts`.
 *
 * @module services/core/openapi/communities/rooms-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { RemoteCommunityAttachmentResponseSchema } from '@dorkos/shared/community-views';
import { spaceAnswers } from './answers.js';

const TAGS = ['Communities'];

const RoomParams = z.object({ ref: z.string(), roomId: z.string() });

const json = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
});

/**
 * Register the file routes of a remote space’s rooms.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerCommunityRoomsOpenApi(registry: OpenAPIRegistry): void {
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
}
