/**
 * Starting a beat turn, and the two facts about a chat the runner needs (spec
 * `heartbeats` §7.1): whether it is mid-turn, and how to title it.
 *
 * The production seams behind {@link BeatTurnLauncher}, kept apart from the
 * runner so the runner's tests drive a fake. A beat starts its turn through
 * the turn port (spec `turns-survive-restarts` §3, T8), as a run whose words
 * stay with the beat: admission decides when it may go, so a beat that finds
 * every launch slot under `runtimes.maxAgentChats` taken waits for one
 * (`machine_full`) and starts when a slot frees, rather than being refused.
 * The turn runs on the agent's own runtime, model and account, as its other
 * chats; `unattended` keeps an approval card from holding a turn nobody is
 * watching.
 *
 * **Where the words wait.** With the beat, in this process: a restart before
 * the turn starts cancels its run (`start_lost`), and the next boot fails the
 * open beat as interrupted (`beat-runner.ts`), which moved nothing it gathered.
 * A beat whose prompt carries a kept watch fire has its prompt built again by
 * the port once its slot is taken (`contentAtStart`, a word source that
 * builds), so a watch stopped while it waited never reaches the turn (O13).
 *
 * @module services/heartbeats/beat-launch
 */
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { RunStatus, StartTurnInput } from '@dorkos/shared/turn-port';
import { runAgentForDisplay } from '@dorkos/shared/run-schemas';
import type { SpaceTurnPort, TurnRun, WordSource } from '../runs/index.js';
import { runtimeRegistry } from '../core/runtime-registry.js';
import { resolveSessionCwd } from '../workspace/resolve-session-cwd.js';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import type { FileVersionPort, HeartbeatFileVersion } from './marked-file/file-version.js';

/** What starting a beat turn answered: its turn began, or it never will. */
export type BeatLaunchResult =
  { status: 'started'; sessionId: string } | { status: 'refused'; message: string };

/**
 * How a beat turn ended: `stopped` when someone stopped it, `cut` when DorkOS stopped under it.
 * Neither is the agent failing.
 */
export type BeatTurnEnd = 'ok' | 'failed' | 'stopped' | 'cut';

/** What a beat turn is started with. */
export interface BeatLaunchRequest {
  /** The beat chat. */
  sessionId: string;
  /**
   * The turn's id, a ULID: the beat-turn registry keys the turn by it, and the
   * turn port names the run by it, so the turn the dispatcher starts is known
   * as the beat's.
   */
  messageId: string;
  /** Present only when this beat reserved a new chat. */
  startKey?: string;
  /** Why it starts marked, from what it read of earlier beats (spec `fewer-asks` §8.2.1). */
  startSources?: readonly ReadMarkSource[];
  /** The agent, by its Mesh id. */
  agentId: string;
  /** The agent's runtime, named so the launch never falls back to another. */
  runtime: string;
  /** The beat prompt. */
  content: string;
  /**
   * The beat prompt built again once the turn's launch slot is taken, when
   * what it carries can go stale while it waits (a watch a person stopped,
   * O13). Absent, {@link content} is what the turn reads.
   */
  contentAtStart?: () => string;
  /**
   * The account a NEW beat chat starts on, when its own is out of usage
   * (`beat-accounts.ts`). Honoured only by the send that creates the chat.
   */
  account?: string;
  /** The ceiling the beat carries when it reads words written under a turn mark (DOR-3036). */
  permissionCeiling?: TurnPermissionCeiling;
  /** A network hold the beat carries on from what it reads, as a mark (DOR-3561). */
  carriedMarks?: { outsider: true };
  /** The version of `HEARTBEAT.md` the prompt carries, whose marks go with it. */
  file?: HeartbeatFileVersion;
  /** Heartbeats stopped: a turn still waiting to start is taken back. */
  signal?: AbortSignal;
  /** Called once when the turn ends; `refusal` when it never reached the agent. */
  onSettled: (outcome: BeatTurnEnd, refusal?: string) => void;
}

/** The seams the runner reaches a chat through. */
export interface BeatTurnLauncher {
  /**
   * Start a beat turn. Resolves when the turn begins, which may be after a
   * wait for a free launch slot, or with why it never will.
   */
  launch(request: BeatLaunchRequest): Promise<BeatLaunchResult>;
  /** Whether a chat is mid-turn right now. */
  isBusy(sessionId: string): boolean;
  /** What a chat's last failed turn said, or null. */
  lastError(sessionId: string): string | null;
  /** Title a chat. Best-effort: a failure leaves the runtime's own title. */
  rename(
    agent: { runtime: string; projectPath: string },
    sessionId: string,
    title: string
  ): Promise<void>;
}

