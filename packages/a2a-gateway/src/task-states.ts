/**
 * A run as an A2A task (spec `send-to-an-agent` §11.3): every run status and
 * ending maps to one task state, with a status message in words. The task id
 * is the run id, and its `contextId` is the run's conversation key.
 *
 * @module a2a-gateway/task-states
 */
import { Role, TaskState, type Message, type Task, type TaskStatus } from '@a2a-js/sdk';
import { parseDorkReference } from '@dorkos/shared/dork-ref';
import type { RunEnding, RunStatus, WaitReason } from '@dorkos/shared/run-schemas';
import { buildMessage } from './a2a-model.js';
import type { A2aRun } from './types.js';

/** Why a queued run waits, in words. */
const WAIT_WORDS: Record<WaitReason, string> = {
  chat_busy: 'Waiting for the agent’s chat to be free.',
  agent_busy: 'Waiting for the agent to be free.',
  machine_full: 'Waiting for room on the computer.',
  paused: 'Waiting: the agent is paused.',
  held_after_restart: 'Waiting after DorkOS restarted.',
  source_deferred: 'Waiting to start.',
  account_out: 'Waiting for an account with usage left.',
  computer_not_ready: 'Waiting for the agent’s computer to be ready.',
  computer_away: 'Waiting for the agent’s computer to come back.',
  computer_busy: 'Waiting for the agent’s computer to be free.',
  moving: 'Waiting while the agent moves.',
  bound_elsewhere: 'Waiting: the chat is running somewhere else.',
};

/** What a held action says while the run works (§7.7). */
const HELD_WORDS = 'Waiting for a person to approve an action.';

/** What a finished run says when its stream could not read the reply. */
const UNREAD_REPLY_WORDS =
  'The agent finished, but its reply could not be read. Get the task to read it.';

/** An ended run's state and line, by its ending. */
const ENDING_STATES: Record<RunEnding, { state: TaskState; words: string }> = {
  completed: {
    state: TaskState.TASK_STATE_COMPLETED,
    words: 'The agent finished without a reply.',
  },
  stopped: { state: TaskState.TASK_STATE_CANCELED, words: 'Stopped.' },
  limited: { state: TaskState.TASK_STATE_FAILED, words: 'Stopped at a usage limit.' },
  refused: {
    state: TaskState.TASK_STATE_REJECTED,
    words: 'The agent’s runtime refused the message.',
  },
  shutdown: { state: TaskState.TASK_STATE_FAILED, words: 'DorkOS shut down during the run.' },
  process_died: { state: TaskState.TASK_STATE_FAILED, words: 'The run ended unexpectedly.' },
  lost_contact: {
    state: TaskState.TASK_STATE_FAILED,
    words: 'DorkOS lost contact with the agent’s computer.',
  },
  failed: { state: TaskState.TASK_STATE_FAILED, words: 'The run failed.' },
};

/** The state and words for a run that is not ended. */
function liveStateOf(
  status: RunStatus,
  waiting: WaitReason | undefined
): { state: TaskState; words?: string } {
  switch (status) {
    case 'queued':
      return {
        state: TaskState.TASK_STATE_SUBMITTED,
        ...(waiting ? { words: WAIT_WORDS[waiting] } : {}),
      };
    case 'cancelled':
      return { state: TaskState.TASK_STATE_CANCELED, words: 'Cancelled before it started.' };
    case 'superseded':
      return {
        state: TaskState.TASK_STATE_CANCELED,
        words: 'This message ran as part of another.',
      };
    default:
      return { state: TaskState.TASK_STATE_WORKING };
  }
}

/** The parts of a run its task state reads. */
export type RunState = Pick<A2aRun, 'status' | 'waiting' | 'ending' | 'reply'> & {
  /** Whether an action of the run waits for a person (the stream's `run.held`). */
  readonly held?: boolean;
};

/**
 * The task state and its line for a run, by §11.3's table.
 *
 * @param run - The run's status, wait, ending and reply.
 */
export function taskStateOf(run: RunState): { state: TaskState; words?: string } {
  const ended = run.status === 'ended' || run.status === 'settled';
  if (!ended) {
    const live = liveStateOf(run.status, run.waiting);
    return live.state === TaskState.TASK_STATE_WORKING && run.held
      ? { ...live, words: HELD_WORDS }
      : live;
  }
  const ending = ENDING_STATES[run.ending ?? 'completed'];
  if ((run.ending ?? 'completed') !== 'completed') return ending;
  // No reply at all is one that could not be read, never an agent that wrote none.
  if (!run.reply) return { state: ending.state, words: UNREAD_REPLY_WORDS };
  return run.reply.text ? { state: ending.state, words: run.reply.text } : ending;
}

/** Whether a task state is one a task never leaves. */
export function isFinalState(state: TaskState): boolean {
  return (
    state === TaskState.TASK_STATE_COMPLETED ||
    state === TaskState.TASK_STATE_CANCELED ||
    state === TaskState.TASK_STATE_FAILED ||
    state === TaskState.TASK_STATE_REJECTED
  );
}

/**
 * A task status for a run: its state, and its line as an agent message.
 *
 * @param run - The run's state facts.
 * @param ids - The task and context the message belongs to.
 */
export function taskStatusOf(
  run: RunState,
  ids: { readonly taskId: string; readonly contextId: string }
): TaskStatus {
  const { state, words } = taskStateOf(run);
  const message: Message | undefined =
    words === undefined ? undefined : buildMessage({ role: Role.ROLE_AGENT, text: words, ...ids });
  return { state, message, timestamp: new Date().toISOString() };
}

/**
 * The agent id a run's `dork:agent:` reference names.
 *
 * @param run - The run, as the port read it.
 */
export function agentIdOf(run: Pick<A2aRun, 'agent'>): string | undefined {
  if (!run.agent) return undefined;
  const parsed = parseDorkReference(run.agent, 'agent');
  return parsed.ok ? parsed.value.id : undefined;
}

/**
 * A run as a whole A2A task.
 *
 * @param run - The run, as the port read it.
 * @param history - The caller's message, when this answer is to its send.
 */
export function taskOf(run: A2aRun, history: readonly Message[] = []): Task {
  const ids = { taskId: run.runId, contextId: run.conversationKey ?? '' };
  const agentId = agentIdOf(run);
  return {
    id: run.runId,
    contextId: ids.contextId,
    status: taskStatusOf(run, ids),
    artifacts: [],
    history: [...history],
    // `agentId` is what a client reads to see which agent a fleet task went to.
    metadata: { run: run.run, chat: run.chat, ...(agentId ? { agentId } : {}) },
  };
}
