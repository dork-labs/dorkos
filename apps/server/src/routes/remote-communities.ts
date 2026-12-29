/**
 * Files and the live view of a room in a space, still written by hand; the rest is the `spaces.*`
 * capabilities (`services/communities/doors`).
 *
 * The browser never receives a bearer or local mirror identifier. Every read
 * constructs the native adapter through the production state factory, which
 * binds the current owner, protected connection record and durable enrollment
 * authority together.
 *
 * @module routes/remote-communities
 */
import { Hono } from 'hono';
import { RemoteCommunityAttachmentResponseSchema } from '@dorkos/shared/community-views';
import type { ApiEnv } from '../http/api-chain.js';
import { streamToNodeResponse } from '../http/raw-node-stream.js';
import { problem } from '@dorkos/http-kit';
import { getRemoteCommunityAdapter } from '../services/communities/remote/state.js';
import { attachmentHeaders, requestBytes } from './remote-community-attachment-http.js';
import { remoteRoomEvents } from './remote-community-events.js';
import { communityFailure, communityTarget, verifiedConnection } from './remote-community-http.js';

/** Build the hand routes for a room's files and its live view in a space. */
export function createRemoteCommunitiesRoutes(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.post('/:ref/rooms/:roomId/attachments', async (c) => {
    const target = communityTarget(c);
    if (target instanceof Response) return target;
    const { owner, ref } = target;
    const input = attachmentHeaders(c);
    if (!input)
      return problem(c, 'invalid_request', {
        detail: 'Send the file’s details and a retry key.',
      });
    try {
      await verifiedConnection(ref, owner, 'post');
      const attachment = await getRemoteCommunityAdapter(ref, owner).uploadAttachment(
        c.req.param('roomId'),
        { ...input, bytes: requestBytes(c.env.incoming) }
      );
      return c.json(RemoteCommunityAttachmentResponseSchema.parse({ attachment }), 201);
    } catch (error) {
      return communityFailure(c, error);
    }
  });
  router.get('/:ref/rooms/:roomId/attachments/:attachmentId', async (c) => {
    const target = communityTarget(c);
    if (target instanceof Response) return target;
    const { owner, ref } = target;
    let download;
    try {
      await verifiedConnection(ref, owner, 'read');
      download = await getRemoteCommunityAdapter(ref, owner).downloadAttachment(
        c.req.param('roomId'),
        c.req.param('attachmentId')
      );
    } catch (error) {
      return communityFailure(c, error);
    }
    const { attachment, bytes } = download;
    return streamToNodeResponse(c, async (res) => {
      res.setHeader('Content-Type', attachment.contentType);
      res.setHeader('Content-Disposition', 'attachment');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      for await (const chunk of bytes) res.write(chunk);
      res.end();
    });
  });
  router.get('/:ref/rooms/:roomId/events', remoteRoomEvents);
  return router;
}
