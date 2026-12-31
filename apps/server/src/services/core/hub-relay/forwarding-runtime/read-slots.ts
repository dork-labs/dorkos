/**
 * The places reads take against one computer (spec `space-computer-contract`
 * §6.2, step W8): at most {@link REMOTE_MAX_OPEN_READS} open, at most
 * {@link REMOTE_MAX_WAITING_READS} waiting in order, and a read past that
 * refused with `reads_busy` at once. A place is freed when its read ends,
 * however it ends; {@link ReadSlots.failWaiting} fails every waiting read at
 * once, so nothing waits on a computer that went away.
 *
 * @module services/core/hub-relay/forwarding-runtime/read-slots
 */
import type { RelayError } from '@dorkos/shared/session-relay';
import {
  READS_BUSY,
  REMOTE_MAX_OPEN_READS,
  REMOTE_MAX_WAITING_READS,
} from '@dorkos/shared/wire/reads';
import type { RemoteRuntimeError } from '../../../../lib/computer/remote-runtime-error.js';
import { readFailed } from './remote-errors.js';

/** A place: give it back exactly once, when the read ends. */
export type ReadSlot = () => void;

interface Waiting {
  grant: (slot: ReadSlot) => void;
  fail: (error: RemoteRuntimeError) => void;
}

/** One computer's read places. */
export class ReadSlots {
  private open = 0;
  private readonly waiting: Waiting[] = [];

  /** How many reads are open now. */
  get openCount(): number {
    return this.open;
  }

  /** How many reads wait for a place now. */
  get waitingCount(): number {
    return this.waiting.length;
  }

  /**
   * Take a place: at once when one is free, in order when not, refused when
   * the line is full.
   *
   * @returns The place, to give back when the read ends.
   * @throws {RemoteRuntimeError} carrying `reads_busy` when the line is full,
   *   or the error {@link failWaiting} was given.
   */
  take(): Promise<ReadSlot> {
    if (this.open < REMOTE_MAX_OPEN_READS) return Promise.resolve(this.grant());
    if (this.waiting.length >= REMOTE_MAX_WAITING_READS)
      return Promise.reject(readFailed(READS_BUSY));
    return new Promise((grant, fail) => this.waiting.push({ grant, fail }));
  }

  /**
   * Fail every waiting read with `error`. Open reads keep their places until
   * they end.
   *
   * @param error - What each waiting read fails with.
   */
  failWaiting(error: RelayError): void {
    for (const waiting of this.waiting.splice(0)) waiting.fail(readFailed(error));
  }

  private grant(): ReadSlot {
    this.open += 1;
    let given = false;
    return () => {
      if (given) return;
      given = true;
      this.open -= 1;
      const next = this.waiting.shift();
      if (next) next.grant(this.grant());
    };
  }
}
