/**
 * A scriptable stand-in for one SDK subprocess, shared by the pump suite and
 * the turn-windowing suite so both drive the SAME double.
 *
 * Not a test file (no `.test.ts` suffix) — a test-support module only.
 *
 * @module services/runtimes/claude-code/sessions/__tests__/fake-pump-query
 */
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { PumpQuery } from '../session-pump-contract.js';

/**
 * A control answer that arrives on a LATER macrotask, as a real one does.
 *
 * Load-bearing, not decoration. The windower promises a window's accounting is
 * delivered BEFORE its `result` is released, so `context_usage` still precedes
 * `done`. Answering control calls synchronously makes that ordering hold by
 * microtask luck whether or not the code preserves it — reordering the fetch
 * after the push stayed green against a synchronous fake and goes red against
 * this one.
 */
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/**
 * One SDK subprocess a test drives by hand.
 *
 * It is an async iterable over messages a test pushes in, plus the `close()`
 * that terminates the child and the control methods a warm process answers.
 * `endStream`/`failStream` are how a test kills the process; `close()` records
 * that the pump reached for the forceful teardown.
 */
export class FakeQuery implements PumpQuery {
  closed = 0;
  /** How many times each control method was called — the "is it still alive" probe. */
  contextUsageCalls = 0;
  subscriptionUsageCalls = 0;
  /**
   * Park every control answer until {@link releaseControls} lets it through.
   *
   * `tick()` makes an answer land on a later macrotask, which is enough to catch
   * an ordering bug inside ONE close but not to decide the order of TWO closes
   * in flight at once — same-delay timers fire in one batch, so which settle
   * finishes first is luck. Parking makes that order the test's to choose, which
   * is the only way to reproduce two overlapping closes deterministically.
   */
  holdControls = false;
  /** Messages waiting for the consumer, and the parked consumer's waker. */
  private readonly pending: SDKMessage[] = [];
  private wake: (() => void) | undefined;
  private done = false;
  private failure: unknown;
  /** Control answers waiting for {@link releaseControls}, in the order they were asked. */
  private readonly parked: Array<() => void> = [];

  /**
   * Let parked control answers through, oldest first.
   *
   * @param count - How many to release. Defaults to every one waiting.
   */
  releaseControls(count = this.parked.length): void {
    for (const release of this.parked.splice(0, count)) release();
  }

  /** How many control answers are parked right now. */
  get parkedControls(): number {
    return this.parked.length;
  }

  /** When a control answer arrives: next macrotask, or whenever the test says. */
  private answer(): Promise<void> {
    if (!this.holdControls) return tick();
    return new Promise<void>((resolve) => {
      this.parked.push(resolve);
    });
  }

  /** Hand a message to whoever is reading this process's output. */
  emit(message: SDKMessage): void {
    this.pending.push(message);
    this.wake?.();
    this.wake = undefined;
  }

  /** The subprocess exited cleanly (stdin closed, or it just went away). */
  endStream(): void {
    this.done = true;
    this.wake?.();
    this.wake = undefined;
  }

  /** The subprocess died and the generator threw. */
  failStream(err: unknown): void {
    this.failure = err;
    this.done = true;
    this.wake?.();
    this.wake = undefined;
  }

  /** The SDK's forceful teardown of the CLI child. */
  close(): void {
    this.closed += 1;
    this.endStream();
  }

  /** The control call the windower makes at every window close. */
  getContextUsage(): ReturnType<PumpQuery['getContextUsage']> {
    this.contextUsageCalls += 1;
    if (this.done) return Promise.reject(new Error('the process is gone'));
    // A DIFFERENT total on every call, so a test asserting that each window got
    // its own breakdown cannot pass on a stale one left over from the window
    // before it.
    return this.answer().then(() => ({
      totalTokens: 1_000 * this.contextUsageCalls,
      maxTokens: 200_000,
      percentage: 0.5,
      model: 'test-model',
      categories: [{ name: 'Messages', tokens: 1_000, isDeferred: false, color: 'text' }],
    })) as unknown as ReturnType<PumpQuery['getContextUsage']>;
  }

