/**
 * The app-server transport: Codex turns on a long-lived `codex app-server`
 * per Codex home (spec `codex-app-server-transport` §4–§9, ADR 261005-113107).
 *
 * One turn: acquire the home's process (pool), make sure the session's thread
 * is loaded with the right config (loader), attach the turn's connector
 * binding to the thread key, `turn/start`, map the turn's notifications until
 * ITS `turn/completed`, detach. Exactly one `done` on every path: completion,
 * failure, interrupt, a stop Codex never confirms, a refused start, or the
 * process going away.
 *
 * **The joining trap.** `turn/start` on a thread with an open turn silently
 * steers into it. DorkOS serialises turns per session, so this transport keeps
 * its own map of open turns and refuses a second one locally (error + done,
 * nothing sent); if a response nevertheless names a turn already open, that is
 * an invariant breach, logged, and the generator ends with an error.
 *
 * **Approvals (spec §10).** `on-request` for every mode but full access, so
 * Codex stops and asks; each server request becomes a card in the open turn
 * (`app-server/server-requests.ts`), answered only by a person. A heavy
 * command's ask first waits for the machine's line (`app-server/load-gate-hold.ts`,
 * DOR-4209); a command Codex runs without asking takes a slot while it runs, and a new
 * reply waits to start on a busy computer while Codex commands hold slots
 * (`app-server/running-commands.ts`, DOR-4743).
 *
 * **Work that outlives the turn (spec §12).** A background command or helper
 * agent still running at `turn/completed` is tracked
 * (`app-server/background-work.ts`); its late completion is shown in the open
 * turn, or handed to the runtime as one coalesced wake.
 *
 * @module services/runtimes/codex/transport/app-server-transport
 */
import { recordMountTargets } from '../policy/mount-target-ledger.js';
import { CodexLaunchModels, type PreparedLaunchModel } from '../app-server/launch-model.js';
import type { InterruptReceipt, StreamEvent } from '@dorkos/shared/types';
import type {
  DeliverIntoTurnOpts,
  RuntimeDeliveryResult,
  SessionEndReason,
  SessionWarmth,
} from '@dorkos/shared/agent-runtime';
import { logger } from '../../../../lib/logger.js';
import type { ConnectorRuntimeTools } from '../../connector-tools.js';
import type { CreditsRelay } from '../../../core/cloud/credits-relay.js';
import { keepAwakeService } from '../../../core/keep-awake/index.js';
import { CreditsUnavailableError } from '../../../core/cloud/credits-protocols.js';
import { creditsCodexHome } from '../codex-home.js';
import { buildSteerText } from '../turn-input.js';
import { stopCommands, stopTasks } from './command-tree.js';
import {
  endChatBackground,
  endChatsIn,
  interruptHelperTurn,
  stopSessionBackground,
} from './stop-background-work.js';
import {
  CodexAppServerPool,
  codexAppServerPool,
  type CodexAppServerProcess,
} from '../app-server/process-pool.js';
import {
  CodexThreadLoader,
  type LoadedThread,
  type ThreadLoadInput,
} from '../app-server/thread-loader.js';
import { ThreadChannel, turnIdOf, type TurnSink } from '../app-server/thread-channel.js';
import { AppServerTurnMapper } from '../app-server/notification-mapper.js';
import { mergeRateLimits, rateLimitsToRolloutShape } from '../app-server/rate-limits.js';
import { codexTurnParams, EventQueue } from '../app-server/turn-parts.js';
import { CODEX_APP_SERVER_CAPABILITIES } from '../runtime-constants.js';
import {
  BACKGROUND_CEILING_MS,
  CodexBackgroundWork,
  type BackgroundCompletion,
  type BackgroundTask,
  type BackgroundWake,
  type CeilingStop,
} from '../app-server/background-work.js';
import { CodexProcessExitedError, isCodexRpcError } from '../app-server/protocol/errors.js';
import type { ServerNotification, ServerRequest } from '../app-server/protocol/methods.js';
import {
  CodexServerRequestBroker,
  logRefusedServerRequest,
  mapServerRequest,
  requestTurnView,
  type ServerRequestTurnView,
} from '../app-server/server-requests.js';
import { CodexHeavyAsks, requestTurn, type HeavyAskDeps } from '../app-server/load-gate-hold.js';
import type {
  CodexCompactRequest,
  CodexTransport,
  CodexTurnRequest,
  CodexTurnTools,
} from './codex-transport.js';
import { prepareCodexFilePolicy } from './prepare-file-policy.js';
import { acquireCodexProcess, personalProcessCurrent } from './acquire-codex-process.js';
import { failedCompaction, failedSetup, failedStart } from './app-server-turn-failures.js';
import { threadKeyTurn } from './thread-key-turn.js';
import { RUNTIME_STOP_ACK_TIMEOUT_MS } from '../../shared/timing/stop-ack.js';

/**
 * How long a compaction may take to open its turn once Codex accepted it.
 * `thread/compact/start` answers `{}` and the `turn/started` follows within
 * milliseconds (verified on 0.154); this only bounds a binary that never sends
 * one, so the person is told rather than left watching a bar.
 */
export const APP_SERVER_COMPACTION_START_MS = 10_000;

/**
 * How long a compaction that never opened its turn is watched for. Codex
 * already accepted it, so a `turn/started` may still come; one that does in
 * this window is stopped (it would otherwise run unseen, and on credits be
 * billed unseen) rather than left for the next prompt to collide with.
 */
export const STRAY_COMPACTION_WATCH_MS = 5 * 60_000;

/** The copy when there is no conversation for a compaction to summarize. */
export const NOTHING_TO_SUMMARIZE_COPY = 'There is nothing to summarize yet.';

/** The copy when Codex no longer has the conversation a compaction was asked for. */
export const CONVERSATION_GONE_COPY = 'Codex no longer has this chat, so it can’t be summarized.';

/** The copy when Codex accepted a compaction but never started it. */
export const COMPACTION_NOT_STARTED_COPY = 'Codex did not start the summary. Try again.';

/** A compaction loads no tools: it sends no prompt and calls nothing. */
const NO_TOOLS: CodexTurnTools = {
  agentTokenEnv: {},
  managed: { servers: {}, env: {} },
  dorkosTools: null,
  connectorTools: null,
};

/** Dependencies of {@link AppServerCodexTransport}. */
export interface AppServerTransportOptions {
  /** Fake-host tests have no native mount targets; production always enables this. */
  readonly mountTargets?: false;
  /** The connector listener's tools and thread keys, once boot installed them. */
  readonly connectorTools: () => ConnectorRuntimeTools | undefined;
  /** The credits relay, when boot started one. */
  readonly creditsRelay?: () => CreditsRelay | undefined;
  /** The pool; defaults to the process-wide one. */
  readonly pool?: CodexAppServerPool;
  /** Process environments; default to the projected Codex turn environment. */
  readonly environment?: {
    readonly person: () => Record<string, string>;
    readonly credits: () => Record<string, string>;
  };
  /** Bound on a stop's acknowledgement. */
  readonly stopAckMs?: number;
  /** Bound on a compaction's turn opening (tests). */
  readonly compactionStartMs?: number;
  /** Realpath seam for the loader. */
  readonly realpath?: (path: string) => string;
  /** The countdown an approval, question or elicitation card shows. */
  readonly interactionCountdownMs?: number;
  /** When an unanswered request is declined (default: the park ceiling). */
  readonly interactionExpireMs?: number;
  /**
   * The machine-wide load gate a heavy command's ask waits in and a running one is counted in
   * (tests; the server's own otherwise).
   */
  readonly loadGate?: HeavyAskDeps;
  /** Background-work timings (tests). */
  readonly backgroundWork?: {
    readonly coalesceMs?: number;
    readonly ceilingMs?: number;
  };
}

