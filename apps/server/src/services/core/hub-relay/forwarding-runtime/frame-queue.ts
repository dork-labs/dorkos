/**
 * Stream frames as they arrive, read one at a time by a forwarding runtime's
 * async iterator (step W8): frames wait here until read, and the stream's end
 * is read after every frame that came before it.
 *
 * @module services/core/hub-relay/forwarding-runtime/frame-queue
 */
import type { RelayError } from '@dorkos/shared/session-relay';
import type { RelayStreamFrame } from '../connection-types.js';

/** What the next read gives: a frame, or the end and why. */
export type QueuedFrame =
  { kind: 'frame'; frame: RelayStreamFrame } | { kind: 'end'; error?: RelayError };

/** One stream's frames, in arrival order. */
export class FrameQueue {
  private readonly items: QueuedFrame[] = [];
  private ended = false;
  private waiter: ((item: QueuedFrame) => void) | null = null;

  /**
   * A frame arrived.
   *
   * @param frame - The frame.
   */
  push(frame: RelayStreamFrame): void {
    if (!this.ended) this.offer({ kind: 'frame', frame });
  }

  /**
   * The stream ended; only the first end counts.
   *
   * @param error - Why, when it was refused or failed.
   */
  end(error?: RelayError): void {
    if (this.ended) return;
    this.ended = true;
    this.offer(error ? { kind: 'end', error } : { kind: 'end' });
  }

  /** The next frame or the end, in order. */
  next(): Promise<QueuedFrame> {
    const item = this.items.shift();
    if (item) return Promise.resolve(item);
    return new Promise((resolve) => (this.waiter = resolve));
  }

  private offer(item: QueuedFrame): void {
    const waiter = this.waiter;
    this.waiter = null;
    if (waiter) waiter(item);
    else this.items.push(item);
  }
}
