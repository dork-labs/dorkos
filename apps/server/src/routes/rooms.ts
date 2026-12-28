/**
 * What is left of the room HTTP API written by hand (spec `rooms` §4): the
 * history download and the event stream, plus the groups mounted at the bottom,
 * the attachments (`room-attachments.ts`), a room's own files (`room-files.ts`),
 * the canvas (`room-canvas.ts`) and following (`room-follow.ts`).
 *
 * Everything else is a capability on the mount (DOR-4978), on the same caller:
 * the JSON reads (`services/rooms/doors/room-read-doors.ts`), and opening,
 * changing, posting and members (`services/rooms/manage/`).
 *
 * **The caller is resolved to an author, never trusted from the body.** An
 * agent presenting a VALID `X-DorkOS-Agent` acts as itself; a caller
 * presenting one this machine cannot verify is refused 401 outright; anyone
 * else acts as this install's owner. `resolveCaller` owns that decision and
 * all of it: every handler here just asks {@link roomRoute} for the caller,
 * and a route added below inherits the refusal without asking for it.
 *
 * @module routes/rooms
 */
import { pipeline, Readable } from 'node:stream';
import { Hono } from 'hono';
import {
  ROOM_EXPORT_CONTENT_TYPE,
  roomExportFilename,
  type RoomExportHeader,
} from '@dorkos/shared/room-export-schemas';
import { getRoomService } from '../services/rooms/index.js';
import type { ApiEnv } from '../http/api-chain.js';
import { streamToNodeResponse } from '../http/raw-node-stream.js';
import { logger } from '../lib/logger.js';
import { roomEventsHandler } from './room-events-handler.js';
import roomAttachmentRoutes from './room-attachments.js';
import roomFileRoutes from './room-files.js';
import roomCanvasRoutes from './room-canvas.js';
import roomFollowRoutes from './room-follow.js';
import { roomRoute } from './room-route.js';

const router = new Hono<ApiEnv>();

/**
 * GET /:id/history — this room's whole history as a JSONL file (DOR-1225).
 *
 * **A GET, not a POST that writes a path**, and the alternative is worth naming
 * because it is the one somebody will suggest. A room export exists to be
 * portable, and the thing that already lives on the operator's own machine — the
 * `dorkos` CLI — is what should decide where a file lands. A POST taking a
 * destination would give any HTTP caller a filesystem write through the app,
 * which is a capability no room route has and none should grow for a read. So
 * this route stays what it is: a read, gated exactly as every other room read,
 * answering bytes. `dorkos room export` writes them down.
 *
 * **Streamed, one line at a time.** A room's log is never trimmed, so the body
 * is piped from the service's generator rather than assembled first — and the
 * header line is pulled BEFORE any HTTP header is set, because a generator's
 * body does not run until its first `next()` and that is where a refusal
 * surfaces. Pulling it here is what keeps a non-member's answer a clean 404
 * instead of a truncated download.
 *
 * `Content-Disposition: attachment` plus `nosniff` for the same reason the
 * attachment route carries them: this is a file of other people's words, and
 * nothing about it should ever render as a document on the app's own origin.
 */
router.get('/:id/history', (c) =>
  roomRoute(c, 'GET /:id/history', (caller) => {
    const lines = getRoomService().exportRoom(c.req.param('id'), caller.viewer());
    const first = lines.next();
    // Checked rather than cast. The generator's contract is that its first line
    // is the header, and this route depends on it for the filename — so a future
    // change that stops honouring it has to fail here, loudly and before a byte
    // is sent, rather than serve a file named after `undefined`.
    if (first.done || first.value.type !== 'room-export') {
      throw new Error('room export did not begin with its header');
    }
    const header: RoomExportHeader = first.value;

    return streamToNodeResponse(c, (res) => {
      res.setHeader('Content-Type', `${ROOM_EXPORT_CONTENT_TYPE}; charset=utf-8`);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${roomExportFilename(header.room, header.exportedAt)}"`
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');

      const body = Readable.from(
        (function* serialize() {
          yield `${JSON.stringify(header)}\n`;
          for (const line of lines) yield `${JSON.stringify(line)}\n`;
        })()
      );
      // `pipeline` rather than `pipe`, because the reader here is a generator
      // over a live database cursor: a client that closes the tab mid-download
      // must tear the source down with it, and `pipe` would leave it producing
      // pages nobody is reading.
      return new Promise<void>((resolve) => {
        pipeline(body, res, (streamErr) => {
          // Headers are already out, so there is no status left to send. The
          // truncated file is the message, and the missing trailing `summary`
          // line is how a reader tells it apart from a whole one.
          if (streamErr) logger.error('[rooms] export stream failed', { err: streamErr });
          resolve();
        });
      });
    });
  })
);

/*
 * There is deliberately no `PUT /:id/read-cursor` here. A read cursor is not a
 * room concept — the same table answers for rooms, agent sessions and the inbox
 * — so the one write path is `PUT /api/read-cursors/room/:id`, which delegates
 * into `RoomService.setReadCursor` for exactly the checks this route would have
 * made (team-room-home spec §D4, ADR 260808-140956). The room-shaped URL that
 * stood here through the migration is gone now that every client writes through
 * the generic one: a second URL onto one implementation is still a second thing
 * to keep true.
 *
 * It is not missed by AGENTS either, which is the objection worth answering.
 * What an agent has been shown is `room_members.last_read_seq`, and that is
 * advanced by the ambient participation loop as entries are actually delivered
 * to it — never by the agent asking. The route removed here was the one way an
 * agent could have claimed to have read entries it was never handed, so its
 * removal closes that door rather than taking a capability away.
 */

/*
 * Opening and changing a room, its members and handles, posting, replying,
 * reacting, and a person's room controls are capabilities the mount serves on
 * these same paths, with the room routes' own caller (DOR-4978):
 * `services/rooms/manage/room-membership-capabilities.ts`,
 * `room-talk-capabilities.ts` and `room-control-capabilities.ts` beside it.
 */

/**
 * GET /:id/events — the durable room stream (snapshot → replay → live).
 *
 * The same path is also served over a WebSocket (`room-events-socket.ts`),
 * which is what the app connects to; this SSE route stays as the public
 * integration contract. Both share their sequencing — see
 * `services/core/streams/screen/room-stream-delivery.ts`.
 */
router.get('/:id/events', roomEventsHandler);

/**
 * The room's other surfaces, each its own group: the attachments, the room's
 * own files, the shared canvas and following.
 *
 * The canvas and following are mounted under `/:id/...`, so `:id` is the room
 * in every handler there. They are registered LAST, after `/:id/events` and
 * every other `/:id/...` route, so no earlier pattern can swallow one of
 * their paths.
 */
router.route('/', roomAttachmentRoutes);
router.route('/', roomFileRoutes);
router.route('/:id/canvas', roomCanvasRoutes);
router.route('/:id/follow', roomFollowRoutes);

export default router;
