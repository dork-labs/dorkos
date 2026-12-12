/**
 * The home's count of each agent computer's calls, across all its connections
 * (spec `space-computer-contract` §4.8, step W7, DOR-5288).
 *
 * - **The in-flight cap is per computer.** A capped call
 *   (`AGENT_COMPUTER_CAPPED_CALLS`) holds its place from the moment it is
 *   admitted until the home has finished it, whichever connection it came on.
 *   A connection that ends does not end its calls, so a computer that drops
 *   and redials cannot start a seventeenth.
 * - **A call is given up only by its own boot.** A `cancel` reaches a call
 *   only from the connection it came on, or another of the same boot.
 * - **Calls are admitted in the order they arrived.** Each call's admit step
 *   (the agreed set, the cap, and the policy checks of later steps) finishes
 *   before the next call's begins. The work itself, a call held for a person
 *   included, runs outside that order, so it never holds up what comes after.
 * - **Refusals are counted per computer**, so reconnecting does not reset the
 *   count. Only protocol refusals count: a call outside the agreed set, one
 *   that cannot be read, one past the cap. A refusal by policy never does.
 *
 * @module services/core/hub-relay/computer-status/computer-calls
 */
import {
  AGENT_COMPUTER_CAPPED_CALLS,
  AGENT_COMPUTER_MAX_INFLIGHT_CALLS,
} from '@dorkos/shared/wire/limits';

/**
 * Most protocol refusals one computer may draw in one window before its connection closes.
 *
 * @internal Exported for testing.
 */
export const HOME_MAX_REFUSALS = 32;

/**
 * The window {@link HOME_MAX_REFUSALS} is counted over.
 *
 * @internal Exported for testing.
 */
export const HOME_REFUSAL_WINDOW_MS = 60_000;

interface RunningCall {
  /** The connection the call came on. */
  readonly from: object;
  /** The boot that connection named; `null` for a computer that reports none. */
  readonly bootId: string | null;
  /** Whether it holds a place under the cap. */
  readonly capped: boolean;
  readonly abort: AbortController;
}

/** Whether a call of `op` holds a place under the cap. */
export const isCappedCall = (op: string): boolean => AGENT_COMPUTER_CAPPED_CALLS.includes(op);

interface OneComputer {
  readonly running: Map<string, RunningCall>;
  /** When each protocol refusal in the window was drawn. */
  refusedAt: number[];
  /** The last admit step queued; the next one starts after it. */
  admitting: Promise<void>;
}

/** Every agent computer's calls, as this home holds them. */
export class ComputerCalls {
  private readonly computers = new Map<string, OneComputer>();

  /**
   * Hold the clock refusals are counted on.
   *
   * @param now - A steady clock, in milliseconds.
   */
  constructor(private readonly now: () => number) {}

  /**
   * Run one call's admit step after every admit step that arrived before it.
   * A step that throws is the caller's to handle; the next step runs anyway.
   *
   * @param computerId - The computer the call came from.
   * @param step - The admit step.
   */
  admit(computerId: string, step: () => Promise<void> | void): Promise<void> {
    const computer = this.of(computerId);
    const run = computer.admitting.then(step);
    computer.admitting = run.catch(() => undefined);
    return run;
  }

  /**
   * Count one protocol refusal.
   *
   * @param computerId - The computer refused.
   * @returns Whether the computer has now drawn more than {@link HOME_MAX_REFUSALS} in the window.
   */
  refused(computerId: string): boolean {
    const computer = this.of(computerId);
    const now = this.now();
    computer.refusedAt = computer.refusedAt.filter((at) => now - at < HOME_REFUSAL_WINDOW_MS);
    computer.refusedAt.push(now);
    return computer.refusedAt.length > HOME_MAX_REFUSALS;
  }

  /**
   * Whether the computer already has {@link AGENT_COMPUTER_MAX_INFLIGHT_CALLS} calls in flight.
   *
   * @param computerId - The computer.
   */
  full(computerId: string): boolean {
    let capped = 0;
    for (const call of this.of(computerId).running.values()) if (call.capped) capped += 1;
    return capped >= AGENT_COMPUTER_MAX_INFLIGHT_CALLS;
  }

  /**
   * Start one admitted call, or `null` when a call with that id is still running.
   *
   * @param computerId - The computer it came from.
   * @param callId - The call's id.
   * @param from - The connection it came on, and the boot that connection named.
   * @param op - The call's op, which says whether it holds a place under the cap.
   * @returns The signal its `cancel` aborts.
   */
  start(
    computerId: string,
    callId: string,
    from: { readonly end: object; readonly bootId: string | null },
    op: string
  ): AbortSignal | null {
    const running = this.of(computerId).running;
    if (running.has(callId)) return null;
    const abort = new AbortController();
    running.set(callId, { from: from.end, bootId: from.bootId, capped: isCappedCall(op), abort });
    return abort.signal;
  }

  /**
   * A call's work ended, answered or not: its place is free.
   *
   * @param computerId - The computer it came from.
   * @param callId - The call's id.
   */
  finish(computerId: string, callId: string): void {
    this.computers.get(computerId)?.running.delete(callId);
  }

  /**
   * Abort a running call's signal. Its work still ends and is answered. An id
   * that is not running is ignored.
   *
   * @param computerId - The computer that gave it up.
   * @param callId - The call's id.
   * @param from - The connection that sent the `cancel`, and the boot it named.
   */
  cancel(
    computerId: string,
    callId: string,
    from: { readonly end: object; readonly bootId: string | null }
  ): void {
    const call = this.computers.get(computerId)?.running.get(callId);
    if (!call) return;
    const sameBoot = call.bootId !== null && call.bootId === from.bootId;
    if (call.from === from.end || sameBoot) call.abort.abort();
  }

  /**
   * How many of the computer's calls are still running that came on another
   * connection than `from`: the room a computer that redialled must leave.
   *
   * @param computerId - The computer.
   * @param from - The connection asking.
   */
  earlier(computerId: string, from: object): number {
    let count = 0;
    for (const call of this.computers.get(computerId)?.running.values() ?? []) {
      if (call.capped && call.from !== from) count += 1;
    }
    return count;
  }

  private of(computerId: string): OneComputer {
    let computer = this.computers.get(computerId);
    if (!computer) {
      computer = { running: new Map(), refusedAt: [], admitting: Promise.resolve() };
      this.computers.set(computerId, computer);
    }
    return computer;
  }
}
