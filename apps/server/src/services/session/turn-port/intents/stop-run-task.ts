/**
 * The computer face's stop of one background item of a run (spec
 * `space-computer-contract` §5.2 and §17.1 item 1, W9 part 2): a task stop,
 * `turn.stop { runId, backgroundWorkId }`. It asks the runtime the run's chat
 * runs on here to stop that one task, and leaves the run's turn, the chat's
 * queue and every other item alone. Kept beside `computer-turn-port.ts`
 * (which may not grow), in its own folder.
 *
 * A background task often outlives its turn, so the chat is read from the
 * turn while it runs and, after it ends, from the run's own chat: on a Mac the
 * computer and the space share one machine store, which startup reads it from.
 *
 * @module services/session/turn-port/intents/stop-run-task
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { InterruptReceipt } from '@dorkos/shared/types';
import { runTurnChatOf } from '../run-events.js';

/** The runtime a chat runs on, for its task stop. */
export type TaskStopRuntimeOf = (sessionId: string) => Promise<Pick<AgentRuntime, 'stopTask'>>;

/**
 * The computer face's stop of one background item, over what startup hands it.
 *
 * @param runtimeOf - The runtime a chat runs on; without it the face stops nothing.
 * @param chatOfRun - The chat a run ran in, once its turn has ended.
 * @returns The face's item stop: `undefined` when the run's chat is not known here.
 */
export function stopRunTaskWith(
  runtimeOf: TaskStopRuntimeOf | undefined,
  chatOfRun: ((runId: string) => string | undefined) | undefined
): (runId: string, backgroundWorkId: string) => Promise<InterruptReceipt | undefined> {
  return async (runId, backgroundWorkId) => {
    const sessionId = runTurnChatOf(runId) ?? chatOfRun?.(runId);
    if (sessionId === undefined || !runtimeOf) return undefined;
    const runtime = await runtimeOf(sessionId);
    return runtime.stopTask(sessionId, backgroundWorkId);
  };
}
