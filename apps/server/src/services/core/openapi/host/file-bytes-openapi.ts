/**
 * The file routes still served by hand: a file's raw bytes
 * (`routes/files.ts`), a file's earlier version (`routes/diff.ts`), uploads
 * (`routes/uploads.ts`) and copying an entry (`routes/file-entries.ts`).
 * These entries describe what each route answers today; they validate nothing.
 *
 * @module services/core/openapi/host/file-bytes-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  CopyEntryRequestSchema,
  DiffBaselineRawQuerySchema,
  FileMutationResponseSchema,
  RawFileQuerySchema,
  UploadResponseSchema,
} from '@dorkos/shared/schemas';
import { problemResponse } from '../problem-openapi.js';

const binary = { type: 'string', format: 'binary' } as const;

/** The media a raw route serves, by extension: anything else is refused. */
const MEDIA =
  'Only pictures, PDFs, 3D models, sound and video are served, by extension; anything else ' +
  'is 415. Served with `X-Content-Type-Options: nosniff`, inline when the browser only shows ' +
  'that type, and an SVG under a sandboxing `Content-Security-Policy`, so the bytes never run ' +
  'as a page.';

/** A path the boundary check refused. */
const pathRefused = problemResponse(
  '`outside_boundary` (the path is outside the chat’s folder or the folders DorkOS may use) or ' +
    '`forbidden` (DorkOS may not read the folder)'
);

/** `GET /api/files/raw` and `GET /api/diff/baseline/raw`. */
function registerRawBytes(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/files/raw',
    tags: ['Files'],
    summary: 'Download a media file from a chat’s folder',
    description:
      'The bytes of the file at `path`, inside `cwd`. ' +
      MEDIA +
      ' Takes one `Range` of bytes (206), so sound and video can seek.',
    request: {
      query: RawFileQuerySchema,
      headers: z.object({
        range: z.string().optional().describe('One byte range, such as `bytes=0-1023`.'),
      }),
    },
    responses: {
      200: { description: 'The whole file', content: { '*/*': { schema: binary } } },
      206: {
        description: 'The part `Range` asked for',
        headers: {
          'Content-Range': { description: 'Which bytes these are.', schema: { type: 'string' } },
        },
        content: { '*/*': { schema: binary } },
      },
      400: problemResponse(
        '`invalid_request` (the query failed its checks, or the path can’t be followed) or ' +
          '`not_a_file` (the path is a folder)'
      ),
      403: pathRefused,
      404: problemResponse('`not_found`: no file at that path'),
      415: problemResponse('`unsupported_media_type`: not a type this route serves'),
      416: problemResponse('`range_not_satisfiable`: that part of the file doesn’t exist'),
      500: problemResponse('`internal_error`: the file could not be read'),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/diff/baseline/raw',
    tags: ['Diff'],
    summary: 'Download a media file as it was before a chat changed it',
    description:
      'The file’s earlier version, for the picture diff’s “before” side: the copy taken before ' +
      'the chat first changed it, else its last committed version. ' +
      MEDIA +
      ' Never cached. 404 when there is no earlier version, which means the file is new.',
    request: { query: DiffBaselineRawQuerySchema },
    responses: {
      200: { description: 'The earlier version', content: { '*/*': { schema: binary } } },
      400: problemResponse(
        '`invalid_request`: the query failed its checks, or the path can’t be followed'
      ),
      403: pathRefused,
      404: problemResponse(
        '`not_found` (no earlier version) or `session_not_found` (an agent caller may not read ' +
          'the chat `sessionId` names)'
      ),
      415: problemResponse('`unsupported_media_type`: not a type this route serves'),
      500: problemResponse('`internal_error`: the earlier version could not be read'),
    },
  });
}

