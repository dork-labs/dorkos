/**
 * The home's count of each agent computer's calls, across all its connections
 * (spec `space-computer-contract` §4.8 and §5.3, steps W7 and W12).
 *
 * - **The in-flight cap is per computer.** A capped call
 *   (`AGENT_COMPUTER_CAPPED_CALLS`) holds its place from the moment it is
 *   admitted until the home has finished it, whichever connection it came on.
 *   A connection that ends does not end its calls, so a computer that drops
 *   and redials cannot start a seventeenth.
 * - **A call is keyed by the boot that made it and its id** (W12). A repeat of
 *   a running `tools.call` from the same boot joins it: it holds no second
 *   place, runs nothing, and gets the same answer. A computer that reports no
 *   boot is keyed by the id alone, and a repeat of its call is refused.
 * - **A call is given up only by its own boot.** A `cancel` reaches a call
 *   only from the connection it came on, or another of the same boot.
 * - **A later boot ends an earlier one's calls** (W12): the moment a new boot
 *   of the computer is promoted, or the computer is unlinked, its other calls'
 *   signals abort with {@link CallAbandoned}. An ended call can no longer be
 *   joined or cancelled, but a capped one keeps its place under the cap until
 *   its work has settled, so redialling with a new boot never runs more.
 * - **At most {@link AGENT_COMPUTER_MAX_HELD_CALLS} wait on a person** (W12).
 *   A call takes a held place when it would wait, and keeps it until it ends.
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
import { AGENT_COMPUTER_MAX_HELD_CALLS } from '@dorkos/shared/wire/tools';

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

/** Why a call's signal aborted when a later boot, or an unlink, ended it. */
export class CallAbandoned extends Error {
  constructor() {
    super('A later boot of the computer, or its unlinking, ended this call.');
    this.name = 'CallAbandoned';
  }
}

interface RunningCall {
  /** The connection the call came on. */
  readonly from: object;
  /** The boot that connection named; `null` for a computer that reports none. */
  readonly bootId: string | null;
  /** Whether it holds a place under the cap. */
  readonly capped: boolean;
  /** Its op: only a `tools.call` is joined. */
  readonly op: string;
  readonly abort: AbortController;
  /** Ended by a later boot or an unlink; its work may still be settling. */
  ended: boolean;
  /** Its work's answer, once the work started: what a repeat joins. */
  answer?: Promise<unknown>;
  /** Whether it holds one of the computer's held places. */
  held: boolean;
}

/** One admitted call's place, as its work holds it. */
interface CallPlace {
  /** Aborts on `cancel`, on a later boot, and on an unlink. */
  readonly signal: AbortSignal;
  /**
   * Its work's answer, which a repeat of the same call joins.
   *
   * @param answer - The answer to come.
   */
  answering(answer: Promise<unknown>): void;
  /** Take one of the computer's held places: `false` when all of them are taken. */
  hold(): boolean;
  /** The work ended, answered or not: its place is free. */
  finish(): void;
}

/** Whether a call of `op` holds a place under the cap. */
export const isCappedCall = (op: string): boolean => AGENT_COMPUTER_CAPPED_CALLS.includes(op);

/** A call's key: its boot and its id. A `null` boot never matches a real one. */
const keyOf = (bootId: string | null, callId: string): string => `${bootId ?? ''}\u0000${callId}`;

