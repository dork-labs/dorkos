import type { Query } from '@anthropic-ai/claude-agent-sdk';
import type {
  StreamEvent,
  PermissionModeId,
  EffortLevel,
  UiState,
  ContextUsage,
  UsageStatus,
} from '@dorkos/shared/types';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { PendingInteraction } from './messaging/interaction-wait.js';
import { createToolResultImageState, type ToolResultImageState } from './tool-result-images.js';
import type { ClaudeConnectorTurnContext } from './connector-turn-context.js';
import type { UsageLedger } from './sdk/turn-usage.js';

/** Input-side token usage of a single model request (one API round-trip). */
export interface RequestUsage {
  /** Fresh, uncached input tokens. */
  inputTokens: number;
  /** Tokens served from the prompt cache. */
  cacheReadTokens: number;
  /** Tokens written to the prompt cache. */
  cacheCreationTokens: number;
}

/** In-memory state for an active agent session. */
export interface AgentSession {
  sdkSessionId: string;
  /**
   * Epoch ms of the session's last sign of life: its creation, a turn's start,
   * and every frame of a turn's main thread doing work (`isTurnActivity`,
   * DOR-2705). Record eviction measures idle time and a running turn's silence
   * from here.
   */
  lastActivity: number;
  /**
   * The mode this session runs under — any id a runtime declared, not only a
   * name from the shared enum (DOR-885). A session persisted in a mode this
   * runtime has since retired still loads and runs; the id is checked into the
   * SDK's narrower vocabulary where a query is actually built
   * (`messaging/launch-resolver.ts`), and nowhere earlier.
   */
  permissionMode: PermissionModeId;
  /**
   * The model Auto was CONFIRMED to work on at this session's last launch
   * (`''` for the SDK's default model), or undefined when it was not.
   *
   * `permissionMode` can read `'auto'` while the turn runs at `'default'`: the
   * launcher coerces Auto down for a model that cannot do it, per query, and
   * deliberately leaves the stored choice alone (`messaging/launch-resolver.ts`).
   * Anything that needs the mode the turn REALLY runs at — `session_start`'s
   * ceiling — reads this beside `permissionMode` and `model`, and counts Auto
   * only when this names the session's current model. Written by the launcher
   * on every launch; never by a person.
   */
  autoModeConfirmedFor?: string;
  model?: string;
  effort?: EffortLevel;
  fastMode?: boolean;
  cwd?: string;
  /** Connector authority for the active DorkOS turn, never the warm process. */
  connectorTurn?: ClaudeConnectorTurnContext;
  /**
   * Whether nobody can answer an approval card inside the CURRENT turn
   * (`MessageOpts.unattendedApprovals`). Assigned on every send, so it always
   * describes the turn in flight; the in-session hold reads it at call time.
   */
  unattendedApprovals?: boolean;
  /**
   * The Claude Code account this session belongs to: the absolute Claude CONFIG
   * directory its transcript lives under (`~/.claude`, `~/.claude2`, …). Not
   * `cwd`, which is the working directory — the two are unrelated paths.
   *
   * Resolved from disk, never chosen: a session's transcript exists under exactly
   * one account, and only that account can resume it, so this is the account the
   * next turn must run and bill on regardless of which one is currently active
   * (spec `claude-code-accounts` D3). Set by `SessionStore.ensureForMessage` from
   * the transcript probe it already performs.
   *
   * UNDEFINED means unknown, which is the honest answer in two cases: a session
   * with no transcript yet (a brand-new session runs on the ACTIVE account — that
   * is what makes it the active one), and a transcript no registered account
   * holds. A consumer must treat undefined as "use the active account", never as
   * a reason to fail.
   */
  accountRoot?: string;
  /**
   * The Claude root the most recent launch RESOLUTION on this session settled on
   * — `session.accountRoot` when disk had already decided, otherwise whatever the
   * launch ladder picked (`resolveLaunch`, ADR 260821-205323).
   *
   * "Settled on", not "ran on", and the difference is real: `resolveLaunch` also
   * runs on the pump's compare path, where the dispatch it was resolving can
   * still be refused before any process is spoken to. So this is the account the
   * next launch of this session WOULD use, which the account it last ran on can
   * only differ from while a dispatch is being refused — and a refused dispatch
   * produces no turn, so it produces no edge for the watch to mis-credit either.
   *
   * **Deliberately a second field, and never written back to
   * {@link accountRoot}.** That one is disk-derived truth, and its presence is
   * the ladder's only gate (spec `billing-account-ladder` invariant 5) — setting
   * it from a ladder result would pin a session to an account before any
   * transcript existed, so a launch that died before writing one could never be
   * retried onto the account a person then picked.
   *
   * What it is FOR is the question `AgentRuntime.getSessionAccount` answers:
   * which credential did this turn use? The sign-in watch keys its episodes on
   * that, so a clean turn on a healthy account cannot clear a condition a dead
   * one raised. Undefined until the first launch this process resolved for the
   * session, which reads as "not known here" and costs only the account
   * distinction, never the notice.
   */
  launchedAccountRoot?: string;
  /** Billing observed from this SDK process's init, never a preference/env prediction. */
  sdkReportedBilling?: { root: string; perToken: boolean };
  /** Positively validated final default/credits route for this launch; other routes stay unknown. */
  validatedRecoveryRoute?: { root: string; inference: 'credits' | 'own-account' };
  /** Exact terminal dispatch authority; cleared before the next dispatched turn. */
  priorServerFailure?: {
    dispatchId: string;
    entryId: string;
    root: string;
    inference: 'credits' | 'own-account';
    billing: 'subscription' | 'per-token';
  };
  /**
   * How many session timers (CronCreate, ScheduleWakeup, /loop) the CLI said
   * were pending at its last turn end, read off the Stop hook's
   * `session_crons` (DOR-2717). A timer lives inside the CLI and is no
   * background task, so this is the only place it shows; the warm process is
   * held while it is non-zero so the timer is not killed before it fires.
   * Undefined until a turn has ended on this process.
   */
  pendingTimers?: number;
  /**
   * True when the last launch this process resolved billed per token: its
   * final environment carried an API key or gateway token (stored, credits, or
   * inherited), or the binary's session-init `apiKeySource` said so, which
   * overrides the environment's guess. Such a session's `usage` is
   * its own pay-as-you-go cost, never its folder's subscription windows (spec
   * `claude-account-fleet` §6 U). Undefined until the first launch here.
   */
  launchedPerToken?: boolean;
  /** True once the first SDK query has been sent (JSONL file exists) */
  hasStarted: boolean;
  /**
   * True when a failed resume restarts this session as new. Its id already
   * names a transcript the resume could not load, so the SDK mints a fresh id
   * rather than writing the new conversation into that file. Every other new
   * session launches under the id DorkOS handed out (DOR-2712).
   */
  mintsFreshSdkSessionId?: boolean;
  /**
   * True when nobody is watching this session — a run the SCHEDULER started on
   * its own timer.
   *
   * Read by the three interactive handlers
   * (`messaging/interactive-handlers.ts`): a tool approval, a question or an MCP
   * elicitation raised in such a session is refused the moment it is raised,
   * with a constant reason telling the model nobody is there and to report what
   * it skipped. No card is pushed and no wait is armed, because a wait is a
   * promise that somebody will come back (spec
   * `unattended-session-permission-prompts`, superseding the ten-minute arm of
   * `ask-parks-on-timeout` §7).
   *
   * A "Run now" a person clicked is NOT this — see the same field on
   * `InteractiveSession` in `messaging/interaction-wait.ts` for the full rule.
   */
  unattended?: boolean;
  /**
   * True while THIS turn has nobody to ask (`MessageOpts.unattended`): the
   * same refusal as {@link unattended}, assigned on every send so it never
   * outlives the turn that asked for it.
   */
  unattendedTurn?: boolean;
  /**
   * The loosest level THIS turn may run at (`MessageOpts.permissionCeiling`),
   * assigned on every send so it never outlives the turn that carried it. Read
   * through `turnPermissionMode` (`turn-permission.ts`), never on its
   * own.
   */
  turnPermissionCeiling?: TurnPermissionCeiling;
  /** The turn in flight's run record id (`MessageOpts.runId`), when it has one. */
  turnRunId?: string;
  /**
   * The mode THIS turn starts from in place of {@link permissionMode}: its
   * agent's level, for a chat that follows its agent up
   * (`MessageOpts.levelPermissionMode`, DOR-3175). Assigned on every send and
   * never stored; read through `turnPermissionMode`, never on its own.
   */
  turnLevelMode?: string;
  /**
   * THIS turn's schedule-approved rules (`MessageOpts.taskApprovedAllow`), assigned on every send
   * so a later turn never inherits them. Only the exact connector reads among them are read
   * (`approved-connector-reads.ts`, DOR-4832).
   */
  turnApprovedAllow?: readonly string[];
  /**
   * The ceiling background work an earlier ceilinged turn started still runs
   * under, while it may be running in this session's warm process. Unlike
   * {@link turnPermissionCeiling} it outlives its turn; owned by the warm-process
   * dispatcher (`warm-ceiling.ts`) and read by the tool gate through
   * `gatePermissionMode`, never by the launch.
   */
  backgroundPermissionCeiling?: TurnPermissionCeiling;
  /**
   * The system-prompt append this session's warm process was launched with,
   * set by the pump's launcher at the moment it hands it to the SDK. A warm
   * process keeps it for every later turn, so a turn's context record reads it
   * here rather than the append the turn resolved. `recorded` is false until a
   * turn's record has claimed it, which is how that turn says it rode along.
   */
  liveSystemAppend?: { text: string; recorded: boolean };
  /** True when auto-created by updateSession — sendMessage should check transcript before first query. */
  needsTranscriptCheck?: boolean;
  /**
   * How many times a started session with no known account looked for its
   * transcript and did not find it (DOR-2065). Bounds the retry, so a
   * transcript that is never found is not looked for on every message.
   */
  accountRootProbeMisses?: number;
  /**
   * Wire `uuid` of the last MAIN-THREAD assistant message this session produced
   * (SDK `SDKAssistantMessage.uuid`; subagent messages are excluded). Used to
   * anchor the NEXT turn's resume via `options.resumeSessionAt` so the CLI's
   * resume-interrupt classifier never sees a trailing bookkeeping attachment
   * (e.g. a Stop-hook `hook_success` entry) as an interrupted turn and injects a
   * synthetic "Continue from where you left off." turn before the real prompt.
   * Undefined on a fresh session, a cold (post-restart) resume, or a turn that
   * produced no assistant message — all of which fall back to a plain resume.
   * See `message-sender.ts`.
   */
  lastAssistantUuid?: string;
  /** Active SDK query object — used for mid-stream control (setPermissionMode, setModel) */
  activeQuery?: Query;
  /**
   * How many background tasks (helpers, Monitors, Workflows, shells…) the
   * running resume-path turn has live (DOR-2717), read off that
   * turn's own liveness tracker; undefined between turns and on the warm path,
   * whose pump answers instead. What `isHelperWorking` asks on this path
   * (DOR-2681). A getter, not a count, so the answer is never stale.
   */
  liveHelperCount?: () => number;
  /**
   * When the latest turn started, on the awake clock (`performance.now()`),
   * which stops while the machine sleeps. Set on both paths. The resume path
   * measures its background-work ceiling from it (DOR-2717), and record
   * eviction measures the absolute turn limit from it (DOR-2705).
   */
  turnStartedAwake?: number;
  /** Last completed SDK query — persisted after streaming for post-stream control (reloadPlugins). */
  lastQuery?: Query;
  /**
   * Queries whose stdin DorkOS has already ended — the held prompt was closed,
   * so that CLI subprocess can no longer receive anything DorkOS writes,
   * control requests included (`messaging/stdin-hold.ts`).
   *
   * A SET keyed by the query, not a single slot and not a flag, for two reasons
   * that both come from overlapping turns sharing one session (DOR-1088): an
   * outgoing turn closing its own stdin must not make its successor's healthy
   * query look deaf, and an older turn settling LATE must not overwrite a
   * record the newer one already wrote. Weak, so a retired query is collected
   * with everything else that referenced it and nothing has to be cleared.
   *
   * Read by `interruptGivenQuery`, which closes such a query at once rather
   * than awaiting an ack that can never arrive (DOR-1244).
   */
  stdinEndedQueries?: WeakSet<Query>;
  /**
   * Queries a DorkOS Stop has been aimed at — `interruptQuery`, the room halt,
   * the stall watchdog, a Stop during launch. Recorded before the interrupt is
   * even attempted, so a Stop still in flight when the stream ends still counts.
   *
   * Same shape and the same reasons as {@link stdinEndedQueries}. Read by the
   * send loop, which uses it to settle a turn that was stopped rather than
   * finished as `interrupted` instead of idle (DOR-1244).
   */
  stoppedQueries?: WeakSet<Query>;
  /**
   * Background tasks this turn's own tool calls started and that have not
   * settled: a `run_in_background` shell, or a foreground one the CLI moved to
   * the background past its timeout. A CLI interrupt does not end them, so a
   * Stop ends each by its task id (DOR-3285). Reset when a turn starts. Each
   * id maps to its shell command, or `''` when the command is not known.
   */
  turnTaskIds?: Map<string, string>;
  /**
   * Background tasks a Stop could not end, task id to command (DOR-3285). NOT
   * reset per turn: the task outlives its turn, and its later end is what
   * tells the stopped turn's line that it is over (`work_left_ended`).
   */
  leftRunningTasks?: Map<string, string>;
  /**
   * The command of each recent `Bash` tool call, by tool-use id, so the task it
   * starts can carry its command (DOR-3285): the CLI's `task_started` names the
   * tool call but not the command. Bounded, and consumed by `task_started`.
   */
  toolCommandsById?: Map<string, string>;
  pendingInteractions: Map<string, PendingInteraction>;
  eventQueue: StreamEvent[];
  eventQueueNotify?: () => void;
  /**
   * Wall time of the last operator/DorkOS-initiated `interruptQuery` or
   * `stopTask`. A CLI interrupt sentinel arriving shortly after this is
   * legitimate fallout from the stop, not a phantom (DOR-1087). Cleared when
   * the stop provably failed and at the start of each new turn.
   */
  interruptRequestedAt?: number;
  /**
   * Memory file paths surfaced by the SDK for this session (SDK 0.2.105+).
   * Populated when `system/memory_recall` events arrive; aggregated across the session.
   */
  memoryPaths?: string[];
  /**
   * Input-side token usage of the most recent main-thread (non-subagent) model
   * request, captured from each completed `assistant` message as it streams. The
   * last value before the `result` reflects the current context-window
   * occupancy — unlike `result.modelUsage`, which sums every request in the turn
   * and so over-counts on multi-tool-call turns. Subagent messages are excluded
   * (their usage is a separate context). See `result-event-mapper.ts`.
   */
  lastRequestUsage?: RequestUsage;
  /**
   * The model the most recent main-thread `assistant` message named. The
   * `result`'s `modelUsage` lists helper models beside it, so this picks the
   * entry whose context window the conversation actually has.
   */
  lastRequestModel?: string;
  /**
   * Last subscription usage observed on a `rate_limit_event` (utilization,
   * window label, reset time, health). Held so a cost-only `result`
   * `session_status` can re-attach the known subscription fields and the merged
   * Usage & cost status item does not flicker between `kind`s. Undefined until
   * the first rate-limit signal (e.g. an API-key session never sets it).
   */
  lastSubscriptionUsage?: UsageStatus;
  /**
   * Whether this turn already reported a usage limit (spec
   * `claude-account-fleet` D4: one limit status per turn). Reset at turn start.
   */
  limitReportedThisTurn?: boolean;
  /** Structured SDK evidence for this turn only; never a recovery authorization. */
  serverErrorEvidence?: { notices: string[]; vetoed: boolean };
  /**
   * The window a `rejected` `rate_limit_event` named during this turn, whether
   * or not extra usage covered it, so a `rate_limit` error that follows reports
   * that window rather than a guess. Reset at turn start.
   */
  rejectedLimitThisTurn?: { window: string; resetsAt: string | null };
  /**
   * The SDK's running usage totals as of this session's last `result`, keyed by
   * model: the baseline a turn's own usage is the difference from, because
   * `result.modelUsage` is a running total, not one turn's figure (see
   * `sdk/turn-usage.ts`). Seeded EMPTY when a query starts a brand-new
   * transcript (`system-event-mapper.ts`, on `init`); left undefined for a
   * resumed session until its first result, which then reports no per-turn
   * figure rather than the whole history as one turn.
   */
  usageLedger?: UsageLedger;
  /**
   * Authoritative context-usage breakdown from the SDK's `getContextUsage()`,
   * fetched at turn end while the subprocess is held alive (see message-sender).
   * Consumed by the result-event mapper to emit the rich `context_usage` event;
   * falls back to a self-computed total when unset (fetch failed or timed out).
   * Reset at the start of each turn.
   */
  contextBreakdown?: ContextUsage;
}

