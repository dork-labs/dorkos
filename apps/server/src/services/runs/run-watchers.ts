/**
 * The space face's run watchers (`SpaceTurnPort.watch`), kept out of
 * `turn-port.ts`, which stays under the size rule: who hears which runs, and
 * telling them how a run reads once the transaction that changed it commits.
 *
 * @module services/runs/run-watchers
 */
import { logger } from '../../lib/logger.js';
import type { TurnRun } from './run-types.js';

/** One run, one chat, or every run (`undefined`). */
export type RunWatchFilter = { runId: string } | { sessionId: string } | undefined;

/** The space face's watchers. */
export class RunWatchers {
  private readonly watchers = new Set<{ filter: RunWatchFilter; hear: (run: TurnRun) => void }>();

  /**
   * Build the watchers over the run record's reads.
   *
   * @param read - The run as stored now, or `undefined` when it is gone.
   * @param keyOf - A chat's key, from any id it answers to.
   */
  constructor(
    private readonly read: (runId: string) => TurnRun | undefined,
    private readonly keyOf: (chatId: string) => string
  ) {}

  /**
   * Add a hearer of the runs `filter` names.
   *
   * @param hear - Called with the run.
   * @param filter - One run, one chat (by any id it answers to), or every run.
   * @returns A function that stops listening.
   */
  add(hear: (run: TurnRun) => void, filter?: RunWatchFilter): () => void {
    const watcher = {
      filter:
        filter && 'sessionId' in filter ? { sessionId: this.keyOf(filter.sessionId) } : filter,
      hear,
    };
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  }

  /**
   * Tell the hearers how a run reads, after the synchronous transaction this
   * is called inside: a rolled-back write is then read as it really stands.
   *
   * @param runId - The run.
   * @param leftChat - The chat a moved run left: its hearers hear it too.
   */
  tellAfterCommit(runId: string, leftChat?: string): void {
    if (this.watchers.size === 0) return;
    queueMicrotask(() => this.tell(runId, leftChat));
  }

  /**
   * Tell the hearers how a run reads now, and those of a chat it left. A
   * hearer that throws is logged.
   */
  private tell(runId: string, leftChat?: string): void {
    const run = this.read(runId);
    if (!run) return;
    for (const { filter, hear } of [...this.watchers]) {
      if (filter && 'runId' in filter && filter.runId !== run.id) continue;
      if (filter && 'sessionId' in filter && ![run.sessionId, leftChat].includes(filter.sessionId))
        continue;
      try {
        hear(run);
      } catch (err) {
        logger.warn('[runs] a run watcher threw', {
          runId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
}
