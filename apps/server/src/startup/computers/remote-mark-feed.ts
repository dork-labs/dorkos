/**
 * A mark this home's own stores take reaches a turn that runs on another
 * computer as it reaches one that runs here (spec `space-computer-contract`
 * §5.6; step W20): each run whose copy is out follows the mark stores
 * (`running-turn-marks.ts`), so whichever store takes a mark, the run keeps it
 * and its computer is sent a stricter copy at once.
 *
 * A run is followed from its first copy until the home holds none for it. What
 * landed on its chat after an earlier turn let go is in that copy, and is kept
 * on the run before the chat's own note of it is dropped. A run let go before
 * its turn started gives the chat back what it took: the same run sent again,
 * or the chat's next one, starts with it.
 *
 * @module startup/computers/remote-mark-feed
 */
import { logger } from '../../lib/logger.js';
import type { RemoteRunRules } from '../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import {
  followRunningTurn,
  giveBackMarks,
  lateMarksOf,
  type LateMarks,
} from '../../services/core/turn-power/running-turn-marks.js';
import { mergeMarks } from '../../services/core/turn-power/turn-marks.js';
import { getRunRecord } from '../../services/runs/index.js';
import { addOutsiderMark } from '../../services/runs/turn-levels/run-marks.js';
import { everyIdOf, primaryOf } from '../../services/session/resolution/session-key-registry.js';

/** One followed run: its chat, and what landed on it since its first copy. */
interface Followed {
  readonly sessionId: string;
  landed?: LateMarks;
}

/** The runs elsewhere that follow this home's mark stores. */
export class RemoteMarkFeed {
  private readonly following = new Map<string, Followed>();

  /**
   * Build the feed.
   *
   * @param kept - The kept rules a mark is added to.
   * @param isOut - Whether the home holds a copy that is out for a run.
   */
  constructor(
    private readonly kept: Pick<RemoteRunRules, 'addMarks' | 'marksRaised'>,
    private readonly isOut: (runId: string) => boolean
  ) {}

  /**
   * A copy of a run is being signed: follow the stores for it, once it is.
   *
   * @param run - What the copy is for.
   */
  signed(run: { readonly runId: string; readonly sessionId: string }): void {
    if (this.following.has(run.runId)) return;
    const followed: Followed = { sessionId: run.sessionId };
    this.following.set(run.runId, followed);
    queueMicrotask(() => this.follow(run.runId, followed));
  }

  /**
   * A run's rules are about to be built for the first time: whatever landed on another run of its
   * chat that is over before its turn started goes back to the chat first, so they have it.
   *
   * @param runId - The run.
   * @param sessionId - Its chat.
   */
  starting(runId: string, sessionId: string): void {
    const chat = primaryOf(sessionId);
    const store = getRunRecord()?.store;
    for (const [other, followed] of [...this.following]) {
      if (other === runId || primaryOf(followed.sessionId) !== chat) continue;
      const run = store?.get(other);
      if (!run || (run.startedAt === null && run.status !== 'starting')) this.letGo(other);
    }
  }

  /**
   * Follow a run no longer. What landed on one whose turn never started goes back to its chat.
   *
   * @param runId - The run.
   */
  letGo(runId: string): void {
    const landed = this.following.get(runId);
    this.following.delete(runId);
    if (!landed?.landed || getRunRecord()?.store.get(runId)?.startedAt != null) return;
    giveBackMarks(landed.sessionId, landed.landed, mergeMarks);
  }

  private follow(runId: string, followed: Followed): void {
    const holds = () => {
      if (this.following.get(runId) !== followed) return false;
      // Its signing was refused, or its copy is gone.
      if (!this.isOut(runId)) this.letGo(runId);
      return this.following.has(runId);
    };
    if (!holds()) return;
    const primary = primaryOf(followed.sessionId);
    this.take(runId, followed, lateMarksOf(primary));
    followRunningTurn(everyIdOf(followed.sessionId), primary, (_ids, landed) => {
      if (!holds()) return false;
      this.take(runId, followed, landed);
      return true;
    });
  }

  /** Keep what landed on a run, then send it. Both wait out the write that raised it. */
  private take(runId: string, followed: Followed, landed: LateMarks | undefined): void {
    if (landed) {
      this.kept.addMarks(runId, landed.marks, landed.letThrough);
      const had = followed.landed;
      followed.landed = {
        marks: mergeMarks(had?.marks ?? {}, landed.marks),
        letThrough: had?.letThrough === true || landed.letThrough,
        note: had?.note === true || landed.note === true,
      };
    }
    queueMicrotask(() => {
      void this.send(runId, landed?.marks.outsider === true).catch((error: unknown) => {
        logger.warn('[SpaceComputers] could not send a marked run its stricter rules', {
          error: (error as Error).name,
        });
      });
    });
  }

  private async send(runId: string, outsider: boolean): Promise<void> {
    // Sent first: a row that cannot be written holds nothing back.
    const sending = this.kept.marksRaised(runId);
    const store = getRunRecord()?.store;
    try {
      if (outsider && store) addOutsiderMark(store, runId);
    } finally {
      await sending;
    }
  }
}
