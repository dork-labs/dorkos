/**
 * How a hand-off row ends when its boot is gone (spec `turns-survive-restarts` §7.3 step 6,
 * DOR-5217): one rule, whoever finds it. A claimed row (`preparing`, `running`) may have started
 * its room chat's turn, so it is `interrupted` with its notice and never replayed; a waiting row
 * past its deadline is `expired`; a saved row whose details no longer check out is `quarantined`.
 *
 * The outbox worker and recovery's boot pass apply the rule to rows that have an effect, as their
 * effect ends (`unknown`, `expired`). Boot applies it here to rows that have none, which no boot
 * can hold (`outbox-leases.ts`), and puts the waiting ones that survive on this boot's lease. A
 * row still open whose effect has already ended will never be carried out: it ends `interrupted`
 * with its notice, never left open with nobody to tell.
 *
 * @module services/rooms/handoff/outbox/handoff-outbox-boot
 */
import { and, asc, eq, inArray, roomHandoffOutbox, type Db } from '@dorkos/db';
import { outboxLeases, settleLease } from './outbox-leases.js';

const KIND = 'deliver_room_handoff';
const RESTARTED = 'the server restarted before it could post.';
const WAITED = 'it waited too long to start.';

/** End one row, with its notice, from the states the rule names. Inside the caller's write. */
function end(
  db: Db,
  id: string,
  from: Array<'queued' | 'preparing' | 'running'>,
  state: 'interrupted' | 'expired' | 'quarantined',
  terminalReason: string,
  now: number
): void {
  const changed = db
    .update(roomHandoffOutbox)
    .set({ state, settledAt: now, noticeState: 'ready', terminalReason })
    .where(and(eq(roomHandoffOutbox.id, id), inArray(roomHandoffOutbox.state, from)))
    .run().changes;
  if (changed > 0) settleLease(KIND, id);
}

/**
 * A claimed row whose boot died: `interrupted`, with its notice.
 *
 * @param db - The machine store, inside the write that ends the row's effect.
 * @param id - The row.
 * @param now - Epoch ms.
 */
export function interruptHandoff(db: Db, id: string, now: number): void {
  end(db, id, ['preparing', 'running'], 'interrupted', RESTARTED, now);
}

/**
 * A waiting row past its deadline: `expired`, with its notice.
 *
 * @param db - The machine store, inside the write that ends the row's effect.
 * @param id - The row.
 * @param now - Epoch ms.
 */
export function expireHandoff(db: Db, id: string, now: number): void {
  end(db, id, ['queued'], 'expired', WAITED, now);
}

/**
 * Settle the rows no boot can hold, and hold the waiting ones that survive. One transaction.
 *
 * @param db - The machine store.
 * @param now - Epoch ms.
 * @param check - Throws when a saved row's details no longer check out (`decodeSavedHandoffScope`).
 */
export function recoverUnleasedHandoffs(
  db: Db,
  now: number,
  check: (row: typeof roomHandoffOutbox.$inferSelect) => unknown
): void {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid recovery clock');
  const leases = outboxLeases();
  db.transaction(
    () => {
      const rows = db
        .select()
        .from(roomHandoffOutbox)
        .where(inArray(roomHandoffOutbox.state, ['queued', 'preparing', 'running']))
        .orderBy(asc(roomHandoffOutbox.enqueuedAt), asc(roomHandoffOutbox.id))
        .all()
        .filter((row) => leases?.effectOf(KIND, row.id) !== 'open');
      for (const row of rows) {
        if (leases?.effectOf(KIND, row.id) === 'ended') {
          end(db, row.id, ['queued', 'preparing', 'running'], 'interrupted', RESTARTED, now);
          continue;
        }
        if (row.state !== 'queued') {
          interruptHandoff(db, row.id, now);
          continue;
        }
        try {
          check(row);
        } catch {
          end(db, row.id, ['queued'], 'quarantined', 'its saved details couldn’t be checked.', now);
          continue;
        }
        if (now >= row.waitDeadlineAt) expireHandoff(db, row.id, now);
        else leases?.hold(KIND, row.id, row.waitDeadlineAt);
      }
    },
    { behavior: 'immediate' }
  );
}