/** A live run whose turn has begun: what the projector read as streaming or blocked. */
const TURN_BEGUN: ReadonlySet<RunStatus> = new Set(['started', 'running']);

/** A run's statuses once its turn began. */
const BEGUN: ReadonlySet<RunStatus> = new Set(['started', 'running', 'ended', 'settled']);

/** A run's statuses once its turn is over or never comes (`RUN_ENDS` in `services/runs`). */
const OVER: ReadonlySet<RunStatus> = new Set(['ended', 'settled', 'cancelled', 'superseded']);

/** The beat record's sentence for why a beat's run never started, by the port's reason. */
const NOT_STARTED: Readonly<Record<string, string>> = {
  start_lost: 'DorkOS restarted before it began.',
  stopped: 'Heartbeats stopped before it began.',
  start_failed: 'DorkOS could not hand it to the agent.',
  agent_paused: 'Its agent is paused.',
  invalid_agent_path: 'Its agent is not registered.',
  unknown_runtime: 'Its runtime is not available here.',
  runtime_mismatch: 'Its runtime is not available here.',
  chat_left_behind: 'Its agent moved, but its chat stays where it was.',
  desk_not_own: 'Its folder belongs to another agent.',
  account_not_allowed: 'Its account may not work in this project.',
};

/** Why a run never started, in a sentence for the beat record. */
function notStartedLine(run: TurnRun): string {
  const why = run.endingDetail.cancelledBecause;
  return (why !== undefined && NOT_STARTED[why]) || `It did not start (${why ?? run.status}).`;
}

/**
 * How a beat's turn settled, as the runner reads it: a turn the runtime
 * refused before the agent saw it (DOR-2994) carries the refusal, and a turn
 * a person stopped is not the agent failing. Nor is one DorkOS's own shutdown cut.
 */
function settledAs(run: TurnRun): [outcome: BeatTurnEnd, refusal?: string] {
  if (run.ending === 'refused') {
    return ['failed', run.endingDetail.refusal ?? 'The runtime refused the turn.'];
  }
  if (run.ending === 'shutdown' || run.ending === 'stopped') {
    const asked = run.endingDetail.stopRequests?.some((request) => request.via === 'stop');
    if (asked) return ['stopped'];
    if (run.ending === 'shutdown') return ['cut'];
  }
  return run.ending === 'completed' || run.ending === 'stopped' ? ['ok'] : ['failed'];
}

/** The source kind of a beat run whose prompt is built when its slot is taken. */
const BEAT_PROMPT_SOURCE = 'beat-prompt';

/** Such runs' starts and prompt builders, by run id, in this process only, as a beat's words are. */
const builtAtStart = new Map<string, { input: StartTurnInput; content: () => string }>();

/**
 * The word source of a beat whose prompt is built at hand-over: `start_turn`
 * calls `build` after admission's `go`, with the slot taken (T10b), so the
 * prompt reads the run record as the turn starts. A restart leaves nothing
 * here, and the run is cancelled `start_lost`, as any beat's would be.
 */
const beatPromptSource: WordSource = {
  read: (id) => builtAtStart.get(id)?.input.content,
  build: async (id, run) => {
    const held = builtAtStart.get(id);
    if (!held) return { kind: 'nothing', why: 'start_lost' };
    return {
      kind: 'turn',
      input: { ...held.input, sessionId: run.sessionId, content: held.content() },
    };
  },
  forget: (id) => builtAtStart.delete(id),
};

/** The space faces the beat prompt source is registered on. */
const registeredOn = new WeakSet<SpaceTurnPort>();

/** Register the beat prompt source on a space face, once. */
function registerBeatPromptSource(door: SpaceTurnPort): void {
  if (registeredOn.has(door)) return;
  registeredOn.add(door);
  door.registerSource(BEAT_PROMPT_SOURCE, beatPromptSource);
}

/**
 * Start a beat's turn through the space face and follow its run: resolve when
 * the turn begins or never will, and settle when it ends.
 */
