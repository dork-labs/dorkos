/**
 * One handoff's preparation, cancellable while it waits on the agent window's close (DOR-4820).
 * Two things cancel it: the asking tool call's own signal (its turn ended or was stopped), and a
 * person's Disconnect or Take over, because the person's action wins over the handoff.
 */
export class HandoffPreparation {
  private current?: { cancel: AbortController; done: Promise<unknown> };

  /**
   * Run one preparation with a signal that either source can abort.
   *
   * @param signal - The asking tool call's signal, when it has one.
   * @param work - The preparation; it passes the signal to every wait it may cancel.
   */
  async run<T>(
    signal: AbortSignal | undefined,
    work: (signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    const cancel = new AbortController();
    const stop = () => cancel.abort();
    if (signal?.aborted) stop();
    signal?.addEventListener('abort', stop, { once: true });
    const done = work(cancel.signal);
    this.current = { cancel, done };
    try {
      return await done;
    } finally {
      if (this.current?.done === done) this.current = undefined;
      signal?.removeEventListener('abort', stop);
    }
  }

  /** Cancel the preparation in flight, if any, and wait until it has finished failing. */
  async cancel(): Promise<void> {
    const current = this.current;
    if (!current) return;
    current.cancel.abort();
    await current.done.catch(() => undefined);
  }
}
