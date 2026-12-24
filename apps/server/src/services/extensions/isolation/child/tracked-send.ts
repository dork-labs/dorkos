/**
 * The child's small IPC helpers, bundled with `proxy-ctx.ts` (no server-only
 * imports).
 *
 * Sending to the host while knowing when everything sent has been written
 * (DOR-2686). The child must not exit while its last messages are still
 * queued: on Windows the IPC pipe is asynchronous, so `process.exit` right
 * after `process.send` can drop what a stopping extension's cleanup just
 * sent. Every send is counted until Node calls its callback (written, or
 * failed), and {@link TrackedSend.whenDrained} resolves once none is left.
 *
 * Also the child half of a `reverse` ctx member that holds one handler, where
 * a second call replaces the first, as in-process: `inbox.onAction` and
 * `connections.onEvent` ({@link replacingHandler}).
 *
 * @module services/extensions/isolation/child/tracked-send
 */

/** `process.send`'s shape, as far as this needs it. */
export type RawSend = (message: unknown, callback: (err: Error | null) => void) => unknown;

/** A counted sender. */
export interface TrackedSend {
  /**
   * Send one message. Throws (synchronously) when it cannot be serialized.
   *
   * @param onWritten - Called once Node has written it (or failed to), so a
   *   caller can apply backpressure to the channel.
   */
  send(message: unknown, onWritten?: () => void): void;
  /** Resolves once every message sent so far has been written or has failed. */
  whenDrained(): Promise<void>;
}

/**
 * Wrap a raw sender with a count of messages not yet written.
 *
 * @param raw - `process.send`, bound.
 */
export function createTrackedSend(raw: RawSend): TrackedSend {
  let inFlight = 0;
  const waiters: (() => void)[] = [];
  const settle = () => {
    inFlight = Math.max(0, inFlight - 1);
    if (inFlight === 0) for (const waiter of waiters.splice(0)) waiter();
  };
  return {
    send(message, onWritten) {
      inFlight++;
      try {
        raw(message, () => {
          settle();
          onWritten?.();
        });
      } catch (err) {
        settle();
        throw err;
      }
    },
    whenDrained() {
      if (inFlight === 0) return Promise.resolve();
      return new Promise((resolve) => waiters.push(resolve));
    },
  };
}

/** A reverse handler as the proxy holds it. */
interface ExposedHandler {
  resolve(method: string, signal: AbortSignal): ((...args: unknown[]) => unknown) | undefined;
}

/** Exposes a function under a fresh id; the returned function carries that id. */
type Expose = (path: string, exposed: ExposedHandler) => () => void;

/**
 * The proxy's binder for one replacing reverse member.
 *
 * @param path - The member's dotted path, e.g. `connections.onEvent`.
 * @param method - The method name the host calls it by in `rcall`.
 * @param expose - The proxy's `expose`.
 * @param exposes - The proxy's table of exposed handlers, to forget the replaced one.
 */
export function replacingHandler(
  path: string,
  method: string,
  expose: Expose,
  exposes: { delete(id: number): boolean }
): () => (handler: unknown) => () => void {
  let currentId: number | null = null;
  return () => (handler: unknown) => {
    if (typeof handler !== 'function') throw new TypeError(`${path} needs a handler function.`);
    if (currentId !== null) exposes.delete(currentId);
    const unregister = expose(path, {
      resolve: (called) =>
        called === method ? (handler as (...args: unknown[]) => unknown) : undefined,
    });
    currentId = (unregister as { exposeId?: number }).exposeId ?? null;
    return unregister;
  };
}
