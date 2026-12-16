/**
 * A chat's live run, and who acts in it, for the records a computer reports
 * about a run (step W14): the run from the turn port's own read
 * (`session/turn-port/live-runs.ts` `chatTurnRunOf`), and its actor from the run's own row in
 * the run store, never from the producer: the run's agent, or its runtime when
 * the row names no agent.
 *
 * @module startup/records/live-run-read
 */
import type { ChatRun } from '../../services/core/record-producer/record-producer.js';
import type { RunStore } from '../../services/runs/run-store.js';
import { chatTurnRunOf } from '../../services/session/turn-port/live-runs.js';

/**
 * The read of a chat's live run on this computer, from its run record.
 *
 * @param storeOf - The run store, once startup installed it.
 * @returns A chat's live run and its actor, or `undefined` when it has no live
 *   run, the store is not installed, or the row names neither an agent nor a runtime yet.
 */
export function liveRunReadOf(
  storeOf: () => RunStore | undefined
): (chatId: string) => ChatRun | undefined {
  return (chatId) => {
    // Only a running turn's entry: an ended run's marker names no live run.
    const entry = chatTurnRunOf(chatId);
    if (entry === undefined || entry.ended) return undefined;
    const { runId } = entry;
    const run = storeOf()?.get(runId);
    if (run?.agentId) return { runId, actor: { kind: 'agent', agentId: run.agentId } };
    if (run?.runtime) return { runId, actor: { kind: 'runtime', runtime: run.runtime } };
    return undefined;
  };
}