function launchOnPort(
  door: SpaceTurnPort | undefined,
  request: BeatLaunchRequest
): Promise<BeatLaunchResult> {
  if (!door) return Promise.resolve({ status: 'refused', message: 'DorkOS is still starting.' });
  const input: StartTurnInput = {
    sessionId: request.sessionId,
    agentId: request.agentId,
    content: request.content,
    origin: { kind: 'heartbeat' },
    ...(request.startKey ? { startKey: request.startKey } : {}),
    tier: 'owner',
    runtime: request.runtime,
    unattended: true,
    ...(request.account !== undefined ? { accountHint: request.account } : {}),
    ...(request.permissionCeiling !== undefined
      ? { permissionCeiling: request.permissionCeiling }
      : {}),
    ...(request.carriedMarks?.outsider === true
      ? { carriedMarks: { outsider: true as const } }
      : {}),
  };
  const atStart = request.contentAtStart;
  if (atStart) {
    registerBeatPromptSource(door);
    builtAtStart.set(request.messageId, { input, content: atStart });
  }
  let runId: string;
  try {
    // The origin is named at the call, where the call-site census reads it.
    ({ runId } = door.start(
      {
        ...input,
        origin: { kind: 'heartbeat' },
        ...(atStart ? { sourceRef: `${BEAT_PROMPT_SOURCE}:${request.messageId}` } : {}),
      },
      { runId: request.messageId }
    ));
  } catch (err) {
    builtAtStart.delete(request.messageId);
    // Refused at the door, before anything was saved (`TurnStartRefusedError`).
    if (err instanceof Error && err.name === 'TurnStartRefusedError') {
      return Promise.resolve({ status: 'refused', message: err.message });
    }
    throw err;
  }
  return new Promise((resolve) => {
    let begun = false;
    let over = false;
    const takeBack = (): void => {
      if (!begun) door.withdraw(runId, 'stopped');
    };
    const hear = (run: TurnRun): void => {
      if (over) return;
      if (!begun && BEGUN.has(run.status)) {
        begun = true;
        resolve({ status: 'started', sessionId: run.sessionId });
      }
      if (!OVER.has(run.status)) return;
      over = true;
      builtAtStart.delete(runId);
      unwatch();
      request.signal?.removeEventListener('abort', takeBack);
      if (!begun) resolve({ status: 'refused', message: notStartedLine(run) });
      else request.onSettled(...settledAs(run));
    };
    // Subscribed before the first hand-over can happen: the start was only saved.
    const unwatch = door.watch(hear, { runId });
    request.signal?.addEventListener('abort', takeBack, { once: true });
    const now = door.get(runId);
    if (now) hear(now);
    if (request.signal?.aborted) takeBack();
  });
}

/**
 * The production launcher.
 *
 * @param port - The turn port's space face, read per launch; `undefined` before startup wired it.
 */
export function createBeatTurnLauncher(
  port: () => SpaceTurnPort | undefined,
  noteStartSources?: (sessionId: string, sources: readonly ReadMarkSource[]) => void,
  fileVersions?: Pick<FileVersionPort, 'carry'>
): BeatTurnLauncher {
  // Registered now when it can be, so a run a restart left waiting is cancelled at once.
  const now = port();
  if (now) registerBeatPromptSource(now);
  return {
    launch: async (request) => {
      // Why the turn starts marked, for the mark record; every launch, so none is left stale.
      noteStartSources?.(request.sessionId, request.startSources ?? []);
      // What the file carries, read by the launch itself as a chat message's is; kept until the
      // turn is over, however long it waits to start.
      const over = request.file && fileVersions?.carry(request, request.file);
      if (!over) return launchOnPort(port(), request);
      try {
        const launched = await launchOnPort(port(), {
          ...request,
          onSettled: (...how) => {
            over();
            request.onSettled(...how);
          },
        });
        if (launched.status !== 'started') over();
        return launched;
      } catch (err) {
        over();
        throw err;
      }
    },
    // Both read the run record (spec `turns-survive-restarts` §3.4.1).
    isBusy(sessionId) {
      return (port()?.list(sessionId) ?? []).some((run) => TURN_BEGUN.has(run.status));
    },
    lastError(sessionId) {
      // The chat's newest run: after a failed beat, the beat's own, with its runtime's line.
      const newest = port()?.list(sessionId).at(-1);
      return newest?.ending === 'failed' ? (newest.endingDetail.failure?.text ?? null) : null;
    },
    async rename(agent, sessionId, title) {
      if (!runtimeRegistry.has(agent.runtime)) return;
      const runtime = runtimeRegistry.get(agent.runtime);
      const { cwd } = await resolveSessionCwd({ agentPath: agent.projectPath });
      await runtime.renameSession(runtime.getInternalSessionId(sessionId) ?? sessionId, title, cwd);
    },
  };
}

/**
 * Whether a turn of this agent's own is running now, in any of its chats: the
 * cadence table's "something it owns is in flight" (§3.2). Read from the run
 * record (spec `turns-survive-restarts` §3.4.1): a live run that has started,
 * shown under this agent. That counts a chat in a worktree or subfolder of its
 * home, or one made with no agent path, as the folder lookup always did.
 *
 * @param port - The space face.
 * @param agentId - The agent.
 */
export function ownTurnRunning(port: Pick<SpaceTurnPort, 'liveRuns'>, agentId: string): boolean {
  return port
    .liveRuns()
    .some((run) => TURN_BEGUN.has(run.status) && runAgentForDisplay(run) === agentId);
}
