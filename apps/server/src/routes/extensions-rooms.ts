/**
 * A room thread's new replies, live, for a mini app's page (DOR-3017):
 * `GET /api/extensions/:id/rooms/:roomId/threads/:entryId/events`.
 *
 * A stream stays a hand route. The rest of `api.rooms` is on the capability mount
 * (`services/extensions/http-capabilities/extension-room-capabilities.ts`, DOR-4978), and this
 * route runs the same `room-read` door (`mini-app-caller-doors.ts`): never an agent, only a mini
 * app that is turned on and asks for rooms, and only as the person.
 *
 * `:id` is the calling mini app, filled by the client host. A mini app's page code runs in the
 * person's window and could send another id, so the room choice bounds a well-behaved mini app and
 * is not a sandbox (see `extensions-rooms-bar.ts`).
 *
 * @module routes/extensions-rooms
 */
import { sendProblem } from '@dorkos/http-kit';
import type { Hono } from 'hono';
import type { ApiEnv } from '../http/api-chain.js';
import { streamToNodeResponse } from '../http/raw-node-stream.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { readQuery } from '../http/request-query.js';
import type { RoomViewer } from '../services/core/member-checks/member-gate.js';
import { SseStreamSink } from '../services/core/streams/durable-stream-sink.js';
import type { ExtensionManager } from '../services/extensions/extension-manager.js';
import { personCallerOf } from '../services/extensions/http-capabilities/extension-call-deps.js';
import { isRoomAllowed } from '../services/extensions/rooms/extension-room-access.js';
import {
  ExtensionRoomError,
  type ExtensionRoomThreads,
} from '../services/extensions/rooms/extension-room-threads.js';
import { getRoomService } from '../services/rooms/index.js';
import { liveRoomThreads } from './extension-call-doors.js';
import { sdkErrorRefusal } from './extensions-sdk-refusal.js';
import { miniAppCallerCheck, usesBridge } from './mini-app-caller-doors.js';

/**
 * Mount the live thread stream on the extensions router.
 *
 * @param router - The extensions router.
 * @param extensionManager - For the mini app's name and whether it is on.
 */
export function registerExtensionRoomStream(
  router: Hono<ApiEnv>,
  extensionManager: ExtensionManager
): void {
  const threads = liveRoomThreads();
  const find = (id: string) => extensionManager.get(id);

  router.get('/:id/rooms/:roomId/threads/:entryId/events', (c) => {
    const { id: extensionId, roomId, entryId } = c.req.param();
    const call = { id: extensionId, roomId, entryId, body: undefined };
    const door = miniAppCallerCheck('room-read', call, find)(honoRequestFacts(c));
    if (!door.ok) return sendProblem(c, door.problem);
    const viewer = personCallerOf(door.caller).viewer();
    try {
      threads.requireThread(extensionId, viewer, roomId, entryId);
    } catch (err) {
      if (err instanceof ExtensionRoomError) return sdkErrorRefusal(c, err);
      throw err;
    }
    const resume = Number(
      c.req.header('last-event-id') ?? (readQuery(c).after as string | undefined) ?? NaN
    );
    const caller = { viewer, extensionId, stillOn: () => usesBridge(find(extensionId), 'rooms') };
    return streamToNodeResponse(c, (res) =>
      streamThread(new SseStreamSink(res), threads, caller, roomId, entryId, resume)
    );
  });
}

/**
 * Stream a thread's new replies until the reader leaves or the person takes
 * the room away from the mini app. Subscribes before replaying, so nothing
 * written between the two is lost; the seq watermark drops the overlap.
 */
async function streamThread(
  sink: SseStreamSink,
  threads: ExtensionRoomThreads,
  caller: { viewer: RoomViewer; extensionId: string; stillOn: () => boolean },
  roomId: string,
  rootEntryId: string,
  resumeAfter: number
): Promise<void> {
  const service = getRoomService();
  sink.flushHeaders();
  const iterator = service.stream.subscribe(roomId, sink.signal)[Symbol.asyncIterator]();
  let highestSent = Number.isFinite(resumeAfter) ? resumeAfter : service.maxSeq(roomId);
  /** Send one entry when it is a reply in this thread; false once access is gone. */
  const send = async (entry: Parameters<ExtensionRoomThreads['liveReply']>[0]) => {
    if (entry.seq <= highestSent) return true;
    highestSent = entry.seq;
    const view = threads.liveReply(entry, rootEntryId, caller.viewer.authorId);
    if (!view) return true;
    // Checked again per reply, not just at connect: a room taken away from the
    // mini app, or one the person left, ends the stream before it says more.
    try {
      threads.requireThread(caller.extensionId, caller.viewer, roomId, rootEntryId);
    } catch {
      return false;
    }
    await sink.send({ event: 'reply', id: String(entry.seq), data: view });
    return true;
  };
  try {
    if (Number.isFinite(resumeAfter)) {
      for (const entry of service.entriesAfter(roomId, resumeAfter)) {
        if (sink.closed || !(await send(entry))) return;
      }
    }
    while (!sink.closed) {
      const next = await iterator.next();
      if (next.done) break;
      // Taken away, or the mini app turned off: stop rather than keep reading,
      // even between replies.
      if (!isRoomAllowed(caller.extensionId, roomId) || !caller.stillOn()) break;
      if (next.value.type !== 'entry') continue;
      if (!(await send(next.value.entry))) break;
    }
  } finally {
    await iterator.return?.();
    sink.end();
  }
}
