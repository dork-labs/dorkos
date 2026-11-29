/**
 * The hand-off outbox as the outbox worker hands its rows back (spec `turns-survive-restarts`
 * §6.2, §7.3 step 6, DOR-5217). Startup registers it as the `deliver_room_handoff` owner.
 *
 * - `resume`: a queued row whose effect this boot now holds (a dead boot's, let go at a graceful
 *   stop, or lapsed) goes into its seat's queue, as a restored hand-off.
 * - `interrupted`: a claimed row whose boot died ends `interrupted`, never replayed.
 * - `expired`: a queued row past its deadline ends `expired`.
 *
 * Each end leaves its notice ready; the notices go out once the worker's write has committed.
 *
 * @module services/rooms/handoff/outbox/handoff-lease-owner
 */
import { logger } from '../../../../lib/logger.js';
import type { HandoffOutboxStore } from './handoff-outbox-store.js';
import type { RoomHandoffs } from '../room-handoff.js';

/** The `deliver_room_handoff` owner the worker calls (`runs/effects/handlers/room-outboxes.ts`). */
export interface HandoffLeaseOwner {
  resume(rowId: string): 'taken' | 'settled' | 'later';
  interrupted(rowId: string): void;
  expired(rowId: string): void;
}

/**
 * The hand-off outbox's owner.
 *
 * @param handoffs - This boot's hand-offs.
 * @param outbox - Their store.
 */
export function handoffLeaseOwner(
  handoffs: Pick<RoomHandoffs, 'adopt' | 'flushTerminals'>,
  outbox: Pick<HandoffOutboxStore, 'read' | 'endGone'>
): HandoffLeaseOwner {
  // After the worker's write commits: the room notice and the private one are their own writes.
  const tellLater = () =>
    setImmediate(() => {
      try {
        handoffs.flushTerminals();
      } catch (error) {
        logger.warn('[handoffs] terminal notice remains durable', {
          reason: error instanceof Error ? error.name : 'unknown',
        });
      }
    }).unref?.();
  const end = (rowId: string, how: 'interrupted' | 'expired') => {
    outbox.endGone(rowId, how, Date.now());
    tellLater();
  };
  return {
    resume(rowId) {
      const row = outbox.read(rowId);
      if (row?.state === 'queued') return handoffs.adopt(row);
      // A claim is never handed back (§6.2, rule 2); one found here ends as a dead boot's would.
      if (row?.state === 'preparing' || row?.state === 'running') end(rowId, 'interrupted');
      return 'settled';
    },
    interrupted: (rowId) => end(rowId, 'interrupted'),
    expired: (rowId) => end(rowId, 'expired'),
  };
}
