import type {
  AgentRuntime,
  DependencyCheck,
  DeliverIntoTurnOpts,
  RuntimeCapabilities,
  RuntimeDeliveryResult,
  SessionOpts,
  SessionWarmth,
  MessageOpts,
  CommandIntentOpts,
  LockHolder,
  ManagedMcpServerResolver,
  McpAppServerConnection,
  InteractionAnswerOptions,
  ToolDecisionOptions,
  SessionUpdateResult,
  SessionSettingsPort,
  LiveSessionRef,
} from '@dorkos/shared/agent-runtime';
import { picksSession } from '@dorkos/shared/agent-runtime';
import type { McpServerEntry } from '@dorkos/shared/transport';
import type {
  StreamEvent,
  Session,
  HistoryMessage,
  TaskItem,
  ModelOption,
  CommandRegistry,
  InterruptReceipt,
  SessionSettings,
} from '@dorkos/shared/types';
import type {
  SessionSnapshot,
  SessionEvent,
  SessionListEvent,
} from '@dorkos/shared/session-stream';
import type { RuntimeCommandIntentId } from '@dorkos/shared/command-intents';
import type { RelayCore } from '@dorkos/relay';
import {
  disposeProjector,
  getOrCreateProjector,
  getSessionEventStore,
  peekProjector,
  streamGenerationOf,
} from '../../session/session-state-projector.js';
import { logger } from '../../../lib/logger.js';
import { reconstructHistoryFromEvents } from '../../session/event-log-history.js';
import { readLogBackedHistory } from '../../session/log-backed-history.js';
import { heldProcesses } from './held-process.js';
import { ScenarioAborted, interactionGate } from './interaction-gate.js';
import { declaredInterruptOutcome, scenarioStore } from './scenario-store.js';
import { worldOf, type ScenarioWorld } from './scenario-world.js';
import { TestModeSessionRegistry } from './session-registry.js';
import {
  hasPreparedSettingsMutation,
  savePreparedSettings,
} from '../../core/runtime-seam/prepared-settings-write.js';
import { TEST_MODE_CAPABILITIES } from './runtime-constants.js';
import type { ReplaySource } from './replay/source.js';
import { isReplayIsolated } from '../../../lib/replay/isolation.js';
import { DEFAULT_CWD } from '../../../lib/resolve-root.js';

/**
 * Canonical ids a test has declared for a first turn, keyed by the id the client
 * minted, plus whether the turn that reveals one has started.
 *
 * **Module-scoped, not per-instance**, exactly as `heldProcesses` and the
 * scenario store are. An e2e server registers up to three TestModeRuntime
 * instances (`test-mode`, `test-mode-b`, and a `claude-code`-typed alias), and
 * which one a session resolves to depends on what the first write binds it to —
 * which is decided AFTER a test has declared the rename. Holding this per
 * instance meant the declaration landed on one object and the turn ran on
 * another, and the session was simply never renamed, with nothing saying so.
 *
 * See {@link TestModeRuntime.declareCanonicalSessionId}.
 */
const declaredCanonicalIds = new Map<string, { canonicalId: string; revealed: boolean }>();

/**
 * A zero-latency, STATELESS AgentRuntime that yields StreamEvents from the
 * scenario store and persists NOTHING natively: completed history is
 * reconstructed from the DorkOS-owned EventLog (via the session projector),
 * live events come from the projector's seq'd stream, and session discovery
 * comes from an in-memory tracked set with no filesystem watch. This is the
 * end-to-end proof that the snapshot/subscribe/list contract has no baked-in
 * JSONL/file assumptions (spec chat-stream-reconnection task #15, ADR-0263
 * Decision 1). Registered instead of ClaudeCodeRuntime when
 * DORKOS_TEST_RUNTIME=true, and only then imported (`startup/runtimes.ts`).
 */
export class TestModeRuntime implements AgentRuntime {
  readonly type: string;

  private readonly registry: TestModeSessionRegistry;
  private readonly capabilities: RuntimeCapabilities;
  private settingsPort: SessionSettingsPort | undefined;
  /** The managed-MCP server resolver, injected at boot; drives {@link getMcpStatus}. */
  private managedMcp: ManagedMcpServerResolver | undefined;
  /** Turns running right now, per session; drives {@link isTurnOpen}. */
  private readonly openTurns = new Map<string, number>();
  private readonly replay?: ReplaySource;
  /** The server the scenarios run against, handed in at registration. */
  private world: ScenarioWorld | undefined;

