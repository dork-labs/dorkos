/**
 * A mark this home's own stores take reaches a turn that runs on another
 * computer as it reaches one that runs here (spec `space-computer-contract`
 * §5.6; step W20): each run whose copy is out follows the mark stores
 * (`running-turn-marks.ts`), so whichever store takes a mark, the run keeps it
 * and its computer is sent a stricter copy at once.
 *
 * A run is followed from its first copy until the home holds none for it. What
 * landed on its chat after an earlier turn let go is in that copy, and is kept
 * on the run before the chat's own note of it is dropped.
 *
 * @module startup/computers/remote-mark-feed
 */
import { logger } from '../../lib/logger.js';
import type { RemoteRunRules } from '../../services/core/hub-relay/rules-copy/remote-run-rules.js';
import {
  followRunningTurn,
  lateMarksOf,
  type LateMarks,
} from '../../services/core/turn-power/running-turn-marks.js';
import { getRunRecord } from '../../services/runs/index.js';
import { addOutsiderMark } from '../../services/runs/turn-levels/run-marks.js';
import { everyIdOf, primaryOf } from '../../services/session/resolution/session-key-registry.js';

/** The runs elsewhere that follow this home's mark stores. */
export class RemoteMarkFeed {
  private readonly following = new Set<string>();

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
    this.following.add(run.runId);
    queueMicrotask(() => this.follow(run));
  }

  private follow({ runId, sessionId }: { runId: string; sessionId: string }): void {
    // The signing was refused: the chat keeps what landed late for its next turn.
    if (!this.isOut(runId)) {
      this.following.delete(runId);
      return;
    }
    const primary = primaryOf(sessionId);
    this.take(runId, lateMarksOf(primary));
    followRunningTurn(everyIdOf(sessionId), primary, (_ids, landed) => {
      if (!this.isOut(runId)) {
        this.following.delete(runId);
        return false;
      }
      this.take(runId, landed);
      return true;
    });
  }

  /** Keep what landed on a run, then send it. Both wait out the write that raised it. */
  private take(runId: string, landed: LateMarks | undefined): void {
    if (landed) this.kept.addMarks(runId, landed.marks, landed.letThrough);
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
