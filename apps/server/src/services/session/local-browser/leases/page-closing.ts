import { responseDeadline, CLOSE_RESPONSE_TIMEOUT_MS, closingError } from '../lifecycle.js';
import { LocalBrowserError } from '../errors.js';

/** A timeout never releases a physical close; failures retain the reservation until restart. */
export class BrowserPageClosing {
  private pending?: Promise<void>;
  private failed = false;
  private completed?: Promise<void>;

  get active(): boolean {
    return !!this.pending;
  }

  /** An opaque receipt is true only for this exact close settling successfully. */
  capture(): (() => boolean) | undefined {
    const pending = this.pending;
    return pending ? () => !this.failed && this.completed === pending : undefined;
  }

  /** True while a close is pending and has not failed: waiting longer on it may still succeed. */
  get stillClosing(): boolean {
    return !!this.pending && !this.failed;
  }

  /**
   * Wait longer on the SAME pending close: no second close, and nothing is released. Throws the
   * closing error when the close fails or `timeout` runs out, and `cancelled` when `signal` aborts.
   *
   * @param timeout - How long to wait, in milliseconds.
   * @param signal - Aborts the wait (never the close) when the waiter no longer needs it.
   */
  async settle(timeout: number, signal?: AbortSignal): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    if (signal?.aborted) throw cancelled();
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(cancelled());
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    try {
      await responseDeadline(Promise.race([pending, aborted]), timeout, () =>
        closingError(this.failed)
      ).catch((error: unknown) => {
        throw error instanceof LocalBrowserError && error.code === 'cancelled'
          ? error
          : closingError(this.failed);
      });
    } finally {
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  }

  /** New work cannot pass a close that is pending or failed. */
  assertAvailable(): void {
    if (this.pending) throw closingError(this.failed);
  }

  /** Fence synchronously, then keep one teardown promise through every bounded response. */
  async run(fence: () => void, release: () => Promise<void>): Promise<void> {
    if (!this.pending) {
      fence();
      const pending = Promise.resolve().then(release);
      this.pending = pending;
      void pending
        .then(() => {
          if (this.pending === pending) {
            this.completed = pending;
            this.pending = undefined;
          }
        })
        .catch(() => {
          this.failed = true;
        });
    }
    await responseDeadline(this.pending, CLOSE_RESPONSE_TIMEOUT_MS, () =>
      closingError(this.failed)
    ).catch(() => {
      throw closingError(this.failed);
    });
  }
}

function cancelled(): LocalBrowserError {
  return new LocalBrowserError('cancelled', 'The browser handoff was cancelled.');
}