  /**
   * Create a test-mode runtime instance registered under `type`.
   *
   * @param type - Runtime type identifier this instance registers under.
   *   Defaults to `'test-mode'`. e2e servers register a SECOND instance under a
   *   distinct type (`DORKOS_TEST_RUNTIME_SECONDARY=true`) so multi-runtime UI
   *   is testable with zero real agent binaries.
   */
  constructor(type = 'test-mode', replay?: ReplaySource) {
    if (isReplayIsolated() && !replay) throw new Error('Recorded demo needs a recording.');
    this.type = type;
    this.replay = replay;
    // Sessions must carry their owning instance's type, not a hardcoded
    // 'test-mode', so session-list marks distinguish the two instances.
    this.registry = new TestModeSessionRegistry(
      type,
      replay ? (title) => replay.title(title || undefined) : undefined
    );
    // Capabilities are identical across instances except the identity field;
    // the default instance returns the shared constant BY REFERENCE (the
    // capabilities contract test pins that).
    this.capabilities =
      type === TEST_MODE_CAPABILITIES.type
        ? TEST_MODE_CAPABILITIES
        : { ...TEST_MODE_CAPABILITIES, type };
  }

  ensureSession(sessionId: string, opts: SessionOpts): void {
    this.registry.register(sessionId, {
      permissionMode: opts.permissionMode,
      ...(opts.model !== undefined ? { model: opts.model } : {}),
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    });
  }

  hasSession(sessionId: string): boolean {
    return this.registry.has(sessionId);
  }

  /** @inheritdoc Counted per session: a turn is open from its first line to its `finally`. */
  isTurnOpen(sessionId: string): boolean {
    return (this.openTurns.get(sessionId) ?? 0) > 0;
  }

  /**
   * Full state reset (the `/api/test/reset` control path): for every tracked
   * session, disposes its in-memory projector AND deletes its durable
   * `session_events` rows, then drops the tracked metadata (which emits
   * `session_removed` to live list subscribers).
   *
   * Both persistence tiers must be cleared. The projector is the LIVE tier, but
   * a completed turn is also flushed to the durable SQLite store (DOR-189),
   * which `readLogBackedHistory` reads FIRST when a store is wired (the e2e
   * server). Disposing only the projector would leave those rows behind, so a
   * reused id resurrects pre-reset history straight from SQLite. Bare unit
   * tests wire no store, so only the projector is disposed there.
   *
   * Held processes go back too (DOR-1326), and so do declared first-turn
   * renames. They are per-session runtime state like the projectors above, so a
   * session id reused after a reset must not inherit the previous test's warmth
   * — which would make a cold session report `warm` and offer a Steer nothing
   * could take — or its rename.
   */
  resetTrackedSessions(): void {
    this.replay?.reset();
    // And the forced-limit seam's world (DOR-3143), so no test inherits one.
    this.world?.resetAccountWorld();
    heldProcesses.reset();
    declaredCanonicalIds.clear();
    const store = getSessionEventStore();
    for (const sessionId of this.registry.ids()) {
      disposeProjector(sessionId);
      try {
        store?.deleteSession(sessionId);
      } catch (error) {
        // Warn-and-swallow (the flushTurn pattern): one session's failed durable
        // delete must not abort the loop and leave later projectors un-disposed.
        logger.warn('[TestModeRuntime] durable session delete failed during reset', {
          sessionId,
          error,
        });
      }
    }
    this.registry.reset();
  }

  async forkSession(): Promise<Session | null> {
    return null;
  }

  async reloadPlugins(): Promise<null> {
    return null;
  }

  setSessionSettings(port: SessionSettingsPort): void {
    this.settingsPort = port;
  }

  /** Hand in the server the scenarios run against (`startup/test-composition`). */
  useScenarioWorld(world: ScenarioWorld): void {
    this.world = world;
  }

  async updateSession(sessionId: string, opts: SessionSettings): Promise<SessionUpdateResult> {
    const prepared = hasPreparedSettingsMutation(sessionId);
    const port = this.settingsPort;
    if (!prepared) await port?.saveSessionSettings(sessionId, opts);
    const patch = {
      ...(opts.permissionMode !== undefined ? { permissionMode: opts.permissionMode } : {}),
      ...(opts.model !== undefined ? { model: opts.model } : {}),
    };
    if (prepared) {
      const ownsDraft = this.registry.observeDraftSettingsOwner(sessionId);
      return savePreparedSettings(sessionId, opts, port, {
        isCurrent: () =>
          this.settingsPort === port &&
          !this.isTurnOpen(sessionId) &&
          this.getInternalSessionId(sessionId) === undefined &&
          ownsDraft(),
        publish: () => {
          this.registry.applySettings(sessionId, patch);
          return undefined;
        },
      });
    }
    return { updated: this.registry.applySettings(sessionId, patch) };
  }