/** `POST /api/uploads` and `GET /api/uploads/{filename}`. */
function registerUploads(registry: OpenAPIRegistry): void {
  const cwd = z.object({ cwd: z.string().min(1).describe('The chat’s folder.') });
  const noCwd = problemResponse(
    '`invalid_request`: `cwd` is missing, or the path has a character paths can’t hold'
  );
  registry.registerPath({
    method: 'post',
    path: '/api/uploads',
    tags: ['Uploads'],
    summary: 'Upload files into a chat’s folder',
    description:
      'Multipart, field `files`. The files land in `.dork/.temp/uploads/` inside `cwd`, for ' +
      'the agent to read. The size, count and type limits are the `uploads` settings.',
    request: {
      query: cwd,
      body: {
        required: true,
        content: {
          'multipart/form-data': {
            schema: z.object({ files: z.array(z.string().openapi(binary)) }),
          },
        },
      },
    },
    responses: {
      200: {
        description: 'Saved, in the order sent',
        content: { 'application/json': { schema: UploadResponseSchema } },
      },
      400: problemResponse(
        '`invalid_request` (`cwd` is missing, no file came, or the path has a character paths ' +
          'can’t hold) or `malformed_request` (the form could not be read, or is over a count limit)'
      ),
      403: pathRefused,
      413: problemResponse('`request_too_large`: a file is over the size limit'),
      415: problemResponse('`unsupported_media_type`: a file’s type is not allowed in uploads'),
      500: problemResponse('`internal_error`: the upload could not be saved'),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/uploads/{filename}',
    tags: ['Uploads'],
    summary: 'Download an uploaded file',
    description:
      'An upload from `cwd`’s uploads folder. A picture, sound or video is served as its type; ' +
      'anything else as `application/octet-stream`, as a download, under a sandboxing ' +
      '`Content-Security-Policy`. Never sniffed and never shared-cached. Takes `Range` (206, ' +
      'or 416 past the end) and conditional requests (304, 412).',
    request: {
      params: z.object({ filename: z.string().describe('The upload’s `filename`.') }),
      query: cwd,
    },
    responses: {
      200: { description: 'The file', content: { '*/*': { schema: binary } } },
      206: { description: 'The part `Range` asked for', content: { '*/*': { schema: binary } } },
      304: { description: 'Not changed since the tag or date sent' },
      400: noCwd,
      403: problemResponse(
        '`outside_boundary` (the folder, or the file, is outside where DorkOS may read) or ' +
          '`forbidden` (DorkOS may not read the folder)'
      ),
      404: problemResponse('`not_found`: no such upload'),
      412: problemResponse('`invalid_request`: the condition sent does not hold'),
      416: problemResponse('`invalid_request`: that part of the file doesn’t exist'),
      500: problemResponse('`internal_error`: the upload could not be sent'),
    },
  });
}

/**
 * Register the file routes still served by hand.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerFileBytesOpenApi(registry: OpenAPIRegistry): void {
  registerRawBytes(registry);
  registerUploads(registry);
  registry.registerPath({
    method: 'post',
    path: '/api/files/copies',
    tags: ['Files'],
    summary: 'Copy a file or folder in a chat’s folder',
    description:
      'Copies `from` to `to`, both inside `cwd`; a folder is copied with everything in it. ' +
      'Folders missing above `to` are made. Nothing is replaced: a name already taken is 409. ' +
      'Not from a sign-in on your network.',
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: CopyEntryRequestSchema } },
      },
    },
    responses: {
      200: {
        description: 'Copied',
        content: { 'application/json': { schema: FileMutationResponseSchema } },
      },
      400: problemResponse(
        '`invalid_request` (the body failed its checks, or a path can’t be followed), ' +
          '`working_folder_root` (`from` or `to` is the chat’s top folder) or `copy_into_self` ' +
          '(a folder into itself)'
      ),
      403: problemResponse(
        '`outside_boundary` (a path is outside the chat’s folder), `forbidden` (DorkOS may not ' +
          'read the folder, or the system refused the copy) or `not_from_network` (a sign-in on ' +
          'your network)'
      ),
      404: problemResponse('`not_found`: nothing at `from`'),
      409: problemResponse('`already_exists`: something already has the name `to`'),
      500: problemResponse('`internal_error`: the copy failed; nothing was left half done'),
    },
  });
}
