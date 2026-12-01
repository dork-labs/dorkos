/**
 * What `POST /api/sessions/{sessionId}/stream-health` does on this computer:
 * an app window saying it missed a turn on a chat it has open. The door is
 * `sessions.report_stream_health` on the capability mount
 * (`services/core/runtime-doors/chat-window-capabilities.ts`, DOR-4978), which
 * checks the chat id, the session read guard's rule and the body first.
 *
 * The window notices from two streams that should agree: the fleet-wide
 * `/api/events` stream says this chat ran a turn, and the chat's own durable
 * stream delivered none of it. The window reconnects on its own; this is only
 * how the miss reaches the server log, beside what the server itself knows at
 * that moment, so "the reply only showed after I refreshed" leaves a trail.
 *
 * @module routes/session-stream-health-handler
 */
import type { StreamHealthReport } from '@dorkos/shared/schemas';
import { logger } from '../lib/logger.js';
import { openSessionStreamCount } from '../services/core/streams/session-stream-watch.js';
import { peekProjector } from '../services/session/index.js';

/**
 * Log a window's report that its stream missed a turn.
 *
 * @param sessionId - The chat, an id that parsed and the caller may read.
 * @param report - The window's report, already read through its schema.
 */
export function logStreamHealth(sessionId: string, report: StreamHealthReport): void {
  const projector = peekProjector(sessionId);
  logger.warn('[session stream] a window missed a turn and is reconnecting', {
    sessionId,
    ...report,
    // What the server knew at the same moment: a live subscriber count below
    // the open-window count means a window is reading a feed nobody writes to.
    serverSeq: projector?.getCursor() ?? null,
    serverLifecycle: projector?.getStatus().lifecycle ?? null,
    liveSubscribers: projector?.liveSubscriberCount() ?? 0,
    openWindows: openSessionStreamCount(sessionId),
  });
}