  async *sendMessage(
    sessionId: string,
    content: string,
    opts?: MessageOpts
  ): AsyncGenerator<StreamEvent> {
    if (this.replay) {
      this.replay.assertCurrent();
      this.registry.recordMessage(sessionId, content, { cwd: opts?.cwd });
      this.openTurns.set(sessionId, 1);
      try {
        yield* this.replay.play(sessionId);
      } finally {
        this.openTurns.delete(sessionId);
      }
      return;
    }
    // Settings may have been saved through another inferred test instance
    // before the first turn establishes this instance's ownership.
    const stored = await this.settingsPort?.getSessionSettings(sessionId);
    // Track the session the moment DorkOS observes it — the discovery source
    // for subscribeSessionList (no filesystem watch, no native store).
    this.registry.recordMessage(sessionId, content, {
      ...(stored?.permissionMode !== undefined ? { permissionMode: stored.permissionMode } : {}),
      ...(stored?.model !== undefined ? { model: stored.model } : {}),
      ...(opts?.cwd !== undefined ? { cwd: opts.cwd } : {}),
    });
    // A declared first-turn rename becomes visible exactly here — after the
    // message is tracked, so the rename moves a complete entry rather than
    // racing one into existence, and after the turn has already STARTED under
    // the id the client minted (see `declareCanonicalSessionId`).
    this.revealCanonicalSessionId(sessionId);
    // The forced-limit seam (DOR-3143) first: `undefined` unless a test set a world.
    const world = this.world;
    const scenario =
      world?.forcedLimitScenario(sessionId, opts) ?? scenarioStore.getScenario(sessionId);
    // The gate is what makes an interactive scenario possible: it hands the
    // scenario the handle it parks on, and gives `approveTool`/`submitAnswers`/
    // `submitElicitation`/`interruptQuery` something real to resolve.
    const ctx = {
      ...interactionGate.open(sessionId),
      world,
      docEventsPrompt: opts?.additionalContext
        ?.filter((entry) => entry.kind === 'doc_events')
        .map((entry) => worldOf({ world }).renderDocEvents(entry.data))
        .join('\n\n'),
    };
    // Boots this session's scripted process if it opted in and holds none yet,
    // and counts the turn against it — which is what later makes a warm second
    // turn distinguishable from a fresh one. `undefined` for a session on the
    // resume path: nothing is held, so there is nothing to hand back.
    const heldTurn = heldProcesses.beginTurn(sessionId);
    this.openTurns.set(sessionId, (this.openTurns.get(sessionId) ?? 0) + 1);
    try {
      yield* scenario(content, ctx, opts);
    } catch (error) {
      // A stop is not a failure, and it must not be reported as one. Anything
      // else IS a failure and has to keep propagating — a scenario that threw a
      // genuine bug would otherwise be laundered into a tidy "interrupted".
      if (!(error instanceof ScenarioAborted)) throw error;
      // The honest terminal shape for an interrupt, mirroring the Claude
      // adapter's: a final status naming why, then the `done` that closes the
      // turn so the projector synthesizes `turn_end` and every window's composer
      // comes back. Without these the turn would hang `streaming` forever and
      // the UI would settle dishonestly — or not at all.
      yield {
        type: 'session_status',
        data: { sessionId: 'test-mode', terminalReason: 'aborted_streaming' },
      } as StreamEvent;
      yield { type: 'done', data: { sessionId: 'test-mode' } } as StreamEvent;
    } finally {
      // Scoped to THIS turn's token. The generator is disposed lazily, so on a
      // busy session this can run after the NEXT turn has already opened its own
      // gate — and closing that one would make its card unanswerable and kill it
      // as `aborted_streaming`. See `InteractionGate.close`.
      interactionGate.close(sessionId, ctx.token);
      // The process survives the turn, however the turn ended — a Stop included,
      // which is what an acked stop does on the real pump. Token-scoped for the
      // same lazy-disposal reason the gate close is.
      if (heldTurn !== undefined) heldProcesses.endTurn(sessionId, heldTurn);
      const open = (this.openTurns.get(sessionId) ?? 1) - 1;
      if (open > 0) this.openTurns.set(sessionId, open);
      else this.openTurns.delete(sessionId);
    }
  }

  /**
   * Fulfill the runtime-fulfilled `compact` intent by yielding a synthetic
   * compaction — the deterministic e2e/conformance vehicle, mirroring
   * {@link FakeAgentRuntime}'s final form. Lets the palette-gating + dispatch
   * e2e (Phase 4) and the conformance suite assert a supported runtime's
   * dispatch reached the adapter and produced a boundary the durable projector
   * drives. `TEST_MODE_CAPABILITIES.commandIntents` gates the route before this
   * is ever called.
   *
   * Yields the Claude adapter's full three-event shape (progress `started` →
   * boundary → progress `done`), not a bare boundary — see the note in the body
   * for why the readings matter — and ends with the one `done` every runtime's
   * run ends with. It counts as an open turn while it runs, as every runtime's
   * compaction does ({@link isTurnOpen}).
   */
  async *executeCommandIntent(
    sessionId: string,
    _intent: RuntimeCommandIntentId,
    _opts?: CommandIntentOpts
  ): AsyncGenerator<StreamEvent> {
    this.replay?.assertCurrent();
    this.openTurns.set(sessionId, (this.openTurns.get(sessionId) ?? 0) + 1);
    try {
      yield* this.syntheticCompaction();
      yield { type: 'done', data: { sessionId } };
    } finally {
      const open = (this.openTurns.get(sessionId) ?? 1) - 1;
      if (open > 0) this.openTurns.set(sessionId, open);
      else this.openTurns.delete(sessionId);
    }
  }

