/** Transient, bounded completion of one admitted cold project read; never a session store. */
import type { Session } from '@dorkos/shared/types';

/**
 * A first native project read initializes the project AFTER the sidecar is ready.
 * The sealed unprimed Linux witness took 73.4s. Bound recovery to two minutes;
 * the public list still returns within its separate two-second aggregate budget,
 * and the manager retains its existing fifteen-second readiness allowance.
 */
const COLD_READ_MS = 120_000;

/** Coalesce concurrent cold reads, retire failures, and fence late completion after the bound. */
export class OpenCodeColdSessionLists {
  private readonly pending = new Map<string, Promise<Session[]>>();

  /** A public list may join this exact project's already-owned read, including while boot finishes. */
  current(project: string): Promise<Session[]> | undefined {
    return this.pending.get(project);
  }

  /** Run one native read and publish its successful result once, before returning the rows. */
  read(
    project: string,
    read: (signal: AbortSignal) => Promise<Session[]>,
    publish?: (rows: Session[]) => void
  ): Promise<Session[]> {
    const existing = this.pending.get(project);
    if (existing) return existing;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('OpenCode took too long to list chats.'));
      }, COLD_READ_MS);
    });
    const owned = Promise.race([Promise.resolve().then(() => read(controller.signal)), expired])
      .then((rows) => {
        publish?.(rows);
        return rows;
      })
      .finally(() => {
        clearTimeout(timer);
        if (this.pending.get(project) === owned) this.pending.delete(project);
      });
    this.pending.set(project, owned);
    return owned;
  }
}
