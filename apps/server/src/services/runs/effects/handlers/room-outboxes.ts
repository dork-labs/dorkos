/**
 * `deliver_room_handoff` and `report_to_parent` (spec `turns-survive-restarts` §6.2, §7.3 step 6,
 * DOR-5217): the room outboxes' rows on the worker's lease. The rows' own code lives in rooms and
 * in report-back; startup registers it here as each kind's owner ({@link setRoomOutboxOwner}), so
 * this domain imports neither.
 *
 * - **Handed back.** A row's effect the worker takes (a dead boot's waiting row, a report's next
 *   look falling due) goes to its owner's `resume`, and the effect stays leased (`await`) while
 *   the owner works the row; the row's end settles it in its own write. An owner not registered
 *   yet is asked again shortly, never dropped.
 * - **Unknown.** A claimed row whose boot died: its effect is `unknown` and the owner marks the
 *   row `interrupted`, with its notice, in the same write. Never replayed.
 * - **Expired.** A waiting row past its `not_after`: the owner ends the row, with its notice.
 *
 * @module services/runs/effects/handlers/room-outboxes
 */
import { logger } from '../../../../lib/logger.js';
import type { EffectHandler, EffectHandlers } from '../worker.js';
import { EFFECT_TICK_MS } from '../worker.js';
import type { EffectKind, TurnEffect } from '../effect-store.js';

/** The room outbox kinds. */
type RoomOutboxKind = Extract<EffectKind, 'deliver_room_handoff' | 'report_to_parent'>;

/** A room outbox's own code, as the worker hands its rows back. */
export interface RoomOutboxOwner {
  /**
   * Take the row into this boot's code. `taken` while it works the row (its end settles the
   * effect), `settled` when the row has already ended, `later` when the owner is not ready yet.
   *
   * @param rowId - The row.
   */
  resume(rowId: string): 'taken' | 'settled' | 'later';
  /**
   * A claimed row whose boot died: `interrupted`, with its notice. Inside the transaction that
   * ends its effect `unknown`.
   *
   * @param rowId - The row.
   */
  interrupted(rowId: string): void;
  /**
   * A waiting row past its deadline: ended, with its notice. Inside the transaction that ends its
   * effect `expired`.
   *
   * @param rowId - The row.
   */
  expired(rowId: string): void;
}

const owners = new Map<RoomOutboxKind, RoomOutboxOwner>();

/**
 * Register (or clear) a room outbox's owner. Called by startup before the worker starts.
 *
 * @param kind - The outbox kind.
 * @param owner - Its owner, or `undefined` to clear it (test isolation).
 */
export function setRoomOutboxOwner(kind: RoomOutboxKind, owner: RoomOutboxOwner | undefined): void {
  if (owner) owners.set(kind, owner);
  else owners.delete(kind);
}

/** The row an effect carries out, from its payload. */
function rowOf(effect: TurnEffect): string | undefined {
  const rowId = (effect.payload as { rowId?: unknown } | null)?.rowId;
  return typeof rowId === 'string' && rowId.length > 0 ? rowId : undefined;
}

/**
 * End the effect's row through its owner. An effect naming no row, or a kind with no owner (only
 * before startup registered one), leaves no row to end: it is logged, and the effect ends alone.
 */
function ownerHook(kind: RoomOutboxKind, effect: TurnEffect, hook: 'interrupted' | 'expired') {
  const rowId = rowOf(effect);
  const owner = owners.get(kind);
  if (rowId === undefined || owner === undefined) {
    logger.warn('[runs] a room outbox effect ended with no row to end', {
      effectId: effect.id,
      kind,
      hook,
    });
    return;
  }
  owner[hook](rowId);
}

/** One room outbox kind's handler. */
function roomOutboxHandler(kind: RoomOutboxKind): EffectHandler {
  return {
    handle(effect, ctx) {
      const rowId = rowOf(effect);
      if (rowId === undefined) return { kind: 'drop', reason: 'no_row' };
      const owner = owners.get(kind);
      const answer = owner ? owner.resume(rowId) : 'later';
      if (answer === 'later') return { kind: 'wait', retryAt: ctx.now() + EFFECT_TICK_MS };
      return answer === 'settled' ? { kind: 'done' } : { kind: 'await' };
    },
    onUnknown: (effect) => ownerHook(kind, effect, 'interrupted'),
    onExpired: (effect) => ownerHook(kind, effect, 'expired'),
  };
}

/** The room outboxes' handlers, for the worker's registry. */
export function roomOutboxHandlers(): EffectHandlers {
  return {
    deliver_room_handoff: roomOutboxHandler('deliver_room_handoff'),
    report_to_parent: roomOutboxHandler('report_to_parent'),
  };
}
