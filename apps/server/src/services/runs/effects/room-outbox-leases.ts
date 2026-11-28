/**
 * The room outboxes' rows on the worker's lease (spec `turns-survive-restarts` §6.2, §6.5,
 * DOR-5217): the run record's answer to `rooms/handoff/outbox/outbox-leases.ts`, over the
 * outbox's own store, registered there by startup. One effect per row, keyed by the row
 * (`handoff:<id>`, `report:<id>`), held by this boot's epoch while its own code carries the row
 * out, and renewed by the worker's heartbeat like every lease this boot holds.
 *
 * @module services/runs/effects/room-outbox-leases
 */
import type { OutboxKind, OutboxLeases } from '../../rooms/handoff/outbox/outbox-leases.js';
import type { EffectStore } from './effect-store.js';
import { EFFECT_LEASE_MS } from './worker.js';

/**
 * The effect key of a room outbox row (§6.2: "Key: the outbox row id").
 *
 * @param kind - The row's kind.
 * @param rowId - The row.
 */
export function roomOutboxKey(kind: OutboxKind, rowId: string): string {
  return `${kind === 'deliver_room_handoff' ? 'handoff' : 'report'}:${rowId}`;
}

/**
 * The room outboxes' leases, held by `epoch`.
 *
 * @param effects - The outbox's store.
 * @param epoch - This boot's epoch (§6.1).
 */
export function createRoomOutboxLeases(effects: EffectStore, epoch: string): OutboxLeases {
  // Held means leased to this epoch, whatever `lease_until` says: only another boot's reclaim
  // takes a lease back, and that is one conditional write on its state and owner in the same
  // store, so a lease this boot still names is one no other boot has taken.
  const heldEffect = (kind: OutboxKind, rowId: string) => {
    const effect = effects.byKey(roomOutboxKey(kind, rowId));
    return effect?.state === 'leased' && effect.leaseOwner === epoch ? effect : undefined;
  };
  return {
    effectOf: (kind, rowId) => {
      const state = effects.byKey(roomOutboxKey(kind, rowId))?.state;
      if (state === undefined) return undefined;
      return state === 'pending' || state === 'leased' ? 'open' : 'ended';
    },
    hold: (kind, rowId, notAfter) => {
      effects.insertHeld(
        {
          kind,
          key: roomOutboxKey(kind, rowId),
          payload: { rowId },
          delivery: 'repeatable',
          notAfter,
        },
        epoch,
        EFFECT_LEASE_MS
      );
    },
    holds: (kind, rowId) => heldEffect(kind, rowId) !== undefined,
    claim: (kind, rowId) => {
      const effect = heldEffect(kind, rowId);
      return effect !== undefined && effects.markOnce({ id: effect.id, owner: epoch });
    },
    settle: (kind, rowId) => effects.settleKey(roomOutboxKey(kind, rowId), 'done'),
    later: (kind, rowId, at) => {
      const effect = heldEffect(kind, rowId);
      // A claimed row's effect is never handed on: its work may have begun (§6.2, rule 2).
      if (
        effect?.delivery !== 'repeatable' ||
        !effects.release({ id: effect.id, owner: epoch }, at)
      ) {
        return false;
      }
      effects.announceWork();
      return true;
    },
    letGo: (kind) => effects.releaseHeldOf(kind, epoch),
  };
}