  /** The experimental `/usage` control call, alongside the context fetch. */
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(): ReturnType<
    PumpQuery['usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET']
  > {
    this.subscriptionUsageCalls += 1;
    if (this.done) return Promise.reject(new Error('the process is gone'));
    return this.answer().then(() => ({
      rate_limits_available: true,
      rate_limits: { five_hour: { utilization: 25, resets_at: null } },
    })) as unknown as ReturnType<
      PumpQuery['usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET']
    >;
  }

  /**
   * The four settable-live pins, as `launch-live-settings.ts` applies them
   * (task 3.5). Recorded in call order so a test can assert what a relaunch
   * DIDN'T have to do.
   */
  readonly liveSets: string[] = [];

  /** `setModel` on the live query — the model pin's live path. */
  setModel(model?: string): Promise<void> {
    return this.answer().then(() => {
      this.liveSets.push(`setModel:${model ?? '<default>'}`);
    });
  }

  /** `setPermissionMode` on the live query; answers with the mode it set, as SDK 0.3.332+ does. */
  setPermissionMode(mode: string): ReturnType<PumpQuery['setPermissionMode']> {
    return this.answer().then(() => {
      this.liveSets.push(`setPermissionMode:${mode}`);
      return { mode } as Awaited<ReturnType<PumpQuery['setPermissionMode']>>;
    });
  }

  /** `setMcpServers` on the live query — swaps the server set in place. */
  setMcpServers(servers: Record<string, unknown>): ReturnType<PumpQuery['setMcpServers']> {
    return this.answer().then(() => {
      this.liveSets.push(`setMcpServers:${Object.keys(servers).sort().join(',')}`);
      return { added: [], removed: [], failed: [] };
    }) as unknown as ReturnType<PumpQuery['setMcpServers']>;
  }