interface OpenTurn {
  readonly sessionId: string;
  /** A compaction, not a prompt: nothing can be steered into it. */
  readonly compaction: boolean;
  readonly process: CodexAppServerProcess;
  readonly threadId: string;
  turnId: string | undefined;
  /** Resolves with the turn's terminal status once `turn/completed` arrives. */
  readonly completed: Promise<string>;
  readonly markCompleted: (status: string) => void;
  /** Ends the generator early (a stop Codex never confirmed). */
  readonly abandon: () => void;
  /** Set when DorkOS gave up waiting on a stop: Codex may still be running it. */
  abandoned: boolean;
  /** Set when this turn's own terminal (or the process's end) was seen. */
  sawTerminal: boolean;
  interrupting: Promise<InterruptReceipt> | undefined;
  /** Push events into the turn (a server request's card). */
  deliver: (events: StreamEvent[]) => void;
  /** What the turn has seen, for a card about one of its tools. */
  view: ServerRequestTurnView;
  /** How many helper agents the turn has running. */
  helpers: () => number;
  /** When the turn opened, in awake time. */
  readonly openedAt: number;
}

/** A turn DorkOS stopped waiting on that Codex has not reported finished. */
interface LingeringTurn {
  readonly turnId: string;
  readonly process: CodexAppServerProcess;
  /** How many turns were refused because of it so far. */
  refusals: number;
  /** Stops listening for the process's exit. */
  readonly stopWatching: () => void;
}

/**
 * Refusals of a new turn (`turn_stopping`) before DorkOS gives up on a turn
 * Codex will not stop and reloads just that thread as a fork instead.
 */
const LINGERING_REFUSAL_LIMIT = 3;

/** Codex turns on `codex app-server`. */
export class AppServerCodexTransport implements CodexTransport {
  readonly kind = 'app-server' as const;
  /** What this transport adds over exec (spec §14): warmth, approvals, questions. */
  readonly capabilities = CODEX_APP_SERVER_CAPABILITIES;

  private readonly pool: CodexAppServerPool;
  private readonly loader: CodexThreadLoader;
  private readonly stopAckMs: number;
  private readonly compactionStartMs: number;
  /**
   * The context size each thread's last turn on this server ended at, by
   * thread id: what a compaction that runs next starts from. A property of
   * the conversation, not of the process holding it, so it outlives a
   * restarted process. One number per thread, never evicted (the same trade
   * as `CodexContextGate`): forgetting one costs only the "before" figure on
   * that thread's next summary.
   */
  private readonly contextTokens = new Map<string, number>();
  /** One routed subscription per loaded (process, thread). */
  private readonly channels = new Map<string, ThreadChannel>();
  /** Open turns, by thread id: the joining-trap guard. */
  private readonly openByThread = new Map<string, OpenTurn>();
  /** Open turns, by session. */
  private readonly openBySession = new Map<string, OpenTurn>();
  /**
   * Turns DorkOS stopped waiting on (an unconfirmed stop) that Codex has not
   * yet reported finished, by thread. A new `turn/start` on such a thread
   * would silently join it, so the next turn re-sends the stop and waits.
   */
  private readonly lingering = new Map<string, LingeringTurn>();
  /**
   * Compactions Codex accepted whose turn never opened in time, by thread:
   * the first `turn/started` seen there becomes a lingering turn and is
   * stopped (see {@link STRAY_COMPACTION_WATCH_MS}).
   */
  private readonly strayCompactions = new Map<
    string,
    { readonly process: CodexAppServerProcess; readonly until: number; waited: boolean }
  >();
  /** Last full rate-limit reading per person-home process. */
  private readonly rateLimits = new Map<string, unknown>();
  /** Relay keys per credits process, revoked when it stops. */
  private readonly relayKeys = new Map<string, { baseUrl: string; key: string }>();
  /** Personal model selection and reporting, independent of turn routing. */
  private readonly launchModels = new CodexLaunchModels((p) =>
    personalProcessCurrent(p, this.options)
  );
  /** Config warnings to say once, per process, in its next turn. */
  private readonly pendingWarnings = new Map<string, string[]>();
  private readonly watched = new WeakSet<CodexAppServerProcess>();
  /** Approvals, questions and elicitations waiting on a person (spec §10). */
  private readonly requests: CodexServerRequestBroker;
  /**
   * Heavy commands' asks waiting for the machine's line, before any card (DOR-4209), and the
   * heavy commands running, counted in it (`running`, DOR-4743).
   */
  private readonly heavyAsks: CodexHeavyAsks;
  /** Background terminals and helper agents that outlive their turn (spec §12). */
  private readonly background: CodexBackgroundWork;
  /** Where a wake goes; the runtime installs it with {@link onWake}. */
  private wakeListener: ((wake: BackgroundWake) => boolean) | undefined;
  /** Told when a pending wake was dropped without opening a turn. */
  private readonly gateListeners = new Set<(sessionId: string) => void>();
  /** The live process for a key, as `command-tree.ts` asks for it. */
  private readonly hostOf = (key: string) => this.liveProcess(key);

  /**
   * Construct the transport.
   *
   * @param options - Collaborators and seams.
   */
  constructor(private readonly options: AppServerTransportOptions) {
    this.pool = options.pool ?? codexAppServerPool;
    this.pool.onBeforeShutdown(() => this.stopCommandsForShutdown());
    this.stopAckMs = options.stopAckMs ?? RUNTIME_STOP_ACK_TIMEOUT_MS;
    this.compactionStartMs = options.compactionStartMs ?? APP_SERVER_COMPACTION_START_MS;
    this.requests = new CodexServerRequestBroker({
      ...(options.interactionCountdownMs !== undefined
        ? { countdownMs: options.interactionCountdownMs }
        : {}),
      ...(options.interactionExpireMs !== undefined
        ? { expireMs: options.interactionExpireMs }
        : {}),
    });
    this.heavyAsks = new CodexHeavyAsks(options.loadGate);
    this.background = new CodexBackgroundWork({
      onWake: (wake) => this.wakeListener?.(wake) ?? false,
      terminate: (task) => this.terminateForCeiling(task),
      onGateChange: (sessionId) => {
        for (const listener of this.gateListeners) {
          try {
            listener(sessionId);
          } catch (err) {
            logger.warn('[CodexAppServer] a gate listener threw', { err: String(err) });
          }
        }
      },
      ...(options.backgroundWork?.coalesceMs !== undefined
        ? { coalesceMs: options.backgroundWork.coalesceMs }
        : {}),
      ...(options.backgroundWork?.ceilingMs !== undefined
        ? { ceilingMs: options.backgroundWork.ceilingMs }
        : {}),
    });
    this.loader = new CodexThreadLoader({
      threadKeys: () => options.connectorTools()?.threadKeys,
      ...(process.platform === 'linux' && options.mountTargets !== false
        ? { recordMissingTargets: recordMountTargets }
        : {}),
      ...(options.realpath ? { realpath: options.realpath } : {}),
    });
  }

  /**
   * Run one turn on the session's thread.
   *
   * @param request - The resolved turn.
   */
  runTurn(request: CodexTurnRequest): AsyncGenerator<StreamEvent> {
    return this.run(request, 'turn');
  }

