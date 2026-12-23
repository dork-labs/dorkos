/**
 * The computer face's per-chat verb, "Stop all background work" (DOR-3844):
 * ask the chat's runtime to stop every background task it holds, and owe the
 * chat's next turn a note saying so.
 *
 * The answer is plain data and one of four words, never a count: `none`,
 * `ended`, `may-remain`, or `unsupported` for a runtime that cannot say what
 * it runs in the background (OpenCode, Doe) or a computer with no runtimes.
 *
 * @module services/session/turn-port/stop-background-work
 */
import type { AgentRuntime, BackgroundStopAnswer } from '@dorkos/shared/agent-runtime';
import { noteBackgroundStopped } from '../turn-cutoff/background-stopped.js';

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
