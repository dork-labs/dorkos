/**
 * The computer face's per-chat verb, "Stop all background work" (DOR-3844):
 * ask the chat's runtime to stop every background task it holds, and owe the
 * chat's next turn a note saying so.
 *
 * The answer is plain data and one of four words, never a count: `none`,
 * `ended`, `may-remain`, or `unsupported` for a runtime that cannot say what
 * it runs in the background (OpenCode, Doe) or a computer with no runtimes.
 *
 * Also the face's stop of one background item of a run (spec
 * `space-computer-contract` §5.2 and §17.1 item 1, W9 part 2): a task stop,
 * `turn.stop { runId, backgroundWorkId }`, which leaves the run's turn, the
 * chat's queue and every other item alone.
 *
 * @module services/session/turn-port/stop-background-work
 */
import type { AgentRuntime, BackgroundStopAnswer } from '@dorkos/shared/agent-runtime';
import type { InterruptReceipt } from '@dorkos/shared/types';
import { noteBackgroundStopped } from '../turn-cutoff/background-stopped.js';
import { runTurnChatOf } from './run-events.js';

/**
 * Stop one chat's background work through its runtime.
 *
 * @param runtimeOf - The runtime the chat runs on, when this computer has runtimes.
 * @param sessionId - The chat.
 * @param now - The clock, for the note's time.
 */
export async function stopChatBackground(
  runtimeOf: ((sessionId: string) => Promise<Pick<AgentRuntime, 'stopBackgroundWork'>>) | undefined,
  sessionId: string,
  now: () => number = Date.now
): Promise<BackgroundStopAnswer> {
  const runtime = runtimeOf ? await runtimeOf(sessionId) : undefined;
  if (!runtime?.stopBackgroundWork) return 'unsupported';
  const answer = await runtime.stopBackgroundWork(sessionId);
  // The agent may be waiting on that work: its next turn hears it was stopped.
  if (answer !== 'none') noteBackgroundStopped(sessionId, { answer, at: now() });
  return answer;
}

/**
 * Whether a chat's runtime still holds background work. A runtime that cannot
 * say, or a read that fails, answers no.
 *
 * @param runtimeOf - The runtime the chat runs on, when this computer has runtimes.
 * @param sessionId - The chat.
 */
export async function holdsChatBackground(
  runtimeOf:
    ((sessionId: string) => Promise<Pick<AgentRuntime, 'holdsBackgroundWork'>>) | undefined,
  sessionId: string
): Promise<boolean> {
  try {
    const runtime = await runtimeOf?.(sessionId);
    return runtime?.holdsBackgroundWork?.(sessionId) === true;
  } catch {
    return false;
  }
}

/** The runtime a chat runs on, for its task stop. */
export type TaskStopRuntimeOf = (sessionId: string) => Promise<Pick<AgentRuntime, 'stopTask'>>;

/**
 * The computer face's stop of one background item, over what startup hands it.
 * A background task often outlives its turn, so the chat is read from the turn
 * while it runs and, after it ends, from the run's own chat: on a Mac the
 * computer and the space share one machine store, which startup reads it from.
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