  /**
   * Summarize the session's thread: `thread/compact/start`, which Codex runs
   * as a turn of its own (`turn/started`, one `contextCompaction` item,
   * `turn/completed`; verified on 0.154). It goes through the same open-turn
   * bookkeeping as a prompt, so a stop, a crash and the joining-trap guard
   * treat it exactly like one, and nothing can be sent into it meanwhile.
   *
   * Codex takes no instructions for it, so a focus note has nowhere to go.
   *
   * @param request - The resolved compaction.
   */
  compact(request: CodexCompactRequest): AsyncGenerator<StreamEvent> {
    return this.run(
      { ...request, writableDirectories: [], prompt: '', tools: NO_TOOLS },
      'compact'
    );
  }

  /** One turn: a prompt (`turn/start`) or a compaction (`thread/compact/start`). */
  private async *run(
    request: CodexTurnRequest,
    mode: 'turn' | 'compact'
  ): AsyncGenerator<StreamEvent> {
    const sessionId = request.sessionId;
    // A reply on a busy computer, with Codex commands already running, waits to start (DOR-4743).
    if (mode === 'turn' && !(yield* this.heavyAsks.running.startWhenCalm(request))) return;
    const onCredits = request.launch.home === 'credits';
    let process: CodexAppServerProcess;
    let release: (() => void) | undefined;
    let loaded: LoadedThread;
    // Read once per turn, so the load and any reload agree (spec `keep-awake`).
    const preventIdleSleep = keepAwakeService.preventsIdleSleep();
    let loadInput: ThreadLoadInput;
    // Whether the thread this turn runs on has no turn of DorkOS's still
    // winding down in Codex.
    let clear: boolean;
    let modelChoice: PreparedLaunchModel;
    try {
      const filePolicy = await prepareCodexFilePolicy(request, this.options.mountTargets);
      process = this.watch(
        await acquireCodexProcess(request, filePolicy.roots.accounts, this.pool, this.options)
      );
      if (!onCredits && !this.rateLimits.has(process.key)) this.readRateLimits(process);
      release = process.hold();
      modelChoice = await this.launchModels.prepare(process, request, mode);
      request = modelChoice.request;
      if (request.signal.aborted) {
        release();
        yield { type: 'done', data: { sessionId } };
        return;
      }
      const relay = onCredits ? this.relayFor(process) : undefined;
      loadInput = {
        process,
        home: onCredits ? 'credits' : 'person',
        sessionId,
        boundThreadId: request.boundThreadId,
        cwd: request.cwd,
        settings: request.settings,
        tools: { ...request.tools, filePolicy },
        ...(relay ? { creditsRelay: relay } : {}),
        ...(preventIdleSleep ? { preventIdleSleep } : {}),
      };
      // Stop a turn DorkOS gave up on BEFORE loading: the load may fork this
      // thread away (refreshed credentials), and a turn left running on the
      // old one would keep going, and keep billing on credits, unseen.
      const current = this.loader.loadedThreadFor(loadInput);
      if (current !== undefined) await this.awaitStrayCompaction(process, current);
      clear = current === undefined || (await this.settleLingering(process, current));
      const found =
        mode === 'compact'
          ? await this.loader.ensureLoadedForCompaction(loadInput)
          : await this.loader.ensureLoaded(loadInput);
      if (found === 'empty' || found === 'gone') {
        release();
        yield* nothingToSummarize(
          sessionId,
          found === 'gone' ? CONVERSATION_GONE_COPY : NOTHING_TO_SUMMARIZE_COPY
        );
        return;
      }
      loaded = found;
      if (loaded.threadId !== current) clear = await this.settleLingering(process, loaded.threadId);
    } catch (err) {
      release?.();
      yield* failedSetup(sessionId, err);
      return;
    }
    if (loaded.retired !== undefined) this.retire(process, loaded.retired);

    // A compaction never reloads a stuck thread: the fork would carry none of
    // the agent's tools, and the next prompt turn does the reload properly.
    if (!clear && mode === 'turn') {
      const lingering = this.lingering.get(loaded.threadId);
      if (lingering && ++lingering.refusals >= LINGERING_REFUSAL_LIMIT) {
        // Codex will not stop that turn. Reload just this thread (a fork,
        // with the conversation) rather than block the session indefinitely.
        try {
          loaded = await this.loader.reload(loadInput, loaded.threadId);
          if (loaded.retired !== undefined) this.retire(process, loaded.retired);
        } catch (err) {
          logger.warn('[CodexAppServer] could not reload a thread stuck stopping', {
            sessionId,
            err: String(err),
          });
        }
      }
    }
    if (this.lingering.has(loaded.threadId)) {
      release();
      yield {
        type: 'error',
        data: {
          message: 'Codex is still stopping the last reply. Try again in a moment.',
          code: 'turn_stopping',
        },
      };
      yield { type: 'done', data: { sessionId } };
      return;
    }
    const turn = this.openTurn(sessionId, process, loaded.threadId, mode === 'compact');
    if (!turn) {
      release();
      // DorkOS serialises turns, so this is a bug, not a person's action: say
      // so, and never send a `turn/start` that would silently join the open one.
      logger.error('[CodexAppServer] refused a second turn on a thread with an open turn', {
        sessionId,
      });
      yield {
        type: 'error',
        data: {
          message: 'Codex is still working on the last message. Try again when it finishes.',
          code: 'turn_open',
        },
      };
      yield { type: 'done', data: { sessionId } };
      return;
    }

    const keys = this.options.connectorTools()?.threadKeys;
    const keyTurn = threadKeyTurn(keys, loaded, request, sessionId, () =>
      this.loader.markToolsLost(process, loaded.threadId)
    );
    const queue = new EventQueue(() => request.onToolEvents?.(undefined));
    const priorContextTokens = this.contextTokens.get(loaded.threadId);
    const mapper = new AppServerTurnMapper(request.events, {
      rateLimits: () => (onCredits ? [] : this.rolloutRateLimits(process)),
      ...(mode === 'compact' ? { compaction: true } : {}),
      ...(priorContextTokens !== undefined ? { priorContextTokens } : {}),
    });
    const channel = this.channelFor(process, loaded.threadId);
    // A compaction's turn is named only by its `turn/started` (see `TurnSink.adopt`).
    let adopted: () => void = () => {};
    const adoption = new Promise<void>((resolve) => (adopted = resolve));
    let bound = !loaded.needsBinding;
    // A server request's card can arrive before `turn/start` answered (the
    // channel is still buffering the items it is about): hold it until then,
    // so it never lands ahead of its tool's start.
    const early: StreamEvent[] = [];
    const sink: TurnSink = {
      turnId: undefined,
      notify: (notification) => {
        // The turn already ended: anything still arriving under its id (a
        // background command finishing a moment later) is late, not lost.
        if (mapper.isFinished) {
          this.onLate(notification);
          return;
        }
        if (notification.method === 'turn/started' && !bound) {
          bound = true;
          request.onThreadBound(loaded.threadId, loaded.replaces);
          this.loader.markBound(process, loaded.threadId);
        }
        if (notification.method === 'turn/completed') {
          turn.sawTerminal = true;
          turn.markCompleted(
            String((notification.params as { turn?: { status?: unknown } }).turn?.status)
          );
          // Codex clears what it still asked about when a turn ends; so do the cards.
          this.requests.cancelSession(sessionId);
          this.trackLeftovers(request, process, loaded.threadId, mapper, notification);
        }
        if (bound && !turn.abandoned)
          modelChoice.observe(notification, loaded.threadId, sink.turnId);
        queue.push(mapper.map(notification));
        if (mapper.isFinished) queue.end();
      },
      closed: (close) => {
        turn.sawTerminal = true;
        turn.markCompleted('crashed');
        this.requests.cancelSession(sessionId);
        queue.push(mapper.closeOnCrash(close.detail));
        queue.end();
      },
      ...(mode === 'compact'
        ? {
            adopt: (turnId: string) => {
              turn.turnId = turnId;
              adopted();
            },
          }
        : {}),
    };
    turn.deliver = queue.deliveryBefore(sink, early);
    turn.view = requestTurnView(mapper, loadInput.tools.filePolicy?.roots);
    turn.helpers = () => mapper.runningAgentCount;
    (turn as { abandon: () => void }).abandon = () => {
      turn.abandoned = true;
      this.requests.cancelSession(sessionId);
      queue.push(mapper.closeQuietly());
      queue.end();
    };
    // Every early exit ends the same way: whatever the mapper already queued
    // (a crash it heard first, say) and then its closing events, so the turn
    // always ends with exactly one `done`.
    const finish = (closing: StreamEvent[]): AsyncGenerator<StreamEvent> => {
      queue.push(closing);
      queue.end();
      return queue.drain();
    };
    const onAbort = (): void => void this.interrupt(sessionId);
    request.signal.addEventListener('abort', onAbort, { once: true });

    try {
      const modelError = yield* modelChoice.report();
      if (modelError) return yield* finish(mapper.closeQuietly(modelError));
      if (loaded.notice) yield loaded.notice;
      for (const message of this.takeWarnings(process)) {
        yield { type: 'system_status', data: { message } };
      }
      keyTurn.attach();
      // Its commands count in the machine's line while they run (DOR-4743).
      channel.open(this.heavyAsks.running.watch(sink, turn));
      if (request.signal.aborted) return yield* finish(mapper.closeQuietly());
      if (mode === 'compact') {
        yield* this.startCompaction(process, loaded.threadId, turn, mapper, queue, adoption, early);
        return;
      }
      request.onToolEvents?.(turn.deliver);
      let turnId: string;
      try {
        const params = codexTurnParams(request, loaded.threadId, loaded.modelNote);
        const refusal = modelChoice.begin();
        if (refusal) return yield* finish(mapper.closeQuietly(refusal));
        turnId = (await process.client.request('turn/start', params)).turn.id;
      } catch (err) {
        yield* finish(failedStart(mapper, err));
        return;
      }
      if (this.isKnownOpenTurn(turnId, turn)) {
        logger.error('[CodexAppServer] turn/start joined a turn already open (invariant breach)', {
          sessionId,
        });
        yield* finish(
          mapper.closeQuietly({
            message: 'Codex joined this message to a reply already running. Send it again.',
            code: 'turn_joined',
          })
        );
        return;
      }
      turn.turnId = turnId;
      sink.turnId = turnId;
      if (turn.abandoned) {
        // The stop gave up before Codex named the turn: stop it now that it has.
        void process.client
          .request('turn/interrupt', { threadId: loaded.threadId, turnId })
          .catch(() => undefined);
      }
      channel.flush();
      queue.push(early.splice(0));
      yield* queue.drain();
    } finally {
      queue.end();
      // What the next compaction on this thread starts from.
      const tokens = mapper.contextTokens;
      if (tokens !== undefined) this.contextTokens.set(loaded.threadId, tokens);
      // Every request still held gets its one reply; the turn is over.
      this.requests.dropSession(sessionId);
      request.signal.removeEventListener('abort', onAbort);
      channel.release(sink);
      // A turn that ran tools also says if its thread never listed the DorkOS ones.
      keyTurn.end(mode === 'compact' ? undefined : turn.completed);
      this.closeTurn(turn);
      release();
    }
  }

