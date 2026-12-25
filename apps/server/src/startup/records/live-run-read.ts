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
 * @returns A chat's live run and its actor, or its last one, marked `ended`, or `undefined` when it has
 *   neither, the store is not installed, or the row names neither an agent nor a runtime yet.
 */
export function liveRunReadOf(
  storeOf: () => RunStore | undefined
): (chatId: string) => ChatRun | undefined {
  return (chatId) => {
    // An ended run's marker says so: only a producer that asked for ended runs reports on it.
    const entry = chatTurnRunOf(chatId);
    if (entry === undefined) return undefined;
    const { runId } = entry;
    const ended = entry.ended ? { ended: true as const } : {};
    const run = storeOf()?.get(runId);
    if (run?.agentId) return { runId, actor: { kind: 'agent', agentId: run.agentId }, ...ended };
    if (run?.runtime) return { runId, actor: { kind: 'runtime', runtime: run.runtime }, ...ended };
    return undefined;
  };
}