/**
 * Mutable tool tracking state passed by reference into the event mapper.
 *
 * It also carries the turn's MEDIA bookkeeping ({@link ToolResultImageState}):
 * a picture arrives inside a `tool_result`, so the object that already
 * correlates tool ids across a turn is the one that has to hold it. Storing
 * bytes is I/O and the mapper does none, so what lands here is an intent that
 * `media-capture.ts` drains from the turn loop.
 */
export interface ToolState extends ToolResultImageState {
  inTool: boolean;
  currentToolName: string;
  currentToolId: string;
  taskToolInput: string;
  inThinking: boolean;
  thinkingStartMs: number;
  /** Lookup table mapping tool_use block IDs to tool names for result correlation. */
  toolNameById: Map<string, string>;
  /** Tool IDs whose results were already delivered via tool_use_summary. */
  resolvedResultIds: Set<string>;
  /** Tool IDs that received at least one input_json_delta during streaming. */
  toolInputReceived: Set<string>;
  appendTaskInput: (chunk: string) => void;
  resetTaskInput: () => void;
  setToolState: (tool: boolean, name: string, id: string) => void;
}

/**
 * Whether DorkOS aimed a Stop at this query — the intent half of the two-part
 * gate on a stopped turn's error frame (DOR-1320).
 *
 * Reads {@link AgentSession.stoppedQueries}, which is written BEFORE the
 * interrupt is even attempted, so a Stop still in flight when the turn's stream
 * ends already counts. Matched by query identity rather than per session: the
 * resume path can have two turns overlapping on one session (DOR-1088), and an
 * outgoing turn's Stop must not condemn its successor.
 *
 * **Per-turn only because the caller keeps it so.** One query is one turn on the
 * resume path; a pump runs many turns on ONE query, so it clears its query out
 * of the record at every dispatch — without which a single Stop would mark
 * every later turn on that warm process as stopped (`persistent-dispatch.ts`).
 *
 * @param session - The session holding the stop record
 * @param query - The query running the turn in question, if there is one
 */