interface OneComputer {
  readonly running: Map<string, RunningCall>;
  /** When each protocol refusal in the window was drawn. */
  refusedAt: number[];
  /** The last admit step queued; the next one starts after it. */
  admitting: Promise<void>;
  /** Capped calls ended by a later boot or an unlink whose work has not settled yet. */
  draining: number;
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
    const computer = this.of(computerId);
    let capped = computer.draining;
    for (const call of computer.running.values()) if (call.capped) capped += 1;
    return capped >= AGENT_COMPUTER_MAX_INFLIGHT_CALLS;
  }

  /**
   * The answer a repeat of a running call joins, or `undefined` when there is none to join: no
   * such call of that boot, its work not started, or a computer that reports no boot.
   *
   * @param computerId - The computer.
   * @param bootId - The boot the repeat's connection named.
   * @param callId - The call's id.
   */
  joining(computerId: string, bootId: string | null, callId: string): Promise<unknown> | undefined {
    if (bootId === null) return undefined;
    const call = this.computers.get(computerId)?.running.get(keyOf(bootId, callId));
    return call?.op === 'tools.call' ? call.answer : undefined;
  }

  /**
   * Start one admitted call, or `null` when a call with that key is still running.
   *
   * @param computerId - The computer it came from.
   * @param callId - The call's id.
   * @param from - The connection it came on, and the boot that connection named.
   * @param op - The call's op, which says whether it holds a place under the cap.
   */
  start(
    computerId: string,
    callId: string,
    from: { readonly end: object; readonly bootId: string | null },
    op: string
  ): CallPlace | null {
    const computer = this.of(computerId);
    const key = keyOf(from.bootId, callId);
    if (computer.running.has(key)) return null;
    const call: RunningCall = {
      from: from.end,
      bootId: from.bootId,
      capped: isCappedCall(op),
      op,
      abort: new AbortController(),
      ended: false,
      held: false,
    };
    computer.running.set(key, call);
    return {
      signal: call.abort.signal,
      answering: (answer) => {
        call.answer = answer;
      },
      hold: () => {
        if (call.held) return true;
        let held = 0;
        for (const one of computer.running.values()) if (one.held) held += 1;
        if (held >= AGENT_COMPUTER_MAX_HELD_CALLS) return false;
        call.held = true;
        return true;
      },
      // Only this call's own entry: a later call under the same key is not touched.
      finish: () => {
        if (computer.running.get(key) === call) computer.running.delete(key);
        else if (call.ended && call.capped) computer.draining -= 1;
      },
    };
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
    const call = this.computers.get(computerId)?.running.get(keyOf(from.bootId, callId));
    if (!call) return;
    const sameBoot = call.bootId !== null && call.bootId === from.bootId;
    if (call.from === from.end || sameBoot) call.abort.abort();
  }

  /**
   * A new boot of the computer was promoted: every call an earlier boot made ends now, and its
   * place is free. A computer that reports no boot is left alone.
   *
   * @param computerId - The computer.
   * @param bootId - The boot now live.
   */
  endEarlierBoots(computerId: string, bootId: string): void {
    this.end(computerId, (call) => call.bootId !== null && call.bootId !== bootId);
  }

  /**
   * The computer was unlinked or its connections were all closed by the home: every call it
   * has running ends now, and its place is free.
   *
   * @param computerId - The computer.
   */
  endAll(computerId: string): void {
    this.end(computerId, () => true);
  }

  /**
   * How many of the computer's calls are still running that came on another
   * connection than `from`: the room a computer that redialled must leave.
   *
   * @param computerId - The computer.
   * @param from - The connection asking.
   */
  earlier(computerId: string, from: object): number {
    const computer = this.computers.get(computerId);
    let count = computer?.draining ?? 0;
    for (const call of computer?.running.values() ?? []) {
      if (call.capped && call.from !== from) count += 1;
    }
    return count;
  }

  /** Abort each running call `which` names; a capped one drains under the cap until it settles. */
  private end(computerId: string, which: (call: RunningCall) => boolean): void {
    const computer = this.computers.get(computerId);
    if (!computer) return;
    for (const [key, call] of [...computer.running]) {
      if (!which(call)) continue;
      computer.running.delete(key);
      call.ended = true;
      if (call.capped) computer.draining += 1;
      call.abort.abort(new CallAbandoned());
    }
  }

  private of(computerId: string): OneComputer {
    let computer = this.computers.get(computerId);
    if (!computer) {
      computer = { running: new Map(), refusedAt: [], admitting: Promise.resolve(), draining: 0 };
      this.computers.set(computerId, computer);
    }
    return computer;
  }
}
