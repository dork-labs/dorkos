/**
 * "Stop all background work" for one Codex chat (DOR-3844): every background
 * command and helper agent the chat holds, whichever reply started it.
 *
 * Codex tracks a task once the reply that started it completes
 * (`trackLeftovers`); work started in a reply that is still open is reached by
 * that reply's own Stop. A command is terminated with what it started
 * (`command-tree.ts`), so the answer is `ended` only when Codex stopped every
 * task and nothing it started may still run.
 *
 * When DorkOS itself ends a chat's background work (a pause, a credits
 * unlink), {@link endChatBackground} stops it the same way and reports the
 * ending, with why, to `reportBackgroundEnded` (`runtimes/shared/background/background-endings.ts`).
 *
 * @module services/runtimes/codex/transport/stop-background-work
 */
import type { BackgroundEndReason } from '@dorkos/shared/additional-context';
import type {
  BackgroundTask,
  CeilingStop,
  CodexBackgroundWork,
} from '../app-server/background-work.js';
import type { InterruptReceipt } from '@dorkos/shared/types';
import { logger } from '../../../../lib/logger.js';
import { CodexProcessExitedError, isCodexRpcError } from '../app-server/protocol/errors.js';
import type { BackgroundEnding } from '@dorkos/shared/agent-runtime';
import { reportBackgroundEnded } from '../../shared/background/background-endings.js';
import type { CodexJsonRpcClient } from '../app-server/json-rpc-client.js';
import type { LeftoverOutcome } from './command-tree.js';

/** Stop one task and keep late acknowledgements scoped to the original work. */
export async function stopOneBackgroundTask(
  background: CodexBackgroundWork,
  sessionId: string,
  taskId: string,
  stop: (task: BackgroundTask) => Promise<CeilingStop>
): Promise<InterruptReceipt> {
  const task = background.taskOf(sessionId, taskId);
  if (!task) return { outcome: 'not-running', reason: 'no-open-turn', runtime: 'codex' };
  background.markStopping(taskId);
  try {
    if ((await stop(task)).stopped) {
      background.markTerminated(task);
      return { outcome: 'acked', runtime: 'codex' };
    }
    // It ended on its own a moment before the stop: its result is on its
    // way and is still shown (never as a wake: a person asked it to stop).
    return { outcome: 'not-running', reason: 'no-open-turn', runtime: 'codex' };
  } catch (err) {
    if (isCodexRpcError(err, 'thread-not-found') || err instanceof CodexProcessExitedError) {
      if (background.taskOf(sessionId, taskId) === task) background.finish(taskId);
      return { outcome: 'not-running', reason: 'no-open-turn', runtime: 'codex' };
    }
    logger.warn('[CodexAppServer] could not stop a background task', {
      sessionId,
      err: String(err),
    });
    return { outcome: 'failed', reason: 'delivery-failed', runtime: 'codex' };
  }
}

/** How the transport stops each kind of task. */
export interface StopBackgroundWays {
  /** Terminate commands with what they started; calls `onStopped` for each Codex stopped. */
  commands: (
    tasks: readonly BackgroundTask[],
    onStopped: (task: BackgroundTask) => void
  ) => Promise<LeftoverOutcome>;
  /** Interrupt one helper agent's running turn; `true` when one was running. */
  helper: (task: BackgroundTask) => Promise<boolean>;
}

/**
 * Stop every background task one chat holds. Each is marked as stopped on a
 * person's word first, so none wakes the chat.
 *
 * @param sessionId - The chat.
 * @param background - The transport's background-work tracker.
 * @param ways - How each kind of task is stopped.
 * @returns `none` with nothing to stop; `ended` when Codex stopped everything
 *   and nothing it started may remain; `may-remain` otherwise.
 */
export async function stopSessionBackground(
  sessionId: string,
  background: Pick<CodexBackgroundWork, 'runningTasks' | 'markStopping' | 'markTerminated'>,
  ways: StopBackgroundWays
): Promise<'none' | 'ended' | 'may-remain'> {
  const tasks = background.runningTasks(sessionId);
  if (tasks.length === 0) return 'none';
  for (const task of tasks) background.markStopping(task.taskId);
  const commands = tasks.filter((task) => task.kind === 'bash');
  const helpers = tasks.filter((task) => task.kind === 'agent');
  const [leftovers, ...interrupted] = await Promise.allSettled([
    ways.commands(commands, (task) => background.markTerminated(task)),
    ...helpers.map(async (task) => {
      if (await ways.helper(task)) background.markTerminated(task);
    }),
  ]);
  // A helper whose turn had already ended answers false: nothing of it runs.
  const helpersDone = interrupted.every((result) => result.status === 'fulfilled');
  const commandsDone =
    leftovers!.status === 'fulfilled' &&
    leftovers!.value !== 'may-remain' &&
    // A command with no terminal id cannot be addressed, so it may still run.
    commands.every((task) => task.processId !== undefined);
  return helpersDone && commandsDone ? 'ended' : 'may-remain';
}