  /** `reloadPlugins` on the live query — re-reads the plugin set from disk. */
  reloadPlugins(): ReturnType<PumpQuery['reloadPlugins']> {
    return this.answer().then(() => {
      this.liveSets.push('reloadPlugins');
      return { commands: [] };
    }) as unknown as ReturnType<PumpQuery['reloadPlugins']>;
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    for (;;) {
      while (this.pending.length > 0) yield this.pending.shift()!;
      if (this.failure !== undefined) throw this.failure;
      if (this.done) return;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }
}

/**
 * The `system/init` message, with whatever protocol capabilities a test wants.
 *
 * @param capabilities - Protocol capability names the CLI reports at init.
 */
export function initMessage(capabilities?: string[]): SDKMessage {
  return {
    type: 'system',
    subtype: 'init',
    apiKeySource: 'user',
    claude_code_version: '0.0.0-test',
    cwd: '/tmp',
    tools: [],
    mcp_servers: [],
    model: 'test-model',
    permissionMode: 'default',
    slash_commands: [],
    output_style: 'default',
    skills: [],
    plugins: [],
    ...(capabilities !== undefined ? { capabilities } : {}),
    uuid: '00000000-0000-0000-0000-000000000000',
    session_id: 'sess-1',
  } as SDKMessage;
}

/**
 * A `task_type` the CLI may stamp on a background task.
 *
 * The two named ones are what has actually been captured off the wire; the open
 * `string` arm is how a test drives a Workflow or any type nobody has watched
 * yet, which the quiet predicate must treat as work worth keeping (spec
 * `warm-process-lifecycle` D1).
 */
export type BackgroundTaskType = 'local_agent' | 'local_bash' | (string & {});

/**
 * The SDK's background-task level signal: the FULL set of live tasks after a
 * membership change (REPLACE semantics).
 *
 * The real wire shape, captured 2026-08-16 against SDK 0.3.224 — each entry
 * carries its own `task_type`, which is how a background SUBAGENT is told from
 * a background shell. See
 * `messaging/__tests__/fixtures/background-tasks-sdk-0.3.224.jsonl`.
 *
 * @param tasks - Every task that is live after the change
 */
export function backgroundTasksMessage(
  tasks: Array<{ id: string; type: BackgroundTaskType }>
): SDKMessage {
  return {
    type: 'system',
    subtype: 'background_tasks_changed',
    tasks: tasks.map(({ id, type }) => ({
      task_id: id,
      task_type: type,
      description: `task ${id}`,
    })),
    uuid: `level-${tasks.map((task) => task.id).join('-')}`,
    session_id: 'sess-1',
  } as unknown as SDKMessage;
}

/** The optional wire fields a task's lifecycle frames can carry (SDK 0.3.304). */
export interface TaskFrameExtras {
  /** The id of this run of the task; a resumed task keeps its id and gets a new run. */
  runId?: string;
  /** The CLI keeps the task out of the transcript, so nothing is delivered for it. */
  skipTranscript?: boolean;
}

/**
 * The lifecycle frame saying a task has settled. For a background task its
 * delivery is now owed.
 *
 * @param taskId - The task that finished
 * @param status - How it finished
 * @param extras - The run id and transcript flag, when a test needs them
 */
export function taskNotificationMessage(
  taskId: string,
  status: 'completed' | 'failed' | 'stopped' = 'completed',
  extras: TaskFrameExtras = {}
): SDKMessage {
  return {
    type: 'system',
    subtype: 'task_notification',
    task_id: taskId,
    status,
    ...(extras.runId !== undefined ? { run_id: extras.runId } : {}),
    ...(extras.skipTranscript !== undefined ? { skip_transcript: extras.skipTranscript } : {}),
    uuid: `notify-${taskId}`,
    session_id: `subagent-${taskId}`,
  } as unknown as SDKMessage;
}

/**
 * The lifecycle frame saying a task has started: in the background, or in the
 * foreground with the tool call that spawned it waiting on it.
 *
 * @param taskId - The task that started
 * @param backgrounded - The frame's `is_backgrounded`
 * @param extras - The run id, when a test needs one
 */
export function taskStartedMessage(
  taskId: string,
  backgrounded: boolean,
  extras: Pick<TaskFrameExtras, 'runId'> = {}
): SDKMessage {
  return {
    type: 'system',
    subtype: 'task_started',
    task_id: taskId,
    ...(extras.runId !== undefined ? { run_id: extras.runId } : {}),
    task_type: 'local_agent',
    description: `task ${taskId}`,
    is_backgrounded: backgrounded,
    uuid: `start-${taskId}`,
    session_id: 'sess-1',
  } as unknown as SDKMessage;
}

/**
 * The lifecycle frame saying a running foreground task was moved to the
 * background, as the CLI's Ctrl+B does.
 *
 * @param taskId - The task that moved
 */
export function taskBackgroundedMessage(taskId: string): SDKMessage {
  return {
    type: 'system',
    subtype: 'task_updated',
    task_id: taskId,
    patch: { is_backgrounded: true },
    uuid: `update-${taskId}`,
    session_id: 'sess-1',
  } as unknown as SDKMessage;
}

/**
 * The `result` that closes a query segment.
 *
 * @param uuid - The correlation id of the message this result answers, when a
 *   test needs one
 */
export function resultMessage(uuid?: string): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 1,
    num_turns: 1,
    session_id: 'sess-1',
    ...(uuid !== undefined ? { user_message_uuid: uuid } : {}),
  } as unknown as SDKMessage;
}

/** A plain assistant frame — proof the model is mid-segment. */
export function assistantMessage(): SDKMessage {
  return {
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text: 'working' }] },
    session_id: 'sess-1',
  } as unknown as SDKMessage;
}
