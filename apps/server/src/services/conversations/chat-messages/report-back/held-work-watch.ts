/**
 * A chat whose turn ended holding background work (a helper, a shell, a
 * Monitor, a delivery the process owes) keeps watching that work, in every
 * chat, not only a spin-off. Normally the turn that finishes the work comes on
 * its own. But work can end with no turn after it: a delivery can expire, a
 * helper can die, a process can crash or be reclaimed with its shell inside
 * it. Then nothing starts the chat again. So every {@link HELD_RECHECK_MS}
 * from the turn's end the chat is looked at:
 *
 * - a later turn ended: it speaks for the work now, and the watch ends;
 * - a turn is open, or the work is still held: look again later;
 * - the work is gone and no turn ran: wake the chat once, and the watch ends,
 *   unless the work was stopped on purpose since the turn ended
 *   ({@link stoppedOnPurposeSince}): a person's "Stop all background work", a
 *   pause, a credits unlink, any chat's `chat_stop`, or an ending DorkOS chose,
 *   which tells the chat itself;
 * - {@link HELD_WATCH_MAX_MS} passed: the ceiling a process may hold work for
 *   has passed too, and the watch ends with no wake.
 *
 * Only a turn that finished or failed is watched: a stopped turn's own work
 * was stopped with it, and a turn at an account limit cannot run another yet.
 * A spin-off's report waits on the same work on its own clock
 * (`chat-report-back.ts`); its report goes to the parent, while this wake
 * starts the spin-off itself, so a report that said "finished" or "still
 * working" is followed by the chat's own turn once nothing else brings one.
 *
 * In memory, on purpose: a restart stops the work, and the next boot wakes the
 * chat itself from the background-work record (`runs/recovery/lost-work.ts`).
 *
 * @module services/conversations/chat-messages/report-back/held-work-watch
 */
import type { SessionStatus } from '@dorkos/shared/session-stream';
import { logError, logger } from '../../../../lib/logger.js';
import type { ChatMessageStore } from '../chat-message-store.js';
import type { ChatReportBackDeps } from '../chat-report-back.js';
import { isBusy, isHolding } from './report-chat-state.js';
import { reasonOf } from './report-reason.js';

/**
 * How often a chat whose turn ended holding work looks at it again.
 *
 * @internal Exported for testing.
 */
export const HELD_RECHECK_MS = 15 * 60_000;

/**
 * How long it watches before it stops: the four-hour ceiling on held work.
 *
 * @internal Exported for testing.
 */
export const HELD_WATCH_MAX_MS = 4 * 60 * 60_000;

/** The wake a watch owes, and what tells it the work was stopped on purpose. */
export interface HeldWatchHooks {
  /** Wake the chat once (`heldWorkGoneWake`), keyed by when the watch began. */
  wake: (sessionId: string, since: number) => boolean | Promise<boolean>;
  /** Whether the chat's work was stopped on purpose at or after `since` (epoch ms). */
  stoppedSince: (sessionId: string, since: number) => Promise<boolean>;
}

/** What the watch reads, the wake it owes, and its timers. */
export type HeldWorkWatchDeps = Pick<ChatReportBackDeps, 'holdsBackgroundWork' | 'statusOf'> & {
  /** The wake and the stop check; absent, nothing is watched. */
  held?: HeldWatchHooks;
  /** Run something later, without holding the process open. */
  later: (ms: number, run: () => void) => void;
  /** Wait, for the settle. */
  delay: (ms: number) => Promise<void>;
  /** How long "released" must stay true before it is believed. */
  settleMs: number;
  /** The clock. */
  now: () => number;
};

/**
 * The stop check startup hands in, over the chat-message store: a stop row for
 * the chat at or after `since`. Rows with no sender chat are a person's "Stop
 * all background work" and the endings DorkOS chose (a ceiling, a reclaim, a
 * pause, a credits unlink); rows with one are a `chat_stop`.
 *
 * @param store - The chat-message store.
 * @param canonicalId - The chat's canonical id, as the store keys its rows.
 */
export function stoppedOnPurposeSince(
  store: Pick<ChatMessageStore, 'listStopsOf' | 'listBackgroundStopsOf'>,
  canonicalId: (sessionId: string) => Promise<string>
): HeldWatchHooks['stoppedSince'] {
  return async (sessionId, since) => {
    const chat = await canonicalId(sessionId).catch(() => sessionId);
    const ids = [...new Set([sessionId, chat])];
    const after = (row: { createdAt: string }) => Date.parse(row.createdAt) >= since;
    return ids.some(
      (id) => store.listBackgroundStopsOf(id).some(after) || store.listStopsOf(id).some(after)
    );
  };
}

/** One watch per chat: when it began, which is also its wake's key. */
export class HeldWorkWatch {
  private readonly since = new Map<string, number>();
  /** Each chat's latest turn end, so only the latest one's check may start a watch. */
  private readonly ends = new Map<string, number>();
  private stopped = false;

  /**
   * Build it.
   *
   * @param deps - The reads, the wake and the timers.
   */
  constructor(private readonly deps: HeldWorkWatchDeps) {}

  /**
   * A turn ended on the chat: any earlier watch ends, and a new one starts when
   * the turn finished or failed still holding work.
   *
   * @param sessionId - The chat.
   * @param ended - Its status as the turn ended.
   */
  async turnEnded(sessionId: string, ended: SessionStatus | null): Promise<void> {
    this.since.delete(sessionId);
    if (this.stopped || !this.deps.held) return;
    const end = (this.ends.get(sessionId) ?? 0) + 1;
    this.ends.set(sessionId, end);
    const reason = reasonOf(ended);
    const since = this.deps.now();
    const holding =
      (reason === 'finished' || reason === 'failed') &&
      (await isHolding(this.deps, sessionId, ended));
    // A later turn may have ended during that await, and owns the watch now.
    if (this.ends.get(sessionId) !== end) return;
    this.ends.delete(sessionId);
    if (this.stopped || !holding) return;
    this.since.set(sessionId, since);
    this.lookLater(sessionId, since);
  }

  /** End every watch, for good. */
  stop(): void {
    this.stopped = true;
    this.since.clear();
    this.ends.clear();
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
    const held = this.deps.held!;
    if (await held.stoppedSince(sessionId, since)) {
      logger.info('[chat report-back] held work was stopped on purpose; not waking', { sessionId });
      return;
    }
    await held.wake(sessionId, since);
  }
}