  /**
   * Ask Codex to summarize, then stream the turn it opens for it. The answer
   * is `{}`; the turn is adopted from its `turn/started` (in either order),
   * and a turn that never opens is ended here with the reason.
   */
  private async *startCompaction(
    process: CodexAppServerProcess,
    threadId: string,
    turn: OpenTurn,
    mapper: AppServerTurnMapper,
    queue: EventQueue,
    adoption: Promise<void>,
    early: StreamEvent[]
  ): AsyncGenerator<StreamEvent> {
    try {
      await process.client.request('thread/compact/start', { threadId });
    } catch (err) {
      queue.push(failedCompaction(mapper, err));
      queue.end();
      yield* queue.drain();
      return;
    }
    if (turn.turnId === undefined && !mapper.isFinished) {
      await Promise.race([adoption, turn.completed, sleep(this.compactionStartMs)]);
    }
    if (turn.turnId === undefined) {
      // A crash or a stop already queued its own ending; otherwise say why.
      if (!mapper.isFinished) {
        logger.warn('[CodexAppServer] a compaction was accepted but its turn never opened', {
          sessionId: turn.sessionId,
        });
        // It may still open: watch for it, so it is stopped rather than run unseen.
        this.strayCompactions.set(threadId, {
          process,
          until: Date.now() + STRAY_COMPACTION_WATCH_MS,
          waited: false,
        });
        queue.push(
          mapper.closeQuietly({
            message: COMPACTION_NOT_STARTED_COPY,
            code: 'compaction_not_started',
          })
        );
      }
      queue.end();
      yield* queue.drain();
      return;
    }
    if (turn.abandoned) {
      // The stop gave up before Codex named the turn: stop it now that it has.
      void process.client
        .request('turn/interrupt', { threadId, turnId: turn.turnId })
        .catch(() => undefined);
    }
    queue.push(early.splice(0));
    yield* queue.drain();
  }

  /**
   * Stop the session's open turn: `turn/interrupt`, then wait (bounded) for
   * Codex to wind it down. `acked` when it did, `unconfirmed` when it did not
   * (there is no session-scoped escalation: killing the process would end
   * every other Codex chat in that home), `not-running` when nothing is open.
   *
   * @param sessionId - The session.
   */
  interrupt(sessionId: string): Promise<InterruptReceipt> {
    const turn = this.openBySession.get(sessionId);
    if (!turn)
      return Promise.resolve({ outcome: 'not-running', reason: 'no-open-turn', runtime: 'codex' });
    // Cancel what the turn is waiting on first, then stop it (spec §10).
    const cancelled = this.requests.cancelSession(sessionId);
    turn.interrupting ??= this.sendInterrupt(turn, cancelled > 0);
    return turn.interrupting;
  }

  private async sendInterrupt(turn: OpenTurn, afterReplies: boolean): Promise<InterruptReceipt> {
    const deadline = Date.now() + this.stopAckMs;
    // The cancel replies are written once their promises settle (microtasks);
    // let them go out before the interrupt does.
    if (afterReplies) await new Promise<void>((resolve) => setImmediate(resolve));
    // The turn id arrives with the `turn/start` answer; a stop before that waits for it.
    while (turn.turnId === undefined && Date.now() < deadline) {
      await Promise.race([turn.completed, sleep(10)]);
      if (this.openBySession.get(turn.sessionId) !== turn) break;
    }
    if (turn.turnId === undefined) {
      turn.abandon();
      return { outcome: 'unconfirmed', reason: 'ack-timeout', runtime: 'codex' };
    }
    try {
      await turn.process.client.request(
        'turn/interrupt',
        { threadId: turn.threadId, turnId: turn.turnId },
        { timeoutMs: Math.max(1, deadline - Date.now()) }
      );
    } catch (err) {
      if (isCodexRpcError(err, 'no-active-turn')) {
        return { outcome: 'not-running', reason: 'no-open-turn', runtime: 'codex' };
      }
      // Fall through to the bounded wait: the turn may still wind down.
    }
    const status = await Promise.race([
      turn.completed,
      sleep(Math.max(0, deadline - Date.now())).then(() => null),
    ]);
    if (status !== null) return { outcome: 'acked', runtime: 'codex' };
    turn.abandon();
    return { outcome: 'unconfirmed', reason: 'ack-timeout', runtime: 'codex' };
  }

