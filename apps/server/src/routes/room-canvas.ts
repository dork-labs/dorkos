/**
 * The HTTP half of a room's shared canvas — thin handlers over
 * {@link RoomCanvasService} (spec `room-canvas` §4). Its three JSON reads (the
 * list, one document, a worktree diff's two copies) are `rooms.list_canvas`,
 * `rooms.read_canvas_document` and `rooms.read_canvas_diff` on the capability
 * mount (DOR-4978, `services/rooms/doors/room-canvas-read-doors.ts`), opening,
 * changing and closing a document, and saying who edits or looks at one, are
 * `room-canvas-write-doors.ts` there, and putting a reviewed file back is
 * `rooms.update_canvas_diff` on the review's own path
 * (`room-canvas-diff-write-door.ts`). Opening a document's discussion is
 * `rooms.discuss_canvas_document` (`room-canvas-thread-door.ts`).
 *
 * **Mounted under the rooms router**, so `:id` is the room and every route here
 * inherits the caller resolution the rest of that file describes: an agent
 * presenting a valid `X-DorkOS-Agent` acts as itself, one presenting a token
 * this machine cannot verify is refused, and anyone else acts as the install's
 * owner. A caller never sends an author.
 *
 * **Membership is the gate, and it is the same gate `GET /:id/events` uses.** An
 * unknown room and a room the caller is not in answer identically, so a room id
 * is never a capability — "not a member" must not be distinguishable from "no
 * such room". The service enforces it on every method; these handlers add no
 * rule of their own.
 *
 * **The media read serves an archived room too; the writes there refuse one.**
 * That asymmetry is the whole point of archiving: the record survives, the
 * activity stops.
 *
 * @module routes/room-canvas
 */
import { constants as fsConstants } from 'node:fs';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Hono, type Context } from 'hono';
import { getRoomService } from '../services/rooms/index.js';
import {
  findRoomCanvasMedia,
  roomPageHeaders,
} from '../services/rooms/canvas/room-canvas-media.js';
import { resolveAuthTrustedOrigins } from '../lib/trusted-origins.js';
import type { ApiEnv } from '../http/api-chain.js';
import { problem } from '@dorkos/http-kit';
import { resolveDorkHome } from '../lib/dork-home.js';
import { parseByteRange, servesInlineHere } from '../lib/file-route-guards.js';
import { logger } from '../lib/logger.js';
import { roomRoute, type RoomCaller } from './room-route.js';

/**
 * Mounted at `/:id/canvas` by the rooms router, so `:id` — the ROOM — is a
 * parameter of every route here.
 */
const router = new Hono<ApiEnv>();

/**
 * The room this request is about: the `:id` the rooms router mounts this group
 * under.
 *
 * @param c - The Hono context.
 */
function roomOf(c: Context<ApiEnv>): string {
  return c.req.param('id')!;
}

/**
 * Refuse anybody who may not act on this room's canvas, BEFORE a single row is
 * read.
 *
 * **The order is the whole of it.** `resolveCaller` answers for any
 * authenticated caller — that is its job — so a handler that reads first and
 * gates afterwards has already fetched the document by the time it decides
 * whether the reader may have it. `requireMembership` is the gate every other
 * room read uses, and it refuses a non-member with the same `ROOM_NOT_FOUND` a
 * room that does not exist gets, so a room id is never a probe.
 *
 * An archived room answers too: the record survives, the activity stops.
 *
 * @param c - The Hono context, for its `:id`.
 * @param caller - The request's caller, resolved here.
 * @throws {RoomError} `ROOM_NOT_FOUND` for a stranger.
 */
function requireCanvasAccess(c: Context<ApiEnv>, caller: RoomCaller): void {
  getRoomService().requireMembership(roomOf(c), caller.viewer());
}

/**
 * GET /media/:file — a picture, PDF or other media file an agent put on this
 * canvas from its own folder, which the server copied into the room
 * (`room-canvas-media.ts`).
 *
 * **Membership is the gate**, the same one every canvas read uses: a member may
 * see what a member put on the table. The name is the SHA-256 of the bytes and
 * is checked against that shape before the disk is touched, so it is never a
 * path. Served the way `GET /api/files/raw` serves media: `nosniff`, a
 * script-neutering sandbox on SVG, inline only where this computer serves that
 * type inline, and a single byte range so sound and video can seek. An HTML
 * page is served inline in an opaque-origin sandbox (`roomPageHeaders`).
 */
router.get('/media/:file', (c) =>
  roomRoute(c, 'GET /:id/canvas/media/:file', async (caller) => {
    requireCanvasAccess(c, caller);
    const media = await findRoomCanvasMedia(
      path.join(resolveDorkHome(), 'rooms'),
      roomOf(c),
      c.req.param('file')
    );
    if (!media) {
      return problem(c, 'not_found', { detail: 'No such file on this room’s canvas.' });
    }
    // Opened once, never through a symlink, and every later question asked of
    // that descriptor, so the file served is the file that was checked.
    let file: FileHandle;
    try {
      file = await fs.open(media.filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    } catch {
      return problem(c, 'not_found', { detail: 'No such file on this room’s canvas.' });
    }
    const { size } = await file.stat();
    const range = parseByteRange(c.req.header('range'), size);
    if (range.kind === 'unsatisfiable') {
      await file.close();
      c.header('Content-Range', `bytes */${size}`);
      return problem(c, 'invalid_request', {
        status: 416,
        detail: 'That byte range is outside the file.',
      });
    }
    const page = media.contentType.startsWith('text/html');
    const headers: Record<string, string> = {
      'Content-Type': media.contentType,
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': page || servesInlineHere(media.contentType) ? 'inline' : 'attachment',
      // Named by its content, so a name never changes what it holds.
      'Cache-Control': 'private, max-age=31536000, immutable',
      'Accept-Ranges': 'bytes',
    };
    if (media.contentType === 'image/svg+xml') {
      headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
    }
    if (page) Object.assign(headers, roomPageHeaders(resolveAuthTrustedOrigins()));
    const status = range.kind === 'range' ? 206 : 200;
    if (range.kind === 'range') {
      headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
      headers['Content-Length'] = String(range.end - range.start + 1);
    } else {
      headers['Content-Length'] = String(size);
    }
    if (c.req.method === 'HEAD') {
      await file.close();
      return c.body(null, status, headers);
    }
    const stream = file.createReadStream(
      range.kind === 'range' ? { start: range.start, end: range.end } : {}
    );
    stream.on('error', (err) =>
      logger.error('[rooms] canvas media stream failed', { err, file: media.filePath })
    );
    return c.body(Readable.toWeb(stream) as ReadableStream<Uint8Array>, status, headers);
  })
);

export default router;
