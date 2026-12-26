/**
 * The hand routes a person's room file writes had before they moved onto the capability mount,
 * word for word (`git show dee9a8482c:apps/server/src/routes/room-files.ts`), for
 * `room-file-writes-mount.test.ts` to compare the mount against.
 *
 * @module routes/__tests__/room-file-writes-hand-routes
 */
import { Hono, type Context } from 'hono';
import { problem, readJsonBody } from '@dorkos/http-kit';
import {
  ROOM_FILE_CHANGED_CODE,
  RoomFileDeleteRequestSchema,
  RoomFileFromAttachmentRequestSchema,
  RoomFileMoveRequestSchema,
  RoomFileSaveRequestSchema,
  type RoomFileConflict,
} from '@dorkos/shared/room-files';
import { RoomMainRepairRequestSchema } from '@dorkos/shared/room-repo';
import {
  getAttachmentRowStore,
  getRoomAttachmentStore,
  getRoomFileEditor,
  getRoomRepoService,
  getRoomService,
} from '../../services/rooms/index.js';
import type { RoomFileActor } from '../../services/rooms/repo/index.js';
import { InvalidRoomAttachmentIdError } from '../../services/rooms/attachments/room-attachment-store.js';
import type { RoomViewer } from '../../services/core/member-checks/member-gate.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { readQuery } from '../../http/request-query.js';
import { parseOrRefuse, roomRoute } from '../room-route.js';

/** The five deleted hand routes, as they were. */
export function deletedHandRoutes(): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  const fileActor = (c: Context<ApiEnv>, viewer: RoomViewer): RoomFileActor => ({
    viewer,
    signedIn: c.get('user') !== undefined,
  });
  const fileConflict = (c: Context, conflict: RoomFileConflict): Response =>
    problem(c, ROOM_FILE_CHANGED_CODE, {
      detail: 'Somebody changed these files after you opened them. Nothing changed.',
      extensions: { conflict },
    });
  router.put('/:id/files/content', (c) =>
    roomRoute(c, 'PUT /:id/files/content', async (caller) => {
      const actor = fileActor(c, caller.viewer());
      const body = parseOrRefuse(c, RoomFileSaveRequestSchema, readJsonBody(c));
      if (body instanceof Response) return body;
      const outcome = await getRoomFileEditor().save(c.req.param('id'), actor, {
        path: body.path,
        baseCommit: body.baseCommit,
        text: body.text,
      });
      if (outcome.status === 'conflict') {
        return problem(c, ROOM_FILE_CHANGED_CODE, {
          detail: 'Somebody changed this file while you edited it. Nothing was saved.',
          extensions: { conflict: outcome.conflict },
        });
      }
      return c.json(outcome.result);
    })
  );
  router.patch('/:id/files', (c) =>
    roomRoute(c, 'PATCH /:id/files', async (caller) => {
      const actor = fileActor(c, caller.viewer());
      const body = parseOrRefuse(c, RoomFileMoveRequestSchema, readJsonBody(c));
      if (body instanceof Response) return body;
      const outcome = await getRoomFileEditor().move(c.req.param('id'), actor, body);
      if (outcome.status === 'conflict') return fileConflict(c, outcome.conflict);
      return c.json(outcome.result);
    })
  );
  router.delete('/:id/files', (c) =>
    roomRoute(c, 'DELETE /:id/files', async (caller) => {
      const actor = fileActor(c, caller.viewer());
      const body = parseOrRefuse(c, RoomFileDeleteRequestSchema, readQuery(c));
      if (body instanceof Response) return body;
      const outcome = await getRoomFileEditor().remove(c.req.param('id'), actor, body);
      if (outcome.status === 'conflict') return fileConflict(c, outcome.conflict);
      return c.json(outcome.result);
    })
  );
  router.post('/:id/files/from-attachment', (c) =>
    roomRoute(c, 'POST /:id/files/from-attachment', async (caller) => {
      const roomId = c.req.param('id');
      const notFound = () => problem(c, 'attachment_not_found', { detail: 'No such file.' });
      try {
        const viewer = caller.viewer();
        const body = parseOrRefuse(c, RoomFileFromAttachmentRequestSchema, readJsonBody(c));
        if (body instanceof Response) return body;
        const actor = fileActor(c, viewer);
        const editor = getRoomFileEditor();
        editor.assertCanChange(roomId, actor);
        const row = getAttachmentRowStore().get(roomId, body.attachmentId);
        if (
          !row ||
          row.entryId === null ||
          !getRoomService().canReadAttachment(roomId, viewer, row)
        ) {
          return notFound();
        }
        const stored = await getRoomAttachmentStore().get(
          roomId,
          row.id,
          row.extension,
          'application/octet-stream'
        );
        if (!stored) return notFound();
        const chunks: Buffer[] = [];
        for await (const chunk of stored.stream) chunks.push(Buffer.from(chunk as Buffer));
        const outcome = await editor.saveAttachment(roomId, actor, {
          dir: body.dir,
          name: body.name ?? row.name,
          baseCommit: body.baseCommit,
          bytes: Buffer.concat(chunks),
        });
        if (outcome.status === 'conflict') return fileConflict(c, outcome.conflict);
        return c.json(outcome.result);
      } catch (err) {
        if (err instanceof InvalidRoomAttachmentIdError) return notFound();
        throw err;
      }
    })
  );
  router.post('/:id/repo/main/repair', (c) =>
    roomRoute(c, 'POST /:id/repo/main/repair', async (caller) => {
      const viewer = caller.viewer();
      const body = parseOrRefuse(c, RoomMainRepairRequestSchema, readJsonBody(c));
      if (body instanceof Response) return body;
      return c.json(await getRoomRepoService().repairMainCheckout(c.req.param('id'), viewer, body));
    })
  );
  return router;
}