  /**
   * `warm` while the session's thread is loaded in a live process with no turn
   * open, `running` while one is, `cold` otherwise.
   *
   * @param sessionId - The session.
   */
  getSessionWarmth(sessionId: string): SessionWarmth {
    if (this.openBySession.has(sessionId)) return 'running';
    return this.loader.holdsSession(sessionId) ? 'warm' : 'cold';
  }

  /**
   * Deliver a message into the session's open turn (spec §11): `turn/steer`
   * guarded by the open turn's id, so a steer never lands in a turn other
   * than the one the person saw running. Ordinary refusals are receipts,
   * never throws: no open turn (or Codex says the turn ended, moved on, or
   * cannot be steered) is `no-open-turn`; the process gone is
   * `stream-closed`; a stage is `unsupported` (`thread/inject_items` is a
   * follow-up). The steered message's events arrive on the open turn's own
   * stream.
   *
   * @param sessionId - The session.
   * @param content - The person's words, pristine.
   * @param opts - Mode, correlation id and context bag.
   */
  async deliverIntoTurn(
    sessionId: string,
    content: string,
    opts: DeliverIntoTurnOpts
  ): Promise<RuntimeDeliveryResult> {
    if (opts.mode !== 'steer') return { delivered: false, reason: 'unsupported' };
    const turn = this.openBySession.get(sessionId);
    // A compaction cannot take input (Codex refuses a steer into one as not
    // steerable); the message waits for the next turn instead.
    if (!turn || turn.compaction) return { delivered: false, reason: 'no-open-turn' };
    // A steer right after a send can beat `turn/start`'s answer: wait (bounded)
    // for the turn to have an id rather than refuse a turn that is opening.
    const deadline = Date.now() + this.stopAckMs;
    while (turn.turnId === undefined && Date.now() < deadline) {
      if (this.openBySession.get(sessionId) !== turn) break;
      await Promise.race([turn.completed, sleep(10)]);
    }
    const turnId = turn.turnId;
    if (turnId === undefined || turn.abandoned || turn.sawTerminal) {
      return { delivered: false, reason: 'no-open-turn' };
    }
    try {
      await turn.process.client.request('turn/steer', {
        threadId: turn.threadId,
        expectedTurnId: turnId,
        input: [
          {
            type: 'text',
            text: buildSteerText(content, opts.additionalContext),
            text_elements: [],
          },
        ],
        clientUserMessageId: opts.messageId,
      });
      return { delivered: true };
    } catch (err) {
      if (isCodexRpcError(err, 'no-active-turn', 'turn-mismatch', 'not-steerable')) {
        return { delivered: false, reason: 'no-open-turn' };
      }
      if (err instanceof CodexProcessExitedError) {
        return { delivered: false, reason: 'stream-closed' };
      }
      throw err;
    }
  }

  /**
   * A person approved or denied a card Codex is waiting on. `false` when
   * nothing approvable is pending under that id.
   *
   * @param sessionId - The session.
   * @param interactionId - The card's `toolCallId`.
   * @param approved - The decision.
   * @param alwaysAllow - Approve for the rest of the session, where offered.
   */
  answerApproval(
    sessionId: string,
    interactionId: string,
    approved: boolean,
    alwaysAllow?: boolean
  ): boolean {
    return this.requests.answerApproval(sessionId, interactionId, approved, alwaysAllow);
  }

  /**
   * A person answered a question card.
   *
   * @param sessionId - The session.
   * @param interactionId - The card's `toolCallId`.
   * @param answers - Canonical answers, keyed by question index.
   */
  answerQuestion(
    sessionId: string,
    interactionId: string,
    answers: Record<string, string>
  ): boolean {
    return this.requests.answerQuestion(sessionId, interactionId, answers);
  }

  /**
   * A person answered an elicitation card.
   *
   * @param sessionId - The session.
   * @param interactionId - The card's `interactionId`.
   * @param action - Accept, decline or cancel.
   * @param content - The form's content, on accept.
   */
  answerElicitation(
    sessionId: string,
    interactionId: string,
    action: 'accept' | 'decline' | 'cancel',
    content?: Record<string, unknown>
  ): boolean {
    return this.requests.answerElicitation(sessionId, interactionId, action, content);
  }

  /**
   * Give the session's thread back: forget it here (its key is revoked) and
   * mark its process stale so the pool recycles it once nothing in it is
   * live. The next turn resumes the thread cold. A no-op while a turn is open
   * or a background command runs that nobody asked to stop: dropping the
   * thread would blind the pool's liveness check, so the reaper would close
   * the process and end the command while it still showed as running.
   *
   * @param sessionId - The session.
   */
  async reapSession(sessionId: string): Promise<void> {
    if (this.openBySession.has(sessionId) || this.background.running(sessionId)) return;
    for (const { processKey, threadId } of this.loader.threadsOf(sessionId)) {
      const process = this.pool.list().find((candidate) => candidate.key === processKey);
      if (!process) continue;
      process.stale = true;
      this.loader.dropThread(process, threadId);
      this.disposeChannel(process, threadId);
    }
    await this.pool.reapOnce();
  }

  /**
   * The sessions with anything live here: an open turn, background work, or a
   * loaded thread.
   */
  liveSessionIds(): string[] {
    return [
      ...new Set([
        ...this.openBySession.keys(),
        ...this.background.all().map((task) => task.sessionId),
        ...this.loader.sessionIds(),
      ]),
    ];
  }

  /**
   * End a session here (a pause, spec `audit-trail` PR5): stop every
   * background command and helper it started, so none wakes it, then give its
   * threads back. The app-server process is shared with other sessions, so it
   * stays. Called after the runtime interrupted the session's turn.
   *
   * @param sessionId - The session.
   * @param reason - Why DorkOS ends it, for the chat's line (DOR-3844).
   * @returns Whether anything was running that this stopped or released.
   */
  async endSession(sessionId: string, reason?: SessionEndReason): Promise<boolean> {
    const stop = () => this.stopBackgroundWork(sessionId);
    const answer = await endChatBackground(sessionId, reason, this.background, stop);
    const loaded = this.loader.threadsOf(sessionId).length > 0;
    await this.reapSession(sessionId);
    const released = loaded && this.loader.threadsOf(sessionId).length === 0;
    return released || answer !== 'none';
  }

  /** Stop every app-server process (server shutdown); the pool first runs the stop below. */
  async shutdown(): Promise<void> {
    await this.pool.shutdown();
  }

