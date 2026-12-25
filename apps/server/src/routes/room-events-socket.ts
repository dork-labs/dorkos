import { docScopeNotifications } from '../services/canvas/doc-channel/streams/registry.js';
import { upgradeCaller } from '../services/core/streams/stream-upgrade-auth.js';
/**
 * `GET /api/rooms/:id/events` over a WebSocket — what the app uses.
 *
 * Same path, same durable contract, same sequencing as the SSE handler beside
 * it (`room-events-handler.ts`): both resolve a {@link RoomStreamPlan} and hand
 * it to {@link deliverRoomStream}. See `services/core/durable-stream-sink.ts`
 * for why both exist.
 *
 * @module routes/room-events-socket
 */
import { STREAM_RESUME_PARAM } from '@dorkos/shared/stream-socket';
import { getRoomService, RoomError } from '../services/rooms/index.js';
import { deliverRoomStream } from '../services/core/streams/screen/room-stream-delivery.js';
import type { RoomViewer } from '../services/core/member-checks/member-gate.js';
import { seatScopeOf } from '../lib/program-reach/program-reach.js';
import { resolveCallerViewer } from './room-caller.js';
import { roomErrorStatus } from './room-error-response.js';
import { DurableStreamSocket } from '../services/core/streams/stream-socket.js';
import type { UpgradeDecision, UpgradeRoute } from '../services/core/streams/upgrade-router.js';
import { UNOWNED_STREAM_GENERATION } from '@dorkos/shared/session-stream';
import { cursorMatchesGeneration, parseResumeCursor } from '../lib/stream-cursor.js';
import { logger } from '../lib/logger.js';

/** Matches `/api/rooms/:id/events`, capturing the room id. */
const ROOM_EVENTS_PATH = /^\/api\/rooms\/([^/]+)\/events$/;

/** The upgrade route for a room's durable event stream. */
export const roomEventsRoute: UpgradeRoute = {
  name: 'room-events',
  pattern: ROOM_EVENTS_PATH,
  // The router runs the credential gate before this is called.
  credential: 'required',

  authorize({ url, headers, match, locals, facts }): UpgradeDecision {
    const roomId = decodeURIComponent(match[1]!);

    // Refusals go out as a close frame rather than a failed handshake, because
    // a browser cannot read the status of a failed one — and this stream is
    // exactly where that distinction is load-bearing. The room hook retries a
    // transient failure forever but must stop when the server says the room is
    // gone, access was revoked, or the reader is signed out.
    const refuse = (status: number, message: string): UpgradeDecision => ({
      ok: false,
      status,
      message,
      deliver: 'close-frame',
    });

    // Rooms are the person's only for a key with `own` reach (DOR-5325), as the reach gate
    // answers it on the route; asked before the room, so it learns nothing about one.
    const caller = upgradeCaller(headers, locals);
    if (seatScopeOf(caller)) return refuse(403, 'Only the person can open this.');

    let viewer: RoomViewer;
    let service: ReturnType<typeof getRoomService>;
    try {
      service = getRoomService();
      // The identity the chain's session gate and agent-identity step resolve
      // for a request was resolved by `authorizeStreamUpgrade` instead, because
      // no chain runs for an upgrade.
      viewer = resolveCallerViewer(caller, 'read', 'room-route').viewer();
      // Refuse BEFORE any frame is sent. `getRoom` is membership-scoped, so this
      // refuses an unknown room and a room the caller is not in identically —
      // subscribing to somebody else's DM by id is the same leak as reading it.
      if (!service.getRoom(roomId, viewer)) return refuse(404, 'No such room');
    } catch (err) {
      // Statused from the shared table rather than pinned to 404: a room the
      // caller may not see is 404, but an agent token the server could not
      // verify is 401 (DOR-1361). Both are already fatal to the client's retry
      // loop (`FATAL_STREAM_STATUSES` in `transport/room-methods.ts` holds 401,
      // 403 and 404 alike), so what this buys is not a stopped retry — it is
      // that the close frame names the right thing. "No such room" sent to a
      // revoked agent describes a room that is perfectly fine.
      if (err instanceof RoomError) return refuse(roomErrorStatus(err.code), err.message);
      logger.warn('[ws room] room resolve failed', {
        roomId,
        error: err instanceof Error ? err.message : String(err),
      });
      return refuse(500, 'Internal Server Error');
    }

    // The room id is passed so a cursor minted for a DIFFERENT room is refused:
    // a room's seq space is per-room and durable, so another room's cursor is a
    // plausible number that would silently skip real entries here.
    const requested = parseResumeCursor(
      url.searchParams.get(STREAM_RESUME_PARAM) ?? undefined,
      url.searchParams.get('after') ?? undefined,
      { resourceId: roomId }
    );
    // Bound it to what the room actually has. An out-of-range cursor
    // (`?after=99999`) would otherwise set the live-dedupe watermark above every
    // seq this room will issue for the life of the connection, silently
    // suppressing every entry the reader is connected to receive. Past the end
    // is not a resume; it is a cold connect that hydrates from the snapshot.
    //
    // The generation is judged here for the reason the SSE handler gives: a
    // room's seq space is the durable log and cannot be swapped mid-request.
    const maxSeq = service.maxSeq(roomId);
    const sinceCursor =
      requested !== undefined &&
      cursorMatchesGeneration(requested, UNOWNED_STREAM_GENERATION) &&
      requested.seq <= maxSeq
        ? requested.seq
        : undefined;

    return {
      ok: true,
      open: (ws) => {
        void deliverRoomStream(new DurableStreamSocket(ws), {
          roomId,
          viewer,
          sinceCursor,
          // The upgrade's whole facts: the document channel names its caller by the person rule.
          documentNotifications: docScopeNotifications(`room:${roomId}`, facts),
        });
      },
    };
  },
};