export function stopWasAimedAt(session: AgentSession, query: Query | undefined): boolean {
  return query !== undefined && session.stoppedQueries?.has(query) === true;
}

/** Create a fresh ToolState instance for a streaming loop. */
export function createToolState(): ToolState {
  let inTool = false;
  let currentToolName = '';
  let currentToolId = '';
  let taskToolInput = '';
  let inThinking = false;
  let thinkingStartMs = 0;
  const toolNameById = new Map<string, string>();
  const resolvedResultIds = new Set<string>();
  const toolInputReceived = new Set<string>();
  const media = createToolResultImageState();
  return {
    ...media,
    get inTool() {
      return inTool;
    },
    get currentToolName() {
      return currentToolName;
    },
    get currentToolId() {
      return currentToolId;
    },
    get taskToolInput() {
      return taskToolInput;
    },
    get inThinking() {
      return inThinking;
    },
    set inThinking(v: boolean) {
      inThinking = v;
    },
    get thinkingStartMs() {
      return thinkingStartMs;
    },
    set thinkingStartMs(v: number) {
      thinkingStartMs = v;
    },
    toolNameById,
    resolvedResultIds,
    toolInputReceived,
    appendTaskInput: (chunk: string) => {
      taskToolInput += chunk;
    },
    resetTaskInput: () => {
      taskToolInput = '';
    },
    setToolState: (tool: boolean, name: string, id: string) => {
      inTool = tool;
      currentToolName = name;
      currentToolId = id;
    },
  };
}