  /**
   * Before the pool stops its processes (server shutdown or authority
   * removal), terminate every background command and what it started. A
   * process stopped at EOF ends its commands' process groups (measured on
   * 0.163), but not a grandchild in a group of its own, and nothing would
   * report on either again. The pool bounds this, so a stuck one cannot hold
   * the server's exit.
   */
  private async stopCommandsForShutdown(): Promise<void> {
    const tasks = this.background.all().filter((task) => task.kind === 'bash');
    this.background.dispose();
    await stopTasks(tasks, this.hostOf, 2_000);
  }

  /**
   * Install where wakes go (the runtime turns each into a turn of its own).
   * One listener; a second replaces the first.
   *
   * @param listener - Takes a wake; `true` when a turn opened for it.
   */
  onWake(listener: ((wake: BackgroundWake) => boolean) | undefined): void {
    this.wakeListener = listener;
  }

  /**
   * Whether a wake is on its way for the session (bounded at
   * `SEGMENT_PENDING_BOUND_MS`).
   *
   * @param sessionId - The session.
   */
  isSegmentPending(sessionId: string): boolean {
    return this.background.isPending(sessionId);
  }

  /**
   * Be told when a pending wake was dropped without opening a turn.
   *
   * @param listener - Told which session.
   */
  onDispatchGateChange(listener: (sessionId: string) => void): () => void {
    this.gateListeners.add(listener);
    return () => this.gateListeners.delete(listener);
  }

  /**
   * Whether the session still has work that can wake it after its turn.
   *
   * @param sessionId - The session.
   */
  holdsBackgroundWork(sessionId: string): boolean {
    return this.background.holds(sessionId);
  }

  /**
   * Whether the open turn has helper agents running, inside the four-hour
   * ceiling: their silence is not the turn stalling.
   *
   * @param sessionId - The session.
   */
  isHelperWorking(sessionId: string): boolean {
    const turn = this.openBySession.get(sessionId);
    return (
      turn !== undefined &&
      turn.helpers() > 0 &&
      performance.now() - turn.openedAt < BACKGROUND_CEILING_MS
    );
  }

  /**
   * Stop one background task (spec §12): a command through
   * `thread/backgroundTerminals/terminate`, a helper agent by interrupting
   * its running turn. A stopped task is reported `stopped` and never wakes
   * the chat. Unknown or already finished: `not-running`.
   *
   * @param sessionId - The session.
   * @param taskId - The task (an item id, or a helper's thread id).
   */
  async stopTask(sessionId: string, taskId: string): Promise<InterruptReceipt> {
    const task = this.background.taskOf(sessionId, taskId);
    if (!task) return { outcome: 'not-running', reason: 'no-open-turn', runtime: 'codex' };
    this.background.markStopping(taskId);
    try {
      const stopped =
        task.kind === 'bash'
          ? (await this.terminate(task, this.stopAckMs)).stopped
          : await this.interruptHelper(task);
      if (stopped) {
        this.background.markTerminated(taskId);
        return { outcome: 'acked', runtime: 'codex' };
      }
      // It ended on its own a moment before the stop: its result is on its
      // way and is still shown (never as a wake: a person asked it to stop).
      return { outcome: 'not-running', reason: 'no-open-turn', runtime: 'codex' };
    } catch (err) {
      if (isCodexRpcError(err, 'thread-not-found') || err instanceof CodexProcessExitedError) {
        this.background.finish(taskId);
        return { outcome: 'not-running', reason: 'no-open-turn', runtime: 'codex' };
      }
      logger.warn('[CodexAppServer] could not stop a background task', {
        sessionId,
        err: String(err),
      });
      return { outcome: 'failed', reason: 'delivery-failed', runtime: 'codex' };
    }
  }

  /**
   * `terminate` one background command, then end what it started that
   * outlived that (`command-tree.ts`): whether Codex stopped it, and whether
   * something it started may still run.
   */
  private async terminate(task: BackgroundTask, timeoutMs: number): Promise<CeilingStop> {
    const process = this.liveProcess(task.processKey);
    if (!process || task.processId === undefined) return { stopped: false, mayRemain: true };
    const command = { threadId: task.threadId, processId: task.processId };
    const { terminated, leftovers } = await stopCommands(process, [command], timeoutMs);
    return { stopped: terminated[0]!, mayRemain: leftovers === 'may-remain' };
  }

  /**
   * Interrupt a helper agent's running turn: read its thread for the turn in
   * progress, then `turn/interrupt` it (allowed for a parent-owned helper).
   */
  private async interruptHelper(task: BackgroundTask): Promise<boolean> {
    const process = this.liveProcess(task.processKey);
    return process ? interruptHelperTurn(process.client, task.taskId, this.stopAckMs) : false;
  }

  /** @inheritdoc Every background task the chat holds (DOR-3844, `stop-background-work.ts`). */
  stopBackgroundWork(sessionId: string): Promise<'none' | 'ended' | 'may-remain'> {
    return stopSessionBackground(sessionId, this.background, {
      commands: (tasks, onStopped) => stopTasks(tasks, this.hostOf, this.stopAckMs, onStopped),
      helper: (task) => this.interruptHelper(task),
    });
  }

  /** The ceiling's stop; `stopped` is false when it had just ended. */
  private async terminateForCeiling(task: BackgroundTask): Promise<CeilingStop> {
    return task.kind === 'bash'
      ? await this.terminate(task, this.stopAckMs)
      : { stopped: await this.interruptHelper(task), mayRemain: false };
  }

  private liveProcess(processKey: string): CodexAppServerProcess | undefined {
    return this.pool.list().find((candidate) => candidate.key === processKey && candidate.isOpen);
  }

  /** At `turn/completed`: start tracking whatever the turn left running. */
  private trackLeftovers(
    request: CodexTurnRequest,
    process: CodexAppServerProcess,
    threadId: string,
    mapper: AppServerTurnMapper,
    notification: ServerNotification
  ): void {
    const turnStatus = String(
      (notification.params as { turn?: { status?: unknown } }).turn?.status
    );
    const base = {
      sessionId: request.sessionId,
      threadId,
      processKey: process.key,
      turnStatus,
      ...(request.wakeContext !== undefined ? { context: request.wakeContext } : {}),
    };
    this.background.track([
      ...mapper.backgroundCommands().map((command) => ({
        ...base,
        taskId: command.itemId,
        kind: 'bash' as const,
        processId: command.processId,
        label: command.command,
      })),
      ...mapper.backgroundAgents().map((agent) => ({
        ...base,
        taskId: agent.agentThreadId,
        kind: 'agent' as const,
        label: agent.agentPath,
      })),
    ]);
  }

  /**
   * A notification that belonged to no open turn. A tracked task finishing is
   * shown in the session's open turn when there is one (the model is running
   * and needs no wake), and otherwise collected for the next wake.
   */
  private onLate(notification: ServerNotification): void {
    const done = this.background.completionOf(notification);
    if (!done) return;
    this.background.finish(done.task.taskId);
    const open = this.openBySession.get(done.task.sessionId);
    // Only a model turn reads what finished; a summary does not, so work that
    // ends during one is queued for the wake that follows it.
    if (open && !open.compaction && !open.sawTerminal && !open.abandoned) {
      open.deliver([backgroundDoneEvent(done.completion)]);
      return;
    }
    this.background.queue(done.task.sessionId, done.completion);
  }

