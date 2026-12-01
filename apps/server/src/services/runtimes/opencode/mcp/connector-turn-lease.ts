/**
 * Abortable FIFO leases for OpenCode turns that reconcile connector state.
 *
 * OpenCode stores one MCP registration per directory. A connector bearer is
 * bound to one DorkOS session, so no other turn in the same directory may
 * reconcile that shared registration while either turn is live. This manager
 * serializes only equal canonical directory keys; unrelated directories remain
 * parallel.
 *
 * @module services/runtimes/opencode/mcp/connector-turn-lease
 */

/** One acquired directory turn lease. Release is safe to call more than once. */
export interface ConnectorTurnLease {
  /** Release the directory for the next queued turn. */
  release(): void;
}

interface Waiter {
  readonly signal: AbortSignal;
  readonly resolve: (lease: ConnectorTurnLease) => void;
  readonly reject: (error: Error) => void;
  readonly onAbort: () => void;
  readonly shared: boolean;
  granted: boolean;
}

interface DirectoryQueue {
  readonly active: Set<Waiter>;
  readonly waiting: Waiter[];
}

/** Create the standard cancellation error used by abortable platform APIs. */
function abortError(): Error {
  const error = new Error('Connector turn lease acquisition was cancelled.');
  error.name = 'AbortError';
  return error;
}

/**
 * Serializes MCP reconciliation and turn execution by canonical directory.
 */
export class ConnectorTurnLeaseManager {
  private readonly queues = new Map<string, DirectoryQueue>();

  /**
   * Acquire a directory lease in FIFO order.
   *
   * A cancelled waiter is removed without consuming the next grant. Aborting an
   * already acquired lease does not release it automatically; the turn's
   * `finally` owns cleanup so revocation can complete before handoff.
   *
   * @param canonicalCwd - Directory identity returned by the OpenCode sidecar.
   * @param signal - Turn cancellation signal.
   * @returns The acquired lease.
   */
  acquire(canonicalCwd: string, signal: AbortSignal, shared = false): Promise<ConnectorTurnLease> {
    if (signal.aborted) return Promise.reject(abortError());

    return new Promise<ConnectorTurnLease>((resolve, reject) => {
      const queue = this.queues.get(canonicalCwd) ?? { active: new Set<Waiter>(), waiting: [] };
      this.queues.set(canonicalCwd, queue);

      const waiter: Waiter = {
        signal,
        shared,
        resolve,
        reject,
        granted: false,
        onAbort: () => {
          if (waiter.granted) return;
          const index = queue.waiting.indexOf(waiter);
          if (index >= 0) queue.waiting.splice(index, 1);
          signal.removeEventListener('abort', waiter.onAbort);
          reject(abortError());
          this.drain(canonicalCwd, queue);
        },
      };

      signal.addEventListener('abort', waiter.onAbort, { once: true });
      queue.waiting.push(waiter);
      this.drain(canonicalCwd, queue);
    });
  }

  private grant(canonicalCwd: string, queue: DirectoryQueue, waiter: Waiter): void {
    waiter.granted = true;
    queue.active.add(waiter);
    waiter.signal.removeEventListener('abort', waiter.onAbort);

    let released = false;
    waiter.resolve({
      release: () => {
        if (released) return;
        released = true;
        queue.active.delete(waiter);
        this.drain(canonicalCwd, queue);
      },
    });
  }

  private drain(canonicalCwd: string, queue: DirectoryQueue): void {
    // Ordinary turns may overlap when no connector is installed. A writer waits
    // for all readers, and later readers cannot pass that waiting writer.
    while (queue.waiting.length) {
      const next = queue.waiting[0]!;
      if (queue.active.size && (!next.shared || [...queue.active].some((owner) => !owner.shared)))
        return;
      queue.waiting.shift();
      this.grant(canonicalCwd, queue, next);
    }
    if (!queue.active.size) this.queues.delete(canonicalCwd);
  }
}