/**
 * Codex 0.180 can omit the parent's final subAgentActivity when interrupted.
 * Listen before sending the request. Its acknowledgement can precede or follow
 * the helper's own terminal event and alone does not finish the task.
 */
export async function interruptHelperTurn(
  client: Pick<CodexJsonRpcClient, 'request' | 'subscribeThread'>,
  threadId: string,
  timeoutMs: number,
  watch: () => AbortSignal | undefined,
  onInterrupted: () => void
): Promise<boolean> {
  const read = await client.request('thread/read', { threadId, includeTurns: true }, { timeoutMs });
  if (read.thread.id !== threadId) throw new Error('Codex returned a different helper thread.');
  const running = read.thread.turns?.find((turn) => turn.status === 'inProgress');
  if (!running) return false;
  const until = watch();
  if (!until) return false;
  const turnId = running.id;
  const unsubscribe = client.subscribeThread(threadId, {
    notification(message) {
      if (message.method !== 'turn/completed' || until.aborted) return;
      const params = message.params as { threadId: string; turn: { id: string; status: string } };
      if (
        params.threadId !== threadId ||
        params.turn.id !== turnId ||
        params.turn.status !== 'interrupted'
      )
        return;
      close();
      onInterrupted();
    },
    closed: close,
  });
  function close() {
    until?.removeEventListener('abort', close);
    unsubscribe();
  }
  until.addEventListener('abort', close, { once: true });
  // Even a timed-out request may have reached Codex. Only the task's lifetime
  // bounds observation of the matching terminal event.
  await client.request('turn/interrupt', { threadId, turnId }, { timeoutMs });
  return true;
}

/**
 * End one chat's background work because DorkOS chose to (DOR-3844), and
 * report it with why and how many jobs: `pending` before the stop, then the
 * stop's answer (`may-remain` when it could not confirm everything stopped;
 * no jobs when nothing was left to stop, which withdraws the line). Without a
 * reason it stops and reports nothing.
 *
 * @param sessionId - The chat.
 * @param reason - Why DorkOS ended it, when the caller knows.
 * @param background - The transport's background-work tracker.
 * @param stop - Stops every task the chat holds ({@link stopSessionBackground}).
 * @param report - Where the ending goes.
 */
export async function endChatBackground(
  sessionId: string,
  reason: BackgroundEndReason | undefined,
  background: Pick<CodexBackgroundWork, 'runningTasks'>,
  stop: () => Promise<'none' | 'ended' | 'may-remain'>,
  report: (ending: BackgroundEnding) => void = reportBackgroundEnded
): Promise<'none' | 'ended' | 'may-remain'> {
  const jobs = background.runningTasks(sessionId).length;
  const at = Date.now();
  // Saved before the stop, so the line outlives a restart in between.
  if (reason !== undefined && jobs > 0) report({ sessionId, reason, jobs, outcome: 'pending', at });
  const answer = await stop().catch(() => 'may-remain' as const);
  if (reason !== undefined && jobs > 0) {
    report({
      sessionId,
      reason,
      jobs: answer === 'none' ? 0 : jobs,
      outcome: answer === 'none' ? 'ended' : answer,
      at,
    });
  }
  return answer;
}

/**
 * End the background work of every chat with a task in some app-server
 * processes (a credits unlink), one report per chat.
 *
 * @param processKeys - The processes about to close.
 * @param reason - Why DorkOS ends them.
 * @param background - The transport's background-work tracker.
 * @param stop - Stops every task one chat holds.
 */
export async function endChatsIn(
  processKeys: ReadonlySet<string>,
  reason: BackgroundEndReason,
  background: Pick<CodexBackgroundWork, 'all' | 'runningTasks'>,
  stop: (sessionId: string) => Promise<'none' | 'ended' | 'may-remain'>
): Promise<void> {
  const chats = new Set(
    background
      .all()
      .filter((task) => processKeys.has(task.processKey))
      .map((task) => task.sessionId)
  );
  await Promise.all(
    [...chats].map((id) => endChatBackground(id, reason, background, () => stop(id)))
  );
}
