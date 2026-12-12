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

/**
 * Most frames one stream holds unread. Past it the stream ends with
 * {@link STREAM_BACKLOGGED}, as the computer ends one its home stopped
 * reading: the window reopens it from its cursor.
 *
 * @internal Exported for testing.
 */
export const FRAME_QUEUE_MAX = 4_096;

/**
 * Most bytes of frames one stream holds unread, as their JSON measures; past it, the same end.
 *
 * @internal Exported for testing.
 */
export const FRAME_QUEUE_MAX_BYTES = 64 * 1024 * 1024;

/**
 * A stream whose reader fell too far behind.
 *
 * @internal Exported for testing.
 */
export const STREAM_BACKLOGGED: RelayError = {
  status: 429,
  code: 'stream_backlogged',
  message: 'This chat fell behind. Reopen it to catch up.',
};

/**
 * One stream's frames, in arrival order, at most {@link FRAME_QUEUE_MAX} and
 * {@link FRAME_QUEUE_MAX_BYTES} unread.
 */
export class FrameQueue {
  private readonly items: { item: QueuedFrame; bytes: number }[] = [];
  private bytes = 0;
  private ended = false;
  private waiter: ((item: QueuedFrame) => void) | null = null;

  /**
   * A frame arrived.
   *
   * @param frame - The frame.
   */
  push(frame: RelayStreamFrame): void {
    if (this.ended) return;
    const bytes = Buffer.byteLength(JSON.stringify(frame), 'utf8');
    if (this.items.length >= FRAME_QUEUE_MAX || this.bytes + bytes > FRAME_QUEUE_MAX_BYTES) {
      return this.end(STREAM_BACKLOGGED);
    }
    this.offer({ kind: 'frame', frame }, bytes);
  }

  /**
   * The stream ended; only the first end counts.
   *
   * @param error - Why, when it was refused or failed.
   */
  end(error?: RelayError): void {
    if (this.ended) return;
    this.ended = true;
    this.offer(error ? { kind: 'end', error } : { kind: 'end' }, 0);
  }

  /** The next frame or the end, in order. */
  next(): Promise<QueuedFrame> {
    const held = this.items.shift();
    if (held) {
      this.bytes -= held.bytes;
      return Promise.resolve(held.item);
    }
    return new Promise((resolve) => (this.waiter = resolve));
  }

  private offer(item: QueuedFrame, bytes: number): void {
    const waiter = this.waiter;
    this.waiter = null;
    if (waiter) return waiter(item);
    this.items.push({ item, bytes });
    this.bytes += bytes;
  }
}