  /** The compaction {@link executeCommandIntent} reports, in the Claude adapter's shape. */
  private async *syntheticCompaction(): AsyncGenerator<StreamEvent> {
    // Full-fidelity, in the Claude adapter's own shape: the progress pair its
    // system-event mapper builds from `status:'compacting'` and
    // `compact_result:'success'`, around a boundary carrying the same four
    // camelCased fields it forwards from `compact_metadata`. A bare
    // `{trigger:'manual'}` satisfied the conformance suite but left every
    // reading the boundary row exists to report empty, so nothing downstream
    // was ever driven with real numbers.
    yield {
      type: 'operation_progress',
      data: {
        operation: 'compaction',
        state: 'started',
        determinate: false,
        message: 'Compacting context…',
      },
    };
    yield {
      type: 'compact_boundary',
      data: { trigger: 'manual', preTokens: 51_226, postTokens: 4_151, durationMs: 63_275 },
    };
    yield {
      type: 'operation_progress',
      data: { operation: 'compaction', state: 'done', determinate: false },
    };
  }

  setRelay(_relay: RelayCore): void {
    // No-op: retained to satisfy the AgentRuntime interface.
  }

  /**
   * Capture the managed-MCP server resolver so {@link getMcpStatus} can report an
   * agent's managed servers. Injected at boot into every runtime (index.ts); the
   * claude-code alias registered under `DORKOS_TEST_RUNTIME_CLAUDE_ALIAS` is the
   * one the managed-MCP OAuth e2e drives, since its seeded agent declares
   * `runtime: 'claude-code'`.
   *
   * @param resolver - The managed-server resolver from the composition root.
   */
  setManagedMcpServers(resolver: ManagedMcpServerResolver): void {
    this.managedMcp = resolver;
  }

  /**
   * @inheritdoc
   *
   * TestModeRuntime opens no real MCP connections, so it synthesizes live status
   * from the injection resolver: an enabled http/sse managed server reports
   * `connected` once DorkOS injects its `Authorization: Bearer` header (the
   * operator signed its OAuth flow in) and `needs-auth` until then; stdio is
   * always `connected`. `null` when no resolver is wired. This is the
   * deterministic stand-in the managed-MCP OAuth e2e (DOR-952) asserts against.
   */
  getMcpStatus(cwd: string): McpServerEntry[] | null {
    const servers = this.managedMcp?.injectableServersForCwd(cwd);
    if (!servers) return null;
    return Object.entries(servers).map(([name, connection]) => ({
      name,
      type: connection.transport,
      status: mcpStatusFor(connection),
      scope: 'managed',
    }));
  }

  /**
   * Whether a session here carries the DorkOS room tools — always, since the
   * graduation (spec `tool-only-room-replies` §A2).
   *
   * A scripted turn reaches the real capability registry in-process, exactly as
   * claude-code does, so the claim is true rather than convenient: the scenarios
   * that mean to say something in a room call `post_to_room` through
   * {@link sayInRoom}, and the ones that mean to stay silent call nothing.
   *
   * It used to answer `false` unless the selected scenario opted in, which kept
   * the browser and eval suites on the auto-post path while the flip was an
   * experiment. There is no second path to keep them on, so the opt-in is gone
   * and each scenario says what it means outright.
   *
   * @returns `true`.
   */
  async carriesRoomTools(): Promise<boolean> {
    return true;
  }

  async listSessions(projectDir: string): Promise<Session[]> {
    return this.registry.list(projectDir);
  }

  async getSession(_projectDir: string, id: string): Promise<Session | null> {
    return this.registry.get(id);
  }

  /**
   * The folder this runtime is running the chat in, from its own tracked sessions, as Claude
   * Code answers it: so a chat started with only a folder resolves its agent (DOR-5035).
   */
  getSessionCwd(sessionId: string): string | undefined {
    return this.registry.get(sessionId)?.cwd;
  }

  /** Where a turn stands: the folder it is sent with, else the chat's own, else the server's default. */
  launchFolders(sessionId: string, opts?: MessageOpts) {
    return { cwd: opts?.cwd ?? this.getSessionCwd(sessionId) ?? DEFAULT_CWD };
  }

  /** Discover tracked identities without falling back to another scripted runtime. */
  async findSession(id: string): Promise<Session | null> {
    return this.registry.get(id);
  }

  /**
   * Completed messages reconstructed from the DorkOS-owned event stream, read
   * DURABLY from the `session_events` store (DOR-189) when wired so history
   * survives a restart; falls back to the live projector's EventLog when no
   * store is injected (bare unit tests). No JSONL, no native store.
   */
  async getMessageHistory(_projectDir: string, id: string): Promise<HistoryMessage[]> {
    return readLogBackedHistory(id);
  }

  async getSessionTasks(_projectDir: string, _id: string): Promise<TaskItem[]> {
    return [];
  }

  async getSessionETag(_projectDir: string, _id: string): Promise<string | null> {
    return null;
  }

