/**
 * The space face's task stop (spec `space-computer-contract` §17.1 item 1,
 * W9 part 2): one background task of a chat, stopped through the turn port's
 * `stop(runId, by, backgroundWorkId)`, so it reaches the computer that runs
 * it (`turn.stop { runId, backgroundWorkId }`). The turn the task came from,
 * the chat's queue and every other task are left alone, and no stop is
 * written on the run: its other background work may still call.
 *
 * The task's run is the one of the chat that registered it
 * (`run_background_work`). A task no run registered came from a turn the port
 * did not start, which has nothing on the computer face to ask, so the
 * caller's runtime is asked instead, exactly as the route asked it before.
 *
 * @module services/runs/intents/stop-chat-task
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import { getRunRecord } from '../index.js';

/**
 * Stop one background task of a chat through the turn port, falling back to
 * the runtime for a task no run of the chat registered.
 *
 * @param sessionId - The chat.
 * @param taskId - The runtime's id for the task: its background item's id.
 * @param fallback - The chat's runtime, for a task the port did not start.
 * @returns The receipt.
 */
export async function stopChatTask(
  sessionId: string,
  taskId: string,
  fallback: Pick<AgentRuntime, 'stopTask'>
): Promise<InterruptReceipt> {
  const record = getRunRecord();
  const runId = record?.work.runOf(sessionId, taskId);
  const viaPort =
    runId !== undefined ? await record?.port.stop(runId, undefined, taskId) : undefined;
  return viaPort ?? fallback.stopTask(sessionId, taskId);
}
