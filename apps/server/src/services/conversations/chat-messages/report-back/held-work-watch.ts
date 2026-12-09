/**
 * After a spin-off's report said "still working" (`chat-report-back.ts`, past
 * `DEFER_MAX_MS`), the chat keeps watching the work it held. Normally the
 * turn that finishes the work reports. But work can end with no turn after
 * it: a delivery the process owed can expire, and a process can be reclaimed
 * with its shell inside it. Then nothing starts the chat again, and its parent
 * never hears more. So every {@link HELD_RECHECK_MS} the chat is looked at:
 *
 * - a later turn ended: it reports, and the watch ends ({@link HeldWorkWatch.forget});
 * - a turn is open, or the work is still held: look again later;
 * - the work is gone and no turn ran: wake the chat once, and the watch ends;
 * - {@link HELD_WATCH_MAX_MS} passed: the ceiling a process may hold work for
 *   has passed too, and the watch ends with no wake.
 *
 * In memory, on purpose: a restart stops the work, and the next boot wakes the
 * chat itself from the background-work record (`runs/recovery/lost-work.ts`).
 *
 * @module services/conversations/chat-messages/report-back/held-work-watch
 */
import { logError, logger } from '../../../../lib/logger.js';
import type { ChatReportBackDeps } from '../chat-report-back.js';
import { isBusy } from './report-chat-state.js';

/** How often a chat that reported "still working" looks at its work again. */
export const HELD_RECHECK_MS = 15 * 60_000;

/** How long it watches before it stops: the four-hour ceiling on held work. */
export const HELD_WATCH_MAX_MS = 4 * 60 * 60_000;

/** What the watch reads, and the wake it owes. */
export type HeldWorkWatchDeps = Pick<
  ChatReportBackDeps,
  'holdsBackgroundWork' | 'statusOf' | 'wakeHeld'
> & {
  /** Run something later, without holding the process open. */
  later: (ms: number, run: () => void) => void;
  /** Wait, for the settle. */
  delay: (ms: number) => Promise<void>;
  /** How long "released" must stay true before it is believed. */
  settleMs: number;
  /** The clock. */
  now: () => number;
};

/** One watch per chat: when it began, which is also its wake's key. */
export class HeldWorkWatch {
  private readonly since = new Map<string, number>();
  private stopped = false;

  /**
   * Build it.
   *
   * @param deps - The reads, the wake and the timers.
   */
  constructor(private readonly deps: HeldWorkWatchDeps) {}

  /**
   * Start watching a chat whose report said its work still runs. A watch
   * already running starts over.
   *
   * @param sessionId - The chat.
   */
  watch(sessionId: string): void {
    if (this.stopped || !this.deps.wakeHeld) return;
    const since = this.deps.now();
    this.since.set(sessionId, since);
    this.lookLater(sessionId, since);
  }

  /**
   * A later turn ended on the chat: it reports, and nothing is owed.
   *
   * @param sessionId - The chat.
   */
  forget(sessionId: string): void {
    this.since.delete(sessionId);
  }

  /** End every watch, for good. */
  stop(): void {
    this.stopped = true;
    this.since.clear();
  }

  private lookLater(sessionId: string, since: number): void {
    this.deps.later(HELD_RECHECK_MS, () => {
      void this.look(sessionId, since).catch((err: unknown) =>
        logger.warn('[chat report-back] held work could not be checked', {
          sessionId,
          ...logError(err),
        })
      );
    });
  }

  private async look(sessionId: string, since: number): Promise<void> {
    if (this.stopped || this.since.get(sessionId) !== since) return;
    if (this.deps.now() - since >= HELD_WATCH_MAX_MS) {
      this.since.delete(sessionId);
      return;
    }
    // A delivery clears the debt a moment before its turn shows as open, so "released" is
    // believed only once it has stayed true through the settle, as the report's own wait does.
    let busy = await isBusy(this.deps, sessionId);
    if (!busy) {
      await this.deps.delay(this.deps.settleMs);
      busy = await isBusy(this.deps, sessionId);
    }
    // A turn can end during those awaits, and take the watch.
    if (this.stopped || this.since.get(sessionId) !== since) return;
    if (busy) return this.lookLater(sessionId, since);
    this.since.delete(sessionId);
    await this.deps.wakeHeld?.(sessionId, since);
  }
}