  async getLastMessageIds(_sessionId: string): Promise<{ user: string; assistant: string } | null> {
    return null;
  }

  async readFromOffset(
    _projectDir: string,
    _id: string,
    _offset: number
  ): Promise<{ content: string; newOffset: number }> {
    return { content: '', newOffset: 0 };
  }

  acquireLock(_id: string, _clientId: string, _res: LockHolder): boolean {
    return true;
  }

  releaseLock(_id: string, _clientId: string): void {}

  isLocked(_id: string, _clientId?: string): boolean {
    return false;
  }

  getLockInfo(_id: string): { clientId: string; acquiredAt: number } | null {
    return null;
  }

  getCapabilities(): RuntimeCapabilities {
    return this.capabilities;
  }

  async getSupportedModels(): Promise<ModelOption[]> {
    return [];
  }

  async getSupportedSubagents(): Promise<import('@dorkos/shared/types').SubagentInfo[]> {
    return [];
  }

  /**
   * Set a session's title, as the Claude adapter does in its transcript: the
   * list, the sidebar and `GET /api/sessions/:id` all read it from now on, and
   * a later message never replaces it.
   */
  async renameSession(sessionId: string, title: string): Promise<void> {
    this.registry.rename(sessionId, title);
  }

  /**
   * Declare the canonical id this session's FIRST turn will rename it to.
   *
   * The scripted stand-in for the one thing about a real first turn that no
   * browser test can otherwise reach: a brand-new claude-code session streams
   * under the request UUID the client minted and is renamed to the SDK's own id
   * mid-turn, which moves the projector, the lock, the route the window is on —
   * and the session's canvas. Test mode has no SDK to mint an id, so a test
   * names one instead and this promises to answer it.
   *
   * **Declared now, revealed on the first `sendMessage`.** Until the turn
   * starts, {@link getInternalSessionId} keeps answering `undefined`, so the
   * turn begins under the id the client minted exactly as a real one does and
   * the rename happens mid-turn rather than before it. Declaring it is otherwise
   * inert: nothing else in this runtime reads the map.
   *
   * @param sessionId - The id the client minted and is streaming under.
   * @param canonicalId - The id the first turn will rename it to.
   */
  declareCanonicalSessionId(sessionId: string, canonicalId: string): void {
    if (sessionId === canonicalId) return;
    declaredCanonicalIds.set(sessionId, { canonicalId, revealed: false });
  }

  /** Start answering a declared canonical id, and move the tracked metadata to it. */
  private revealCanonicalSessionId(sessionId: string): void {
    const declared = declaredCanonicalIds.get(sessionId);
    if (!declared || declared.revealed) return;
    declared.revealed = true;
    this.registry.rekey(sessionId, declared.canonicalId);
  }

  getInternalSessionId(id: string): string | undefined {
    const declared = declaredCanonicalIds.get(id);
    return declared?.revealed === true ? declared.canonicalId : undefined;
  }

  async getCommands(_forceRefresh?: boolean, _cwd?: string): Promise<CommandRegistry> {
    return { commands: [], lastScanned: '' };
  }

  async checkDependencies(): Promise<DependencyCheck[]> {
    return [
      {
        name: 'Test Mode Runtime',
        description: 'No external dependencies required.',
        status: 'satisfied',
      },
    ];
  }

  checkSessionHealth(): void {}

  /**
   * @inheritdoc
   *
   * Answers the pending approval a scenario is parked on, then resolves the
   * projector's interaction so the card is dropped from every window through the
   * same seq'd stream a production runtime uses.
   *
   * The projector resolve is what earns the transcript receipt: without it a
   * decision would unblock the scenario while every window went on showing an
   * answerable card, which is exactly the OpenCode ghost DOR-1148 closed.
   * `false` when nothing was waiting — the signal the `/approve` and `/deny`
   * routes turn into a 409 rather than a silent 200.
   */
  approveTool(
    id: string,
    toolCallId: string,
    approved: boolean,
    opts?: ToolDecisionOptions
  ): boolean {
    const resolved = interactionGate.resolveApproval(id, toolCallId, {
      approved,
      ...(opts?.alwaysAllow !== undefined ? { alwaysAllow: opts.alwaysAllow } : {}),
      ...(opts?.denyReason !== undefined ? { denyReason: opts.denyReason } : {}),
    });
    if (!resolved) return false;
    peekProjector(id)?.resolveInteraction(toolCallId, approved ? 'approved' : 'denied', {
      // Only claimable when the words were actually carried to the scenario,
      // which is precisely when a reason was given.
      ...(opts?.denyReason !== undefined ? { reasonGiven: true } : {}),
      ...(opts?.answeredBy ? { answeredBy: opts.answeredBy } : {}),
    });
    return true;
  }