  /**
   * Stop the credits-home process (an unlink), revoking its relay key. Its
   * chats' background work is stopped first, commands with what they started:
   * a grandchild in its own process group outlives the stopped process
   * (measured on 0.163), still running in nobody's view.
   */
  async closeCreditsProcess(): Promise<void> {
    const onCredits = (process: CodexAppServerProcess) =>
      process.spec.codexHome === creditsCodexHome();
    const keys = new Set(
      this.pool
        .list()
        .filter(onCredits)
        .map((process) => process.key)
    );
    // Each chat's line says the unlink ended its work (DOR-3844).
    await endChatsIn(keys, 'credits', this.background, (id) => this.stopBackgroundWork(id));
    await this.pool.closeWhere(onCredits);
  }

  /** Per-process bookkeeping, once: relay key and rate-limit cleanup, warnings. */
  private watch(process: CodexAppServerProcess): CodexAppServerProcess {
    if (this.watched.has(process)) return process;
    this.watched.add(process);
    // Work Codex runs past a turn (a background terminal) keeps the process
    // alive: the reaper asks before closing it (spec §5), and the same answer
    // reconciles what `background-work.ts` tracks.
    process.addLivenessProbe(async () => {
      // A helper agent has no terminal Codex would list: while one is
      // tracked (bounded by the ceiling), the process is live.
      if (this.background.tasksIn(process.key).some((task) => task.kind === 'agent')) return true;
      for (const threadId of this.loader.threadsInProcess(process.key)) {
        try {
          const result = await process.client.request(
            'thread/backgroundTerminals/list',
            { threadId },
            { timeoutMs: 5_000 }
          );
          this.background.reconcile(
            threadId,
            new Set(
              result.data.map((terminal) => String((terminal as { processId?: unknown }).processId))
            )
          );
          if (result.data.length > 0) return true;
        } catch (err) {
          // Codex no longer has the thread loaded: nothing of it is live, and
          // the record is stale.
          if (!isCodexRpcError(err, 'thread-not-found')) throw err;
          this.loader.dropThread(process, threadId);
          this.disposeChannel(process, threadId);
        }
      }
      return false;
    });
    const unsubscribe = process.client.subscribeProcess((notification) =>
      this.onProcessNotification(process, notification)
    );
    // A heavy command's ask waits its turn first; then the normal handling runs, unchanged.
    process.client.setServerRequestHandler((request) =>
      this.heavyAsks.hold(process, request, this.openByThread, () =>
        this.onServerRequest(process, request)
      )
    );
    process.onExit(() => {
      unsubscribe();
      // Its background commands outlive it (measured on 0.154): say DorkOS
      // lost track of them, never that they stopped.
      this.background.processGone(process.key);
      const relay = this.relayKeys.get(process.key);
      if (relay) this.options.creditsRelay?.()?.revoke(relay.key);
      this.relayKeys.delete(process.key);
      this.rateLimits.delete(process.key);
      this.pendingWarnings.delete(process.key);
      for (const [key, channel] of this.channels) {
        if (channel.process === process) {
          channel.dispose();
          this.channels.delete(key);
        }
      }
    });
    return process;
  }

  /**
   * One server → client request: a card in the open turn it belongs to, or
   * a refusal. `undefined` declines it with the method's own "no".
   */
  private onServerRequest(
    process: CodexAppServerProcess,
    request: ServerRequest
  ): Promise<unknown> | unknown {
    const turn = requestTurn(this.openByThread, process, request);
    if (!turn) {
      // Nobody is in a turn to ask: never answered yes on their behalf.
      logRefusedServerRequest(request.method, 'no DorkOS turn is open on that thread');
      return undefined;
    }
    const mapped = mapServerRequest(request, turn.view);
    if ('refuse' in mapped) {
      logRefusedServerRequest(request.method, mapped.why);
      if (mapped.notice) {
        turn.deliver([{ type: 'system_status', data: { message: mapped.notice } }]);
      }
      return mapped.refuse;
    }
    return this.requests.open({
      sessionId: turn.sessionId,
      processKey: process.key,
      jsonRpcId: request.id,
      mapped,
      emit: (events) => turn.deliver(events),
    });
  }

  private relayFor(process: CodexAppServerProcess): { baseUrl: string; key: string } {
    let relay = this.relayKeys.get(process.key);
    if (!relay) {
      const issuer = this.options.creditsRelay?.();
      if (!issuer) throw new CreditsUnavailableError('unreachable', 'Codex');
      relay = issuer.issue('openai-responses', 'Codex');
      this.relayKeys.set(process.key, relay);
    }
    return relay;
  }

  private readRateLimits(process: CodexAppServerProcess): void {
    this.rateLimits.set(process.key, null);
    void process.client
      .request('account/rateLimits/read', null)
      .then((result) => {
        const snapshot = (result as { rateLimits?: unknown } | null)?.rateLimits;
        this.rateLimits.set(
          process.key,
          mergeRateLimits(this.rateLimits.get(process.key), snapshot)
        );
      })
      .catch((err: unknown) =>
        logger.debug('[CodexAppServer] rate limits unavailable', { err: String(err) })
      );
  }

  private rolloutRateLimits(process: CodexAppServerProcess): unknown[] {
    const shaped = rateLimitsToRolloutShape(this.rateLimits.get(process.key));
    return shaped ? [shaped] : [];
  }

  private onProcessNotification(
    process: CodexAppServerProcess,
    notification: ServerNotification
  ): void {
    const params = notification.params as Record<string, unknown> | undefined;
    switch (notification.method) {
      case 'account/updated':
        return this.launchModels.accountChanged(process);
      case 'account/rateLimits/updated':
        if (this.rateLimits.has(process.key)) {
          this.rateLimits.set(
            process.key,
            mergeRateLimits(this.rateLimits.get(process.key), params?.rateLimits)
          );
        }
        return;
      case 'configWarning': {
        const summary = String(params?.summary ?? '');
        logger.warn('[CodexAppServer] Codex config warning', { summary, details: params?.details });
        if (summary)
          this.pendingWarnings.set(process.key, [
            ...(this.pendingWarnings.get(process.key) ?? []),
            summary,
          ]);
        return;
      }
      case 'warning':
      case 'deprecationNotice':
        logger.info(`[CodexAppServer] ${notification.method}`, { params });
        return;
      default:
        return;
    }
  }

  private takeWarnings(process: CodexAppServerProcess): string[] {
    const warnings = this.pendingWarnings.get(process.key) ?? [];
    this.pendingWarnings.set(process.key, []);
    return warnings;
  }

  private channelFor(process: CodexAppServerProcess, threadId: string): ThreadChannel {
    const key = `${process.key}:${threadId}`;
    let channel = this.channels.get(key);
    if (!channel) {
      channel = new ThreadChannel(
        process,
        threadId,
        (notification) => {
          if (notification.method === 'serverRequest/resolved') {
            const params = notification.params as { requestId?: unknown } | undefined;
            this.heavyAsks.resolvedByServer(process.key, params?.requestId);
            this.requests.resolvedByServer(process.key, params?.requestId);
            return;
          }
          if (notification.method === 'thread/closed') {
            // Codex unloaded it after its idle window: forget it, revoke its key.
            this.loader.dropThread(process, threadId);
            this.disposeChannel(process, threadId);
            this.clearLingering(threadId);
          }
        },
        (notification) => {
          if (notification.method === 'turn/started')
            this.catchStrayCompaction(process, threadId, notification);
          this.onLate(notification);
          // An abandoned turn finally ending clears the way for the next one.
          const lingering = this.lingering.get(threadId);
          if (
            notification.method === 'turn/completed' &&
            lingering !== undefined &&
            turnIdOf(notification) === lingering.turnId
          ) {
            this.clearLingering(threadId);
          }
        }
      );
      this.channels.set(key, channel);
    }
    return channel;
  }

