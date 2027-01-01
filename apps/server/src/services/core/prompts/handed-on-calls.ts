/**
 * Calls a runtime's own gate showed no card for, because DorkOS's gate decides them. If the answer
 * changes before DorkOS's gate is asked, nobody has been asked yet, so that gate must ask. Memory
 * only, kept per turn.
 *
 * @module services/core/prompts/handed-on-calls
 */
import { turnKeyOf } from './turn-facts.js';

/** How many turns are kept, oldest dropped first. */
const MEMORY = 10_000;

/** The calls handed on for one reason, by turn. */
export class HandedOnCalls {
  /** Turn → the binding digests handed on, and how many of each have not been decided yet. */
  private readonly turns = new Map<string, Map<string, number>>();

  /**
   * Note a call handed on.
   *
   * @param digest - The call's binding digest.
   * @param chat - The chat the call runs in.
   */
  note(digest: string, chat: string | undefined): void {
    const turn = chat === undefined ? undefined : turnKeyOf(chat);
    if (turn === undefined) return;
    const waiting = this.turns.get(turn) ?? new Map<string, number>();
    this.turns.set(turn, waiting.set(digest, (waiting.get(digest) ?? 0) + 1));
    if (this.turns.size > MEMORY) this.turns.delete(this.turns.keys().next().value!);
  }

  /**
   * Whether a call of this turn was handed on and not decided yet. Any one counts, not only this
   * call's own binding, so a call whose binding changed on the way still asks.
   *
   * @param chat - The chat the call runs in.
   */
  any(chat: string | undefined): boolean {
    const turn = chat === undefined ? undefined : turnKeyOf(chat);
    return turn !== undefined && (this.turns.get(turn)?.size ?? 0) > 0;
  }

  /**
   * Drop a call DorkOS's gate has decided. Only its own note goes: dropping another call's instead
   * would let that one run unasked.
   *
   * @param digest - The call's binding digest.
   * @param chat - The chat the call runs in.
   */
  settle(digest: string, chat: string | undefined): void {
    const turn = chat === undefined ? undefined : turnKeyOf(chat);
    const waiting = turn === undefined ? undefined : this.turns.get(turn);
    const count = waiting?.get(digest);
    if (turn === undefined || !waiting || count === undefined) return;
    if (count > 1) waiting.set(digest, count - 1);
    else waiting.delete(digest);
    if (waiting.size === 0) this.turns.delete(turn);
  }

  /** Forget every call, as a restart does. */
  clear(): void {
    this.turns.clear();
  }
}