  /**
   * @inheritdoc
   *
   * Delivers an AskUserQuestion answer to the parked scenario and resolves the
   * projector's interaction. See {@link approveTool} for why both halves matter.
   */
  submitAnswers(
    id: string,
    toolCallId: string,
    answers: Record<string, string>,
    opts?: InteractionAnswerOptions
  ): boolean {
    if (!interactionGate.resolveAnswers(id, toolCallId, answers)) return false;
    peekProjector(id)?.resolveInteraction(toolCallId, 'answered', {
      ...(opts?.answeredBy ? { answeredBy: opts.answeredBy } : {}),
    });
    return true;
  }

  /**
   * @inheritdoc
   *
   * Delivers an MCP elicitation response to the parked scenario and resolves the
   * projector's interaction. An `accept` is recorded as `answered`; a decline or
   * a cancel is a refusal, and says so.
   */
  submitElicitation(
    id: string,
    interactionId: string,
    action: 'accept' | 'decline' | 'cancel',
    content?: Record<string, unknown>,
    opts?: InteractionAnswerOptions
  ): boolean {
    const resolved = interactionGate.resolveElicitation(id, interactionId, {
      action,
      ...(content !== undefined ? { content } : {}),
    });
    if (!resolved) return false;
    peekProjector(id)?.resolveInteraction(
      interactionId,
      action === 'accept' ? 'answered' : 'denied',
      { ...(opts?.answeredBy ? { answeredBy: opts.answeredBy } : {}) }
    );
    return true;
  }

  /** Test-mode scripts no addressable background tasks — nothing to stop. */
  async stopTask(_sessionId: string, _taskId: string): Promise<InterruptReceipt> {
    return { outcome: 'not-running', reason: 'no-open-turn', runtime: this.type };
  }

  /**
   * @inheritdoc
   *
   * The deterministic double for the two non-turn-opening dispositions
   * (spec `persistent-session-runtime` §2.3, task 4.4). Test-mode declares both
   * capabilities, and since DOR-1326 both ride the session's HELD process —
   * which is what makes the refusals below real rather than decorative.
   *
   * - `'steer'` needs two things, exactly as claude-code does: a held process to
   *   push into, and a turn already running to join. Missing either is
   *   `no-open-turn`, which the dispatcher tells apart for the person — a turn
   *   IS open and could not be joined reads `not-steerable`, no turn open reads
   *   `session-idle`. A session on the resume path therefore refuses a steer
   *   that would once have been accepted here, which is the whole point: that is
   *   the pairing DOR-1268 shipped and nothing above the unit layer could stage.
   *   The steered content SURFACES via the dispatcher's `turn_input` carrier, not
   *   here — a runtime never mints that event (it rides the open turn's stream).
   * - `'stage'` needs no open turn, and it asks exactly the question
   *   {@link canStageSession} answers, so the two can never disagree: a session
   *   that WOULD run its next turn on a held process is staged onto — warming it
   *   first if it holds none yet, which is what claude-code's own native stage
   *   does (`PersistentDispatch.stage` launches the pump before appending). The
   *   words go onto that process and the next scripted answer repeats them, so a
   *   browser can see the stage LANDED rather than that a receipt was emitted.
   *   A session that would NOT is refused as `unsupported`, which is the only
   *   refusal the server is allowed to fold — anything else would put a person's
   *   staged words on the queue, where they provoke a reply.
   *
   * Never throws for an ordinary refusal, per the `deliverIntoTurn` contract.
   *
   * @param sessionId - Target session.
   * @param content - The person's text, kept only by a stage onto a held process.
   * @param opts - The delivery mode and its correlation id.
   */
  async deliverIntoTurn(
    sessionId: string,
    content: string,
    opts: DeliverIntoTurnOpts
  ): Promise<RuntimeDeliveryResult> {
    if (opts.mode === 'stage') {
      // One question, asked the way `canStageSession` asks it. Gating on `holds`
      // instead diverged from that answer in two states this really reaches —
      // opted in before the first turn, and opted in after a reap — and the
      // server, told the session was stageable, would have queued the words
      // rather than folding them (see `ensureHeld`).
      if (!heldProcesses.ensureHeld(sessionId)) {
        return { delivered: false, reason: 'unsupported' };
      }
      heldProcesses.stage(sessionId, content);
      return { delivered: true };
    }
    // A steer needs the process AND a turn already running on it. `holds` rather
    // than `willHold` on purpose: a turn cannot be open on a session that holds
    // nothing (every turn on the held path begins by taking the process), so this
    // only ever refuses a session with no live turn to join.
    if (!heldProcesses.holds(sessionId) || !interactionGate.isOpen(sessionId)) {
      return { delivered: false, reason: 'no-open-turn' };
    }
    return { delivered: true };
  }

  /**
   * @inheritdoc
   *
   * Test-mode's steer rides the session's held process, so the honest answer is
   * the same question the dispatch path asks: will this session's next turn run
   * on one? A session that opted in is steerable before its first turn, and one
   * already holding a process stays steerable after the opt-in is turned off —
   * both mirroring claude-code's `PersistentDispatch.shouldDispatch`.
   *
   * Deliberately NOT {@link getSessionWarmth}: warmth is about this instant
   * (`warm` versus `running`), and an affordance offered only while a turn was
   * already open would flicker with the turn instead of describing the session.
   */
  canSteerSession(sessionId: string): boolean {
    return heldProcesses.willHold(sessionId);
  }

