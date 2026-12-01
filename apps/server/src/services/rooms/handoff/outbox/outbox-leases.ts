/**
 * Which boot may carry out a room outbox row (spec `turns-survive-restarts` §6.2, §6.5,
 * DOR-5217): the outbox worker's lease on the row's effect, never a per-process claim.
 *
 * Every hand-off row has a `deliver_room_handoff` effect and every report row a `report_to_parent`
 * one, saved in the row's own insert and held by the boot that saved it, whose code carries the
 * row out at once. A waiting row's effect is `repeatable`: a boot that dies holding it lets its
 * lease lapse, and the next boot's worker takes it back and hands the row to its own code. The
 * claim (a hand-off's `preparing`, a report's `running` or `dispatching`) makes it `once` in the
 * same write: a boot that dies after that leaves it `unknown`, and the row `interrupted` with its
 * notice, never replayed. A row's end settles its effect in the same write.
 *
 * Rooms cannot reach the run record, so the record's answer is registered here at startup
 * ({@link setOutboxLeases}), on every host, before any room or report is written. Only
 * `startup/steps/core-stores.ts` may fill the slot (`OUTBOX_LEASES_SLOT_BAN` in the server's ESLint
 * config; tests may set it), and the steps that build rooms and report-back refuse to boot while
 * it is empty (`requireOutboxLeases`).
 *
 * **No seat is for unit tests only.** A test that builds rooms or report-back without the run
 * record gets no effects and no fence beyond the row's own state, and boot settles every row by
 * the old rule, including rows this process is still carrying out. No production host can boot
 * that way. A row with no effect (written by an earlier version) has no lease anybody can hold, so
 * boot settles it by the old rule on a host with the seat too, and holds the waiting ones.
 *
 * @module services/rooms/handoff/outbox/outbox-leases
 */

/** The outbox kinds whose rows live in the room outbox tables. */
export type OutboxKind = 'deliver_room_handoff' | 'report_to_parent';

/** The run record's lease on room outbox rows, by kind and row id. */
export interface OutboxLeases {
  /**
   * The row's effect: `open` (pending or leased: the worker's), `ended` (terminal: nothing will
   * carry the row out any more), or `undefined` when it has none. A row without one was written
   * before the lease existed (or by a unit test's host), so no boot can hold it.
   */
  effectOf(kind: OutboxKind, rowId: string): 'open' | 'ended' | undefined;
  /**
   * Save the row's effect, held by this boot. Called inside the row's own insert transaction; a
   * second call for one row changes nothing.
   *
   * @param notAfter - Epoch ms: past it, a waiting row ends as expired.
   */
  hold(kind: OutboxKind, rowId: string, notAfter: number): void;
  /** Whether this boot holds the row's effect. */
  holds(kind: OutboxKind, rowId: string): boolean;
  /** The row is claimed: from here its effect runs at most once. False when this boot does not hold it. */
  claim(kind: OutboxKind, rowId: string): boolean;
  /** The row reached its end: its effect is done. In the row's own transaction. */
  settle(kind: OutboxKind, rowId: string): void;
  /**
   * Hand the row's effect to the worker, due at `at`: a report's next look, a retry, or a waiting
   * row let go at shutdown. False when this boot does not hold it.
   */
  later(kind: OutboxKind, rowId: string, at: number): boolean;
  /**
   * Shutdown: hand every waiting row of this kind this boot holds to the worker, due now, so the
   * next boot takes them at once instead of after their lease lapses. A claimed row's effect is
   * `once` and stays held (§6.2, rule 2).
   */
  letGo(kind: OutboxKind): void;
}

let current: OutboxLeases | undefined;

/**
 * Register (or clear) the run record's leases. Called by startup once the record is installed;
 * `undefined` clears it (test isolation).
 *
 * @param next - The leases, or `undefined`.
 */
export function setOutboxLeases(next: OutboxLeases | undefined): void {
  current = next;
}

/** The registered leases, or `undefined` on a host without the run record. */
export function outboxLeases(): OutboxLeases | undefined {
  return current;
}

/**
 * Whether this boot may write the row: it holds the row's effect, or (unit tests only) no lease
 * is registered.
 *
 * @param kind - The row's kind.
 * @param rowId - The row.
 */
export function heldHere(kind: OutboxKind, rowId: string): boolean {
  return current?.holds(kind, rowId) ?? true;
}

/**
 * The row's effect is done, when the row has one. In the row's own transaction.
 *
 * @param kind - The row's kind.
 * @param rowId - The row.
 */
export function settleLease(kind: OutboxKind, rowId: string): void {
  current?.settle(kind, rowId);
}
