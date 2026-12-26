/**
 * A chat's live run, and who acts in it, for the records a computer reports
 * about a run (step W14): the run from the turn port's own read
 * (`session/turn-port/live-runs.ts` `chatTurnRunOf`), and its actor from the run's own row in
 * the run store, never from the producer: the run's agent, or its runtime when
 * the row names no agent.
 *
 * @module startup/records/live-run-read
 */
import type { ChatRun, LiveRunRead } from '../../services/core/record-producer/record-producer.js';
import type { RunStore } from '../../services/runs/run-store.js';
import type { TurnRun } from '../../services/runs/run-types.js';
import { chatTurnRunOf } from '../../services/session/turn-port/live-runs.js';

/**
 * The read of a chat's live run on this computer, from its run record.
 *
 * @param storeOf - The run store, once startup installed it.
 * @returns A chat's live run and its actor, or its last one, marked `ended`, or `undefined` when it has
 *   neither, the store is not installed, or the row names neither an agent nor a runtime yet. Asked
 *   for `stored` runs, a chat this process holds no turn of answers its record's last ended run.
 */
export function liveRunReadOf(storeOf: () => RunStore | undefined): LiveRunRead {
  return (chatId, stored = false) => {
    // An ended run's marker says so: only a producer that asked for ended runs reports on it.
    const entry = chatTurnRunOf(chatId);
    if (entry === undefined) {
      const last = stored ? storeOf()?.shownRunsOf(chatId).lastEnded : undefined;
      return last && chatRunOf(last, true);
    }
    const run = storeOf()?.get(entry.runId);
    return run && chatRunOf(run, entry.ended);
  };
}

/** A run and who its row says acts in it; `undefined` when the row names nobody yet. */
function chatRunOf(run: TurnRun, over: boolean): ChatRun | undefined {
  const ended = over ? { ended: true as const } : {};
  if (run.agentId) {
    return { runId: run.id, actor: { kind: 'agent', agentId: run.agentId }, ...ended };
  }
  if (run.runtime) {
    return { runId: run.id, actor: { kind: 'runtime', runtime: run.runtime }, ...ended };
  }
  return undefined;
}