  /**
   * @inheritdoc
   *
   * The same question as {@link canSteerSession}, and here the same answer,
   * because both rides are the same ride: a stage appends to the held process,
   * so a session that will not run its next turn on one has nothing to append
   * to. `false` is not a refusal — the server folds the words into the next
   * dispatch and the person still sees "Added context for the next reply".
   *
   * {@link deliverIntoTurn}'s stage branch asks this SAME question rather than
   * "is a process held right now", so the two cannot disagree — the divergence
   * that would otherwise queue a staged message instead of folding it.
   */
  canStageSession(sessionId: string): boolean {
    return heldProcesses.willHold(sessionId);
  }

  /**
   * @inheritdoc
   *
   * `cold` for every session that holds no scripted process, including one this
   * runtime has never heard of.
   */
  getSessionWarmth(sessionId: string): SessionWarmth {
    return heldProcesses.warmth(sessionId);
  }

  /**
   * @inheritdoc
   *
   * Gives the scripted process back. Invisible to the person: the next message
   * boots a fresh one and answers the same way, which is what conformance C5
   * checks — and what the browser leg drives through
   * `POST /api/test/reap` to reach a warmth that went back to `cold` without
   * waiting out an idle window nothing can hurry.
   */
  async reapSession(sessionId: string): Promise<void> {
    heldProcesses.reap(sessionId);
  }

  /**
   * @inheritdoc
   *
   * Always `false`, and that is the honest answer rather than a stub: a
   * test-mode turn is bounded by the generator {@link sendMessage} hands back on
   * BOTH paths, so there is no way for one to outlive its stream and be left
   * open. The held process is bookkeeping, not a subprocess with an input stream
   * of its own — the thing that can strand a turn on the real pump does not
   * exist here.
   *
   * Implemented rather than omitted because declaring
   * `supportsPersistentSession` is what creates the obligation (conformance C8),
   * and because the server reads the ABSENCE of this method as "this runtime
   * cannot strand a turn" — which is true of test-mode and would then be
   * indistinguishable from a persistent runtime that forgot to wire it.
   */
  async settleOpenTurn(_sessionId: string): Promise<boolean> {
    return false;
  }

  /**
   * @inheritdoc
   *
   * Aborts the running scenario: every wait it is parked on rejects with
   * {@link ScenarioAborted}, which {@link sendMessage} turns into a terminal
   * `aborted_streaming` + `done` so the turn closes and the composer comes back.
   *
   * **Resolves the projector's pending interactions too**, exactly as
   * {@link approveTool}, {@link submitAnswers} and {@link submitElicitation} do.
   * Stopping a turn that is parked on an approval makes that card unanswerable —
   * the scenario waiting on it is gone — so leaving it in `pendingInteractions`
   * would strand an immortal card in every window's snapshot, answerable-looking
   * and answering only 409s. Resolved with NO outcome: nobody approved or denied
   * it, and claiming either would be a lie in the transcript.
   *
   * Answers `not-running` when no turn is open, which is the honest report — a
   * stop that arrives after a turn finished on its own is a race, not an error.
   *
   * **A stopped scripted turn is `closed`, not `acked`, by default** (spec
   * `runtime-interrupt-receipts` D10). `interactionGate.abort` is DorkOS ending
   * the scenario from the outside; nothing in the scripted turn acknowledges
   * anything, so reporting `acked` would make the one runtime the browser tests
   * trust the one runtime that lies.
   *
   * A test that needs a different ending **declares** it
   * (`POST /api/test/interrupt-outcome`), which is how the browser leg reaches
   * `acked`, `unconfirmed` and `failed` deterministically. A declared
   * `unconfirmed` or `failed` leaves the turn running, exactly as it would on a
   * runtime that genuinely could not confirm — the whole point is to stage the
   * shape, not to narrate over an abort that happened anyway.
   */
  async interruptQuery(sessionId: string): Promise<InterruptReceipt> {
    const notRunning: InterruptReceipt = {
      outcome: 'not-running',
      reason: 'no-open-turn',
      runtime: this.type,
    };
    const declared = declaredInterruptOutcome();
    // A declared `unconfirmed` or `failed` means the turn did NOT end, so the
    // abort is deliberately not performed: the test is staging the ending a
    // runtime that could not confirm would produce, and a turn that quietly
    // stopped underneath that copy would prove nothing about it.
    if (declared === 'unconfirmed' || declared === 'failed') {
      if (!interactionGate.isOpen(sessionId)) return notRunning;
      return {
        outcome: declared,
        reason: declared === 'failed' ? 'delivery-failed' : 'runtime-declined',
        runtime: this.type,
      };
    }
    // Read before the abort, which clears them.
    const pending = interactionGate.pendingInteractionIds(sessionId);
    if (!interactionGate.abort(sessionId)) return notRunning;
    const projector = peekProjector(sessionId);
    // Withdrawn, as a real runtime's abort reports it, so the tool row settles
    // rather than spinning on after the turn (DOR-3202).
    for (const interactionId of pending) projector?.resolveInteraction(interactionId, 'cancelled');
    return { outcome: declared ?? 'closed', runtime: this.type };
  }

