/** Account checks before either scheduled dispatch path starts a conversation. */
import type { Task, TaskRun } from '@dorkos/shared/types';
import type { ActivityService } from '../../record/activity/activity-service.js';
import { isRegisteredClaudeAccount } from '../../runtimes/claude-code/claude-config-dir.js';
import type { RunExecution } from '../execution/resolve-run-execution.js';
import type { TaskTurns } from '../execution/task-turns.js';
import { scheduleAccountRefusal } from '../lifecycle/schedule-account-eligibility.js';
import { emitUnregisteredAccountActivity } from '../run-activity.js';
import type { TaskStore } from '../task-store.js';
import { resolveRunSession } from './sticky-session.js';

/** What the scheduler has resolved before checking the account's project rules. */
interface RunAccountContext {
  store: TaskStore;
  task: Task;
  run: TaskRun;
  execution: RunExecution;
  placement: { cwd: string; agentPath?: string };
  activityService: ActivityService | null;
  /** Where the run's turn starts, which knows whether admission would keep its account. */
  turns?: TaskTurns;
}

/** What the check found. */
export interface RunAccountCheck {
  /** Why the run may not start, or `null`. */
  refusal: Error | null;
  /**
   * The run must start in this process: its account is out or signed out, so
   * admission moves it to another account or holds it until one has room
   * (DOR-5190), and the relay can do neither.
   */
  inProcess: boolean;
}

/**
 * A resumed conversation keeps its account. A replacement, including an owner
 * change, must pass the account's project rules as every new conversation does.
 * Which account a new conversation runs on, when its own is out or signed out,
 * is admission's (DOR-5190): it starts on another account with room, said on
 * its run row, waits for one, or fails plainly when its task is pinned to that
 * account. Report an unregistered account only when its launch hint would be read.
 */
export async function checkRunAccount({
  store,
  task,
  run,
  execution,
  placement,
  activityService,
  turns,
}: RunAccountContext): Promise<RunAccountCheck> {
  if (execution.runtimeType !== 'claude-code') return { refusal: null, inProcess: false };
  const { sessionId, hasStarted } = resolveRunSession(store, task, {
    runtimeType: execution.runtimeType,
    agentPath: placement.agentPath,
  });
  if (hasStarted) return { refusal: null, inProcess: false };
  const account = execution.settings.accountHint;
  if (account && isRegisteredClaudeAccount(account) === false) {
    emitUnregisteredAccountActivity(activityService, task, run, account);
  }
  const refusal = account
    ? await scheduleAccountRefusal({ account, runtime: 'claude-code', folder: placement.cwd })
    : null;
  const keeps = await turns?.keepsAccount?.({
    sessionId,
    runtime: execution.runtimeType,
    cwd: placement.cwd,
    ...(account ? { accountHint: account } : {}),
    ...(task.agentId ? { agentId: task.agentId } : {}),
    pinned: task.accountPinned === true,
  });
  return { refusal, inProcess: keeps === false };
}
