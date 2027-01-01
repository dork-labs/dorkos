/**
 * A stand-in for the `claude` CLI that behaves like a PERSISTENT one: it stays
 * alive across turns, reads its held input stream for as long as the process
 * lives, and answers each user message with its own correlated `result`.
 *
 * Not a test file (no `.test.ts` suffix) — a test-support module only.
 *
 * ## Why the existing `wrapSdkQuery` doubles cannot be used here
 *
 * They script a FIXED sequence and then end, which is exactly right for a
 * process that lives one turn. Handed to the pump, the stream ending after the
 * first `result` reads as the process dying — so every second turn would be
 * testing crash recovery rather than warmth. This double ends only when the
 * test kills it or the prompt stream closes, which is what a real warm CLI does.
 *
 * ## It correlates by id, because the windower does
 *
 * Each `result` carries the `user_message_uuid` of the message it answers,
 * exactly as the SDK does. A double that omitted it would still close the open
 * window — an unnamed result terminates whichever window is open — so the
 * correlation path would never be exercised and a broken one would pass.
 *
 * @module services/runtimes/claude-code/sessions/__tests__/fake-persistent-cli
 */
import type { ModelInfo, Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';

/**
 * A control answer that arrives on a LATER macrotask, as a real one does.
 *
 * Load-bearing rather than realism for its own sake. The windower ends a
 * window's pump turn only after fetching its accounting, and the pump reaches
 * `RUNNING` on the microtask chain behind its launch. Answering control calls
 * synchronously puts those two on the same chain, so which lands first is
 * microtask luck — and a `endTurn()` that arrives first is a no-op, leaving the
 * pump stuck RUNNING with no window. One macrotask separates them the way an
 * IPC round trip does.
 */
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** One booted process: what it was launched with, and what it has said. */
export class FakeCliProcess {
  /** Exactly the options this launch was handed. */
  readonly options: Options;
  /** How many turns this process has answered. */
  answered = 0;
  /** How many assistant messages this process has produced, answered or not. */
  spoke = 0;
  /** True once the process is gone, however it went. */
  ended = false;
  /** How many times the forceful `close()` was reached for. */
  closed = 0;
  /** How many times the graceful `interrupt()` was reached for. */
  interrupts = 0;
  /**
   * When set, `interrupt()` rejects with this instead of resolving — the SDK's
   * pre-init failure path, where the control write fails because the process is
   * already gone (`request()` rejects on a failed `transport.write`). Drives the
   * escalation-to-`close()` branch a booting Stop can hit (DOR-1191).
   */
  interruptRejectsWith: unknown;
  /**
   * When true, `interrupt()` returns a promise nothing will ever settle — the
   * wedge `bounded-control.ts` exists for (DOR-1299's C11 conformance case): a
   * healthy-looking process that simply never acks the control request, same
   * as an ended stdin drops it in silence.
   */
  interruptNeverSettles = false;
  /**
   * When true, `setPermissionMode()` never settles — a live mode change the
   * process does not acknowledge, which leaves it on its old mode.
   */
  permissionModeNeverSettles = false;
  /** The four settable-live pins, in the order they were applied. */
  readonly liveSets: string[] = [];
  /** Exact model rows this SDK process emits through its normal startup probe. */
  models: ModelInfo[] = [];
  /** Every message id this process has READ off its input stream, in order. */
  readonly received: string[] = [];
  /**
   * Every message this process READ, with the text as it reached the model —
   * so a steer test can assert the person's words arrived pristine and their
   * context rode its own tagged block (spec §2.3, task 4.1).
   */
  readonly inbox: Array<{
    uuid?: string;
    content: string;
    origin?: unknown;
    isSynthetic?: boolean;
  }> = [];
  /**
   * Every message STAGED onto this process — read off the stream with
   * `shouldQuery: false`, so the real CLI appends it to the transcript and runs
   * NO turn for it (spec §2.5, task 4.2). Tracked apart from {@link inbox}
   * because it is exactly what a stage test asserts: the text landed, in order,
   * and — crucially — was never answered.
   */
  readonly staged: Array<{
    uuid?: string;
    content: string;
    origin?: unknown;
    isSynthetic?: boolean;
  }> = [];
  /** Messages waiting for the consumer. */
  private readonly pending: SDKMessage[] = [];
  private wake: (() => void) | undefined;
  private failure: unknown;
  /** When false, a dispatched message is read but deliberately left unanswered. */
  private autoAnswer = true;
  /** A prompt whose reading waits for {@link reportReady}, so a turn can hang mid-boot. */
  private deferredPrompt: AsyncIterable<unknown> | undefined;
  /**
   * Park every control answer (the windower's per-close accounting fetch) until
   * {@link releaseControls} lets it through. Lets a test hold a window inside its
   * close — after the `result` cleared it but before `endTurn` — which is the
   * gap a steer must not mistake for an open turn (spec §5, task 4.1 finding).
   */
  holdControls = false;
  /** Control answers waiting for {@link releaseControls}, oldest first. */
  private readonly parked: Array<() => void> = [];

  /**
   * The SDK session id THIS process's `system/init` reports. Fixed at boot,
   * exactly as the real CLI's is — a process cannot re-mint its own id
   * mid-life, only a NEW one can report a different one (DOR-1309's "second
   * rename" is always a relaunch, never a mid-process event).
   */
  readonly sdkSessionId: string;

  /**
   * Boot a process around a held prompt.
   *
   * @param options - The SDK options this launch was handed
   * @param prompt - The held input stream the pump owns
   * @param deferInit - When true, hold `system/init` until {@link reportReady},
   *   so a test can press Stop while the first turn is still booting (DOR-1191).
   * @param sdkSessionId - The id THIS process's `system/init` reports. Defaults
   *   to the module constant, which is what every test that never varies it
   *   gets — the ADR-0267 re-mint a DOR-1309 test drives by booting a SECOND
   *   process with a DIFFERENT id here.
   */
  constructor(
    options: Options,
    prompt: AsyncIterable<unknown>,
    deferInit = false,
    sdkSessionId: string = SESSION_ID
  ) {
    this.options = options;
    this.sdkSessionId = sdkSessionId;
    if (deferInit) {
      // Nothing is read or answered until the process reports ready: the pump
      // stays WARMING and its dispatch parks on `system/init`.
      this.deferredPrompt = prompt;
      return;
    }
    this.emit(initMessage(this.sdkSessionId));
    void this.readPrompt(prompt).catch((error: unknown) => this.crash(error));
  }

  /** Emit the held `system/init` and start reading, ending a deferred boot. */
  reportReady(emitInit = true): void {
    if (this.deferredPrompt === undefined) return;
    const prompt = this.deferredPrompt;
    this.deferredPrompt = undefined;
    if (emitInit) this.emit(initMessage(this.sdkSessionId));
    void this.readPrompt(prompt).catch((error: unknown) => this.crash(error));
  }

  /** Stop answering dispatched messages, so a turn can be left hanging. */
  goSilent(): void {
    this.autoAnswer = false;
  }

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
  private controlAnswer(): Promise<void> {
    if (!this.holdControls) return tick();
    return new Promise<void>((resolve) => {
      this.parked.push(resolve);
    });
  }

  /** Hand a message to whoever is reading this process's output. */
  emit(message: SDKMessage): void {
    if (this.ended) return;
    this.pending.push(message);
    this.wake?.();
    this.wake = undefined;
  }

  /**
   * Say something mid-turn WITHOUT ending it — a process that is visibly
   * working. On its own (no {@link answer} behind it) this is a turn that
   * produces and never terminates, which is the shape a stranded window has.
   *
   * @param text - What the model says
   */
  say(text: string): void {
    this.spoke += 1;
    this.emit({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      parent_tool_use_id: null,
      session_id: SESSION_ID,
      uuid: `assistant-${this.spoke}`,
    } as unknown as SDKMessage);
  }

  /** Answer the message with this id, as the CLI would at the end of a turn. */
  answer(messageId: string | undefined, text = 'ok'): void {
    this.answered += 1;
    this.say(text);
    this.emit(resultMessage(messageId));
  }

  /**
   * End a turn with NOTHING in it — a `result` naming `messageId` and no word
   * before it (DOR-2064). The shape a relaunched CLI produces when it drains its
   * own queued notification first and answers the person's message only in the
   * segment after it.
   *
   * @param messageId - The id the `result` names, or undefined for one naming nothing
   */
  closeEmpty(messageId: string | undefined): void {
    this.emit(resultMessage(messageId));
  }

  /** Open a new query segment, as the CLI does after a `result` when it has more to run. */
  startSegment(): void {
    this.emit(initMessage(this.sdkSessionId));
  }

  /**
   * Report the full set of live background tasks, as the CLI's level frame
   * (`system/background_tasks_changed`) does — any `task_type`, known or not.
   *
   * @param tasks - Every task running right now
   */
  reportTasks(tasks: ReadonlyArray<{ task_id: string; task_type: string }>): void {
    this.emit({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: tasks.map((task) => ({ ...task, status: 'running', description: task.task_type })),
      session_id: this.sdkSessionId,
      uuid: `tasks-${tasks.map((task) => task.task_id).join('+') || 'none'}`,
    } as unknown as SDKMessage);
  }

  /** The subprocess exited: stdin closed, or it simply went away. */
  endStream(): void {
    this.ended = true;
    this.wake?.();
    this.wake = undefined;
  }

  /** The subprocess died and its stream threw — a crash, not a close. */
  crash(err: unknown): void {
    this.failure = err;
    this.ended = true;
    this.wake?.();
    this.wake = undefined;
  }

  /** The SDK's forceful teardown of the CLI child. */
  close(): void {
    this.closed += 1;
    this.endStream();
  }

  /** Read the held prompt for the life of the process, answering as it goes. */
  private async readPrompt(prompt: AsyncIterable<unknown>): Promise<void> {
    for await (const message of prompt) {
      if (this.ended) return;
      const id = (message as { uuid?: string }).uuid;
      const content = (message as { message?: { content?: string } }).message?.content ?? '';
      // The SDK `origin` and `isSynthetic`, kept only when DorkOS sent them, so a test sees a missing label.
      const { origin, isSynthetic } = message as { origin?: unknown; isSynthetic?: boolean };
      const seen = {
        ...(id !== undefined ? { uuid: id } : {}),
        content,
        ...(origin ? { origin } : {}),
        ...(isSynthetic === true ? { isSynthetic } : {}),
      };
      // A staged message (`shouldQuery: false`) is appended to the transcript and
      // answered by NOTHING: no assistant turn, no `result`. The real CLI merges
      // it into the next querying message; this double records it and moves on,
      // deliberately NOT calling `answer`, so a stage that provoked a turn would
      // show up as an unexpected `result` in the test.
      if ((message as { shouldQuery?: boolean }).shouldQuery === false) {
        this.staged.push(seen);
        continue;
      }
      this.received.push(id ?? '<unnamed>');
      this.inbox.push(seen);
      if (this.autoAnswer) this.answer(id);
    }
    // Stdin closed, so the CLI exits and its output stream ends. Faithful, and
    // load-bearing for the resume path: `executeSdkQuery` closes the prompt at
    // the `result` and then waits for the stream to end. A double that stayed
    // open there would hang every flag-off turn.
    this.endStream();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    for (;;) {
      while (this.pending.length > 0) yield this.pending.shift()!;
      if (this.failure !== undefined) throw this.failure;
      if (this.ended) return;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }

  // --- the control channel a warm process still answers -------------------

  getContextUsage(): Promise<unknown> {
    if (this.ended) return Promise.reject(new Error('the process is gone'));
    return this.controlAnswer().then(() => ({
      totalTokens: 1_000,
      maxTokens: 200_000,
      percentage: 0.5,
      model: 'test-model',
      categories: [{ name: 'Messages', tokens: 1_000, isDeferred: false, color: 'text' }],
    }));
  }

  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(): Promise<unknown> {
    if (this.ended) return Promise.reject(new Error('the process is gone'));
    return this.controlAnswer().then(() => ({
      rate_limits_available: true,
      rate_limits: { five_hour: { utilization: 25, resets_at: null } },
    }));
  }

  setModel(model?: string): Promise<void> {
    this.liveSets.push(`setModel:${model ?? '<default>'}`);
    return Promise.resolve();
  }

  setPermissionMode(mode: string): Promise<void> {
    this.liveSets.push(`setPermissionMode:${mode}`);
    if (this.permissionModeNeverSettles) return new Promise<void>(() => {});
    return Promise.resolve();
  }

  setMcpServers(servers: Record<string, unknown>): Promise<unknown> {
    this.liveSets.push(`setMcpServers:${Object.keys(servers).sort().join(',')}`);
    return Promise.resolve({ added: [], removed: [], failed: [] });
  }

  reloadPlugins(): Promise<unknown> {
    this.liveSets.push('reloadPlugins');
    return Promise.resolve({ commands: [] });
  }

  interrupt(): Promise<void> {
    this.interrupts += 1;
    if (this.interruptNeverSettles) return new Promise<void>(() => {});
    if (this.interruptRejectsWith !== undefined) return Promise.reject(this.interruptRejectsWith);
    return Promise.resolve();
  }

  supportedModels(): Promise<ModelInfo[]> {
    return Promise.resolve(this.models);
  }

  mcpServerStatus(): Promise<unknown[]> {
    return Promise.resolve([]);
  }

  supportedCommands(): Promise<unknown[]> {
    return Promise.resolve([]);
  }

  supportedAgents(): Promise<unknown[]> {
    return Promise.resolve([]);
  }
}

/** Every process a run of the fake CLI booted, oldest first. */
export class FakeCli {
  /** What a labelled mid-turn message (a steer or a stage of outside words) carries to the CLI. */
  static readonly OUTSIDE_LABEL = {
    origin: { kind: 'channel', server: 'dorkos' },
    isSynthetic: true,
  };

  readonly processes: FakeCliProcess[] = [];
  /**
   * When true, the NEXT process booted holds its `system/init` until
   * {@link FakeCliProcess.reportReady}, so a test can catch a turn mid-boot
   * (DOR-1191). Reset after it takes, so only the one launch is deferred.
   */
  deferNextInit = false;
  /**
   * The SDK session id the NEXT process boots under (see
   * {@link FakeCliProcess.sdkSessionId}). Persists across launches — unlike
   * {@link deferNextInit} it does not reset itself, because a real CLI's id
   * does not spontaneously drift back either. Mutate it before a crash or a
   * pin-change relaunch to model the SDK re-minting the session id a SECOND
   * time (DOR-1309's "retired id" shape: a caller still holding what USED to
   * be the canonical id after the newer rename).
   */
  nextSdkSessionId: string = SESSION_ID;
  /** Model rows to install in the next fake query's local cache. */
  nextModels: FakeCliProcess['models'] = [];

  /**
   * The `query()` implementation to hand `vi.mocked(query).mockImplementation`.
   *
   * @returns A live process, recorded in {@link processes}
   */
  readonly query = (args: { prompt: AsyncIterable<unknown>; options: Options }): FakeCliProcess => {
    const deferInit = this.deferNextInit;
    this.deferNextInit = false;
    const process = new FakeCliProcess(args.options, args.prompt, deferInit, this.nextSdkSessionId);
    process.models = this.nextModels;
    this.processes.push(process);
    return process;
  };

  /** How many subprocesses have been booted — the process-identity assertion. */
  get launches(): number {
    return this.processes.length;
  }

  /** The process booted most recently, or undefined before the first launch. */
  get latest(): FakeCliProcess | undefined {
    return this.processes.at(-1);
  }
}

const SESSION_ID = 'sdk-session-persistent';

/**
 * The `system/init` that says the process is up and its controls are usable.
 *
 * @param sdkSessionId - The id this boot reports, defaulting to the module
 *   constant every existing test relies on.
 */
function initMessage(sdkSessionId: string = SESSION_ID): SDKMessage {
  return {
    type: 'system',
    subtype: 'init',
    session_id: sdkSessionId,
    model: 'claude-haiku-4-5-20251001',
    permissionMode: 'default',
    tools: [],
    mcp_servers: [],
    slash_commands: [],
    output_style: 'normal',
    skills: [],
    plugins: [],
    cwd: '/projects/pump',
    apiKeySource: 'user',
    uuid: 'init-uuid',
    claude_code_version: '0.0.0',
  } as unknown as SDKMessage;
}

/**
 * The `result` that answers one dispatched message.
 *
 * @param userMessageUuid - The id of the message this answers, as the SDK
 *   echoes it back. Omitted for a `result` nobody dispatched.
 */
export function resultMessage(userMessageUuid?: string): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    duration_ms: 10,
    duration_api_ms: 8,
    is_error: false,
    num_turns: 1,
    result: '',
    stop_reason: 'end_turn',
    total_cost_usd: 0.0001,
    usage: { input_tokens: 10, output_tokens: 5 },
    modelUsage: {},
    permission_denials: [],
    session_id: SESSION_ID,
    uuid: `result-${userMessageUuid ?? 'unasked'}`,
    ...(userMessageUuid !== undefined ? { user_message_uuid: userMessageUuid } : {}),
  } as unknown as SDKMessage;
}