  /**
   * @inheritdoc
   *
   * Live here is a scripted turn still open or a held scripted process. Each
   * picked session has its turn aborted and its process given back.
   */
  async endSessionsWhere(belongs: (session: LiveSessionRef) => boolean): Promise<string[]> {
    const ended: string[] = [];
    for (const sessionId of this.registry.ids()) {
      const open = this.isTurnOpen(sessionId) || interactionGate.isOpen(sessionId);
      const warm = heldProcesses.warmth(sessionId) !== 'cold';
      if (!open && !warm) continue;
      if (!picksSession(belongs, { sessionId, cwd: this.registry.get(sessionId)?.cwd })) continue;
      const receipt = await this.interruptQuery(sessionId);
      const released = heldProcesses.reap(sessionId);
      if (receipt.outcome === 'acked' || receipt.outcome === 'closed' || released) {
        ended.push(sessionId);
      }
    }
    return ended;
  }

  /**
   * @inheritdoc
   *
   * Built ENTIRELY from the DorkOS-owned projection: completed `messages` are
   * reconstructed from the EventLog (the injected loader — "own the boundary,
   * not the bytes", ADR-0263), and the live turn/status/pending/cursor come
   * from the same projector. No JSONL, no native transcript.
   */
  async getSessionSnapshot(ctx: SessionOpts, sessionId: string): Promise<SessionSnapshot> {
    const projector = getOrCreateProjector(sessionId, ctx.cwd, { persist: 'history' });
    return projector.buildSnapshot(() =>
      Promise.resolve(reconstructHistoryFromEvents(projector.replayFrom(0)))
    );
  }

  /**
   * @inheritdoc
   *
   * Delegates to the projector's resumable seq'd stream — the SAME projector
   * the trigger path feeds (`triggerTurn` → `feedProjector`), so `/events`
   * serves a test-mode turn through exactly the code path the Claude adapter
   * uses. Throws {@link StaleResumeCursorError} eagerly via the projector's
   * cursor validation.
   */
  subscribeSession(
    ctx: SessionOpts,
    sessionId: string,
    sinceCursor?: number,
    signal?: AbortSignal
  ): AsyncIterable<SessionEvent> {
    return getOrCreateProjector(sessionId, ctx.cwd, { persist: 'history' }).subscribe(
      sinceCursor,
      signal
    );
  }

  /**
   * @inheritdoc
   *
   * The registry answers directly here: test-mode keys its projectors by the
   * DorkOS session id and holds no second id to resolve through, so this reads
   * the same entry {@link subscribeSession} binds to. Peek-only — asking which
   * counter serves a session must not mint one, and the fresh projector a
   * subsequent subscribe would mint refuses every cursor above 0 anyway.
   */
  streamGeneration(_ctx: SessionOpts, sessionId: string): string {
    return streamGenerationOf(peekProjector(sessionId));
  }

  /**
   * @inheritdoc
   *
   * Emits the tracked-session inventory then live upserts from the in-memory
   * registry — NO filesystem watch, proving the list contract is satisfiable
   * without any native store. `session_status` liveness is not emitted here:
   * it fans out runtime-neutrally from the projector via the session-list
   * broadcaster, same as every runtime.
   */
  subscribeSessionList(_ctx: SessionOpts): AsyncIterable<SessionListEvent> {
    return this.registry.subscribe();
  }
}

/**
 * The synthesized MCP status for one injected managed server: http/sse reads
 * `connected` once a bearer is injected (OAuth signed in) and `needs-auth`
 * otherwise; stdio needs no token and is always `connected`. See
 * {@link TestModeRuntime.getMcpStatus}.
 *
 * @param connection - The injected connection from the managed-server resolver.
 */
function mcpStatusFor(connection: McpAppServerConnection): McpServerEntry['status'] {
  if (connection.transport === 'stdio') return 'connected';
  return hasBearerHeader(connection.headers) ? 'connected' : 'needs-auth';
}

/**
 * Whether a header map carries a non-empty `Authorization: Bearer` (case-insensitive key).
 *
 * "Non-empty" means the TOKEN, not the header: a bare `'Bearer '` passes
 * `startsWith` and would otherwise report a server as connected on a header
 * carrying no credential at all. Not reachable through the injection path today
 * — the OAuth engine injects a token or no header — but the docblock said
 * non-empty and the check did not, and the next caller reads the docblock.
 */
function hasBearerHeader(headers: Record<string, string> | undefined): boolean {
  if (!headers) return false;
  const prefix = 'Bearer ';
  return Object.entries(headers).some(
    ([key, value]) =>
      key.toLowerCase() === 'authorization' &&
      value.startsWith(prefix) &&
      value.length > prefix.length
  );
}
