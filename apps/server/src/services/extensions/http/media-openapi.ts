/**
 * The OpenAPI entry for playing an app's video by its link (DOR-4321): the route a frame's
 * `<video>` loads (`routes/extension-media.ts`). Asking for the link is a capability.
 *
 * @module services/extensions/http/media-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { problemResponse as error } from '../../core/openapi/problem-openapi.js';

/** What every media answer carries, whatever the app sent. */
const FORCED =
  'Every answer carries `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; ' +
  "default-src 'none'`, `Content-Disposition: inline`, `Cache-Control: private, no-store`, " +
  '`Referrer-Policy: no-referrer` and `Cross-Origin-Resource-Policy: cross-origin`.';

/**
 * Register the video-link route.
 *
 * @param registry - The OpenAPI registry.
 */
export function registerExtensionMediaOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/extensions/media/{ticket}',
    tags: ['Extensions'],
    summary: 'Play an app’s video by its link',
    description:
      'Needs no sign-in: the ticket in the URL is the credential. DorkOS asks the app’s own route for the ' +
      'ticket’s path with only `Range` and `If-Range`, tells the app its caller is not a person, ' +
      'and streams the answer. A query string is ignored. `HEAD` answers the headers only; any ' +
      'other method is answered `405`. Only `200`, `206` and `416` pass, a success must be ' +
      '`video/mp4` or `video/webm`, and only `Content-Type`, `Content-Length`, `Content-Range`, ' +
      '`Accept-Ranges`, `ETag` and `Last-Modified` cross from the app. ' +
      FORCED,
    request: {
      params: z.object({ ticket: z.string() }),
      headers: z.object({ range: z.string().optional(), 'if-range': z.string().optional() }),
    },
    responses: {
      200: {
        description: 'The whole video',
        content: {
          'video/mp4': { schema: z.string().openapi({ format: 'binary' }) },
          'video/webm': { schema: z.string().openapi({ format: 'binary' }) },
        },
      },
      206: { description: 'The range asked for' },
      404: error('`not_found`: the link is unknown or has expired (the same answer for both)'),
      405: error('`method_not_allowed`: only GET and HEAD'),
      415: { description: 'The app answered with something that is not MP4 or WebM' },
      416: { description: 'The range asked for is not in the video' },
      502: { description: 'The app did not answer, or answered with another status' },
    },
  });
}