  private disposeChannel(process: CodexAppServerProcess, threadId: string): void {
    const key = `${process.key}:${threadId}`;
    this.channels.get(key)?.dispose();
    this.channels.delete(key);
  }

  private openTurn(
    sessionId: string,
    process: CodexAppServerProcess,
    threadId: string,
    compaction: boolean
  ): OpenTurn | undefined {
    if (this.openByThread.has(threadId) || this.openBySession.has(sessionId)) return undefined;
    let markCompleted!: (status: string) => void;
    const completed = new Promise<string>((resolve) => (markCompleted = resolve));
    const turn: OpenTurn = {
      sessionId,
      compaction,
      process,
      threadId,
      turnId: undefined,
      completed,
      markCompleted,
      abandon: () => {},
      abandoned: false,
      sawTerminal: false,
      interrupting: undefined,
      deliver: () => {},
      view: { inputOf: () => undefined, runningMcpCalls: () => [] },
      helpers: () => 0,
      openedAt: performance.now(),
    };
    this.openByThread.set(threadId, turn);
    this.openBySession.set(sessionId, turn);
    return turn;
  }

  private isKnownOpenTurn(turnId: string, mine: OpenTurn): boolean {
    for (const turn of this.openByThread.values()) {
      if (turn !== mine && turn.turnId === turnId) return true;
    }
    for (const lingering of this.lingering.values()) {
      if (lingering.turnId === turnId) return true;
    }
    return false;
  }

  private closeTurn(turn: OpenTurn): void {
    if (this.openByThread.get(turn.threadId) === turn) this.openByThread.delete(turn.threadId);
    if (this.openBySession.get(turn.sessionId) === turn) this.openBySession.delete(turn.sessionId);
    if (turn.abandoned && !turn.sawTerminal && turn.turnId !== undefined && turn.process.isOpen) {
      const stopWatching = turn.process.onExit(() => {
        if (this.lingering.get(turn.threadId)?.process === turn.process) {
          this.clearLingering(turn.threadId);
        }
      });
      this.lingering.set(turn.threadId, {
        turnId: turn.turnId,
        process: turn.process,
        refusals: 0,
        stopWatching,
      });
    }
    turn.markCompleted('closed');
  }

  /**
   * A `turn/started` on a thread whose accepted compaction never opened in
   * time: that is the compaction, running with nobody reading it. Track it
   * as lingering (so the next turn settles it first) and stop it.
   */
  private catchStrayCompaction(
    process: CodexAppServerProcess,
    threadId: string,
    notification: ServerNotification
  ): void {
    const stray = this.strayCompactions.get(threadId);
    if (!stray) return;
    this.strayCompactions.delete(threadId);
    const turnId = turnIdOf(notification);
    if (stray.process !== process || Date.now() > stray.until || turnId === undefined) return;
    if (this.openByThread.get(threadId)?.turnId === turnId) return;
    logger.warn(
      '[CodexAppServer] a late compaction opened after DorkOS gave up on it; stopping it',
      { threadId }
    );
    const stopWatching = process.onExit(() => {
      if (this.lingering.get(threadId)?.process === process) this.clearLingering(threadId);
    });
    this.lingering.set(threadId, { turnId, process, refusals: 0, stopWatching });
    void process.client.request('turn/interrupt', { threadId, turnId }).catch(() => undefined);
  }

  /**
   * Before a turn on a thread with a stray compaction: give its late
   * `turn/started` a bounded moment to arrive, so it is caught and settled
   * rather than collided with. Only the first turn after it waits; later ones
   * go straight on (it is still caught and stopped if it ever opens, until the
   * watch window ends). Past the watch window it is forgotten.
   */
  private async awaitStrayCompaction(
    process: CodexAppServerProcess,
    threadId: string
  ): Promise<void> {
    const stray = this.strayCompactions.get(threadId);
    if (!stray) return;
    if (stray.process !== process || Date.now() > stray.until) {
      this.strayCompactions.delete(threadId);
      return;
    }
    if (stray.waited) return;
    stray.waited = true;
    const deadline = Date.now() + this.stopAckMs;
    while (this.strayCompactions.has(threadId) && Date.now() < deadline) await sleep(20);
  }

  /** Forget a lingering turn and stop watching its process. */
  private clearLingering(threadId: string): void {
    const lingering = this.lingering.get(threadId);
    if (!lingering) return;
    lingering.stopWatching();
    this.lingering.delete(threadId);
  }

  /**
   * Stop routing a thread the loader reloaded as a fork. A turn DorkOS gave
   * up on there is asked to stop once more on the way out: nothing will watch
   * that thread again, and Codex otherwise runs the turn to its end (on a
   * credits thread, billed until it does).
   */
  private retire(process: CodexAppServerProcess, threadId: string): void {
    const lingering = this.lingering.get(threadId);
    if (lingering && lingering.process === process && process.isOpen) {
      void process.client
        .request('turn/interrupt', { threadId, turnId: lingering.turnId })
        .catch(() => undefined);
    }
    this.disposeChannel(process, threadId);
    this.clearLingering(threadId);
  }

  /**
   * Before a new turn on a thread whose last turn DorkOS stopped waiting on:
   * stop it again and wait (bounded) for Codex to finish it. `true` when the
   * thread is clear to start a turn.
   */
  private async settleLingering(
    process: CodexAppServerProcess,
    threadId: string
  ): Promise<boolean> {
    const lingering = this.lingering.get(threadId);
    if (!lingering) return true;
    if (lingering.process !== process || !process.isOpen) {
      this.clearLingering(threadId);
      return true;
    }
    try {
      await process.client.request(
        'turn/interrupt',
        { threadId, turnId: lingering.turnId },
        { timeoutMs: this.stopAckMs }
      );
    } catch (err) {
      // Verified on 0.154: a turn id that is no longer running (finished, or
      // never existed) answers "no active turn to interrupt". A different
      // active turn would answer a mismatch; either way that turn is gone.
      if (isCodexRpcError(err, 'no-active-turn', 'turn-mismatch')) {
        this.clearLingering(threadId);
        return true;
      }
    }
    const deadline = Date.now() + this.stopAckMs;
    while (this.lingering.has(threadId) && Date.now() < deadline) await sleep(20);
    return !this.lingering.has(threadId);
  }
}

/**
 * The `background_task_done` event for one completion.
 *
 * @param completion - What finished.
 */
export function backgroundDoneEvent(completion: BackgroundCompletion): StreamEvent {
  return {
    type: 'background_task_done',
    data: { taskId: completion.taskId, status: completion.status, summary: completion.summary },
  };
}

/**
 * A compaction with no conversation to summarize: said as a failed summary,
 * then the turn's one `done`.
 *
 * @param sessionId - The session.
 * @param reason - Why; {@link NOTHING_TO_SUMMARIZE_COPY} by default.
 */
export function* nothingToSummarize(
  sessionId: string,
  reason: string = NOTHING_TO_SUMMARIZE_COPY
): Generator<StreamEvent> {
  yield {
    type: 'operation_progress',
    data: {
      operation: 'compaction',
      state: 'failed',
      determinate: false,
      error: reason,
    },
  };
  yield { type: 'done', data: { sessionId } };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * Build the app-server transport for `CodexRuntime`.
 *
 * @param options - Collaborators.
 */
export function createAppServerTransport(
  options: AppServerTransportOptions
): AppServerCodexTransport {
  return new AppServerCodexTransport(options);
}
