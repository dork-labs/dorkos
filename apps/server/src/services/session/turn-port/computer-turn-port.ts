/**
 * The computer face of the turn port on this Mac (spec `turns-survive-restarts`
 * §3.1, §3.3, DOR-5157): a thin layer over `dispatchSessionMessage`, so a run
 * the space face saved takes exactly the path every other message takes, and
 * the dispatcher's own hook writes its moments on the run (§4.7).
 *
 * Only `services/runs` calls it, through `turn-port/index.ts`; startup builds
 * and installs it. Its requests are plain data (`TurnStartRequest`): the
 * runtime and the projector are resolved by the launch path, Mesh and the room
 * binding read from startup references. A command intent runs on its own path
 * (`command-intent-launch.ts`).
 *
 * **What it answers.** `accepted`, or a refusal from the closed list in
 * `@dorkos/shared/turn-port`:
 *
 * - `already_held` when this computer already holds the run: waiting in the
 *   dispatcher, launching, or running. Nothing is started twice.
 * - `chat_busy` when the run's words stay at their source and a live run
 *   holds its chat. A chat busy with no run behind it (a summary, an open
 *   ask, a delivery the runtime owes) is not refused: the dispatcher parks
 *   the run without a queue row and starts it at that busy state's own wake.
 * - The door's own refusals and `agent_paused`, as `launch-session.ts`
 *   answers them before anything is bound or queued.
 *
 * **Where the words wait.** A run whose words wait in the composer
 * (`wordsWaitInComposer`) is queued as a row, recorded on its run; never a
 * continuation after a restart, whose words are DorkOS's own. Any other run is
 * handed over without one (`wordsAtSource`): never forced at its wait bound,
 * and handed back when a launch starts no turn (transition 8).
 *
 * **Who it runs as.** The lock identity names the run, and a mini app's run
 * keeps the extension's prefix, so its turn carries the outsider mark as a
 * mini app's message always has (DOR-4594); a beat's takes the heartbeat's;
 * a web message keeps the relay's, never read as the owner's clean send (DOR-4693). A chat message runs as the chat that sent it
 * (`askedByRef`), which is how the dispatcher holds it to that chat's level,
 * keeps it behind the person's words and joins it with its neighbours; one
 * that names no sending chat is refused before anything is queued (T6). A
 * chat message that opens a new direct chat carries its birth record as plain
 * data (`newDirectChat`), which the launch path certifies as it did when the
 * sender called it itself (T6b). A message sent by the chat box runs under
 * its window's id and carries the launch details the route always handed the
 * launch path (`chatBox`, T6c), checked in `chat-box-launch.ts`; a steer or a
 * stage that lands without a turn ends its run `superseded` at once. `handOver`
 * answers what `start` does, plus an accepted run's receipt or a refusal's sentence.
 *
 * @module services/session/turn-port/computer-turn-port
 */
import type { MeshCore } from '@dorkos/mesh';
import type { AgentRuntime, TurnPermissionBound } from '@dorkos/shared/agent-runtime';
import {
  isRelayOrigin,
  personsOwnStart,
  startWords,
  TurnStartRequestSchema,
  wordsWaitInComposer,
  type RefusalReason,
  type TurnOrigin,
  type TurnStartRequest,
} from '@dorkos/shared/turn-port';
import { EXTENSION_CLIENT_PREFIX } from '@dorkos/shared/extension-id';
import {
  NO_ACCOUNT_LEDGER,
  type ResolvedAccountFactsQuestion,
  type TurnAccountFacts,
  type ChatAccountOutRequest,
  type ContinueChatRequest,
  type FollowChatAnswer,
  type FollowChatRequest,
} from '@dorkos/shared/turn-account';
import { relayClientId } from '@dorkos/shared/session-relay';
import type { PermissionModeId } from '@dorkos/shared/schemas';
import type { RoomSessionPlacePort } from '../../workspace/room-session-place.js';
import { holdsCappedLaunch, type PreparedLaunch } from '../launch/launch-cap.js';
import {
  dispatchSessionMessage,
  isSessionLaunchRefusal,
  type DispatchSessionMessageOpts,
  type DispatchSessionMessageResult,
  type LaunchCapFull,
  type SessionLaunchRefusal,
} from '../launch/launch-session.js';
import { HEARTBEAT_CLIENT_PREFIX } from '../launch/dispatch-options.js';
import type { AgentRunBirth } from '../../core/runtime-seam/run-birth-source.js';
import { cancelPendingDispatch } from '../message-dispatcher/queue-upkeep.js';
import { cancelQueuedMessage, tookOff } from '../queued-message-edits.js';
import { launching, pending } from '../message-dispatcher/state.js';
import { isOriginalChat, queueKeyOf } from '../resolution/session-key-registry.js';
import { isRunHeld, turnFacts } from './facts.js';
import { toRuns } from '../message-dispatcher/run-feed.js';
import { chatBoxLaunchOf, landedWithoutTurn } from './chat-box-launch.js';
import { chatMessageLaunchOf, type TodoLaunchReader } from './chat-message-launch.js';
import { protectedRuntimeMoved, protectedTurnOf } from './protected-start.js';
import { markLaunchDead } from './protected-line.js';
import { stopRunTurn } from './run-events.js';
import { pauseHere, resumeHere } from './pause/pause-set.js';
import type { AnswerRuntime } from '../../../lib/computer/answer-at-runtime.js';
import { answerRunTurnWith } from './intents/answer-run-turn.js';
import {
  holdsChatBackground,
  stopChatBackground,
  stopRunTaskWith,
} from './stop-background-work.js';
import {
  launchReadsOf,
  wakeOnlyBounds,
  watcherWakeRefusal,
  type LaunchRegistry,
} from './launch-reads.js';
import type { ComputerTurnPort, HandOverResult } from './computer-face.js';
import { turnPortClientId } from './client-id.js';
import { launchRoomTurn, type RoomLaunchDeps } from './room-launch.js';
import { launchCommandIntent, turnTrustOf } from './intents/command-intent-launch.js';
import { extensionStartHandover, type ExtensionStartDestination } from './extension-start.js';

/** What the computer face needs at startup. */
export interface ComputerTurnPortDeps {
  /** Stable destination and receipt store, supplied privately by composition. */
  extensionStart?: ExtensionStartDestination;
  /** Mesh, when it is running: resolves an agent's Mesh id to its home. */
  meshCore: () => Pick<MeshCore, 'getProjectPath' | 'listWithPaths'> | undefined;
  /** Optional local receipt for an admitted standalone to-do. */
  todoLaunch?: TodoLaunchReader | undefined;
  /** This is an agent computer: its home keeps the to-dos and matched each before it sent it. */
  homeSavesTodos?: boolean;
  /** The room binding port, read at call time. */
  roomSessionPlace: () => RoomSessionPlacePort | undefined;
  /** Local first-write evidence when an agent run chose a new chat. */
  agentRunBirth?: (request: TurnStartRequest, agentPath: string) => AgentRunBirth | undefined;
  /** The launch path; tests stand in a thinner one. */
  dispatch?: (
    opts: DispatchSessionMessageOpts
  ) => Promise<DispatchSessionMessageResult | LaunchCapFull>;
  /** What a room turn's launch needs (T10); without it this computer refuses room turns. */
  roomLaunch?: RoomLaunchDeps;
  /**
   * The runtime a chat is bound to, or `undefined` when it has none (never a
   * default): what a protected start's binding is checked against (T11b).
   */
  boundRuntimeOf?: (sessionId: string) => string | undefined;
  /**
   * How this Mac reads the accounts a run could use (DOR-5190), given how many
   * turns run on an account now; startup composes it. Without it nothing is
   * known and every run stays where it was going.
   */
  accountFacts?: (
    question: ResolvedAccountFactsQuestion,
    liveRunsOn: (accountId: string) => number
  ) => Promise<TurnAccountFacts>;
  /**
   * Whether a launch on this computer would bill per token whatever account it
   * names (a stored or inherited API key): then no account is a move target
   * that is surely a subscription, so nothing is known and every run stays
   * where it was going (DOR-3248: an automatic move never lands on anything
   * that bills). Absent reads as yes: a move needs proof it lands on a
   * subscription, so without the check nothing moves.
   */
  billsPerToken?: () => boolean;
  /**
   * Make the new chat an agent's run goes on in when its chat's account is out
   * (DOR-5190, `continueOnAccount` in `session/fleet`); startup wires it.
   * Without it nothing continues elsewhere.
   */
  continueChat?: (request: ContinueChatRequest) => Promise<string>;
  /** Follow a chat's automatic moves (`followMovedChat`); startup wires it. */
  followChat?: (request: FollowChatRequest) => Promise<FollowChatAnswer>;
  /** Write a person's out chat's usage limit (`recordChatAccountOut`); startup wires it. */
  chatAccountOut?: (request: ChatAccountOutRequest) => void;
  /**
   * This computer's runtimes, for the three launch reads (`launchFacts`,
   * `folderMayHoldTurns`, `chatBusy`; T17c). Without it the face gives no answer.
   */
  registry?: LaunchRegistry;
  /** The runtime a chat runs on; without it "Stop all background work" is `unsupported`. */
  runtimeOf?: (
    sessionId: string
  ) => Promise<
    Pick<AgentRuntime, 'stopBackgroundWork' | 'holdsBackgroundWork' | 'stopTask'> & AnswerRuntime
  >;
  /** The chat a run ran in, for a task stop after its turn ended. */
  chatOfRun?: (runId: string) => string | undefined;
}

/** The launch path's refusals, as the port names them. */
const DOOR_REFUSALS: Record<SessionLaunchRefusal['refused'], RefusalReason> = {
  INVALID_AGENT_PATH: 'invalid_agent_path',
  UNKNOWN_RUNTIME: 'unknown_runtime',
  ROOM_SESSION_MOVED: 'room_session_moved',
  DESK_NOT_OWN: 'desk_not_own',
  ACCOUNT_NOT_ALLOWED: 'account_not_allowed',
  AGENT_PAUSED: 'agent_paused',
  PACKAGE_COMMAND_UNAVAILABLE: 'package_command_unavailable',
  RESTORED_COMMAND_MISSING: 'package_command_unavailable',
  RESTORED_COMMAND_WAITING: 'package_command_unavailable',
};

/**
 * Hand the run to the launch path, answering a runtime mismatch (the start's
 * runtime is not the one its agent's computer runs) as the refusal it is:
 * asking again cannot change it.
 */
async function dispatchOrRefuse(
  dispatch: NonNullable<ComputerTurnPortDeps['dispatch']>,
  opts: DispatchSessionMessageOpts
): Promise<DispatchSessionMessageResult | LaunchCapFull | 'runtime_mismatch'> {
  try {
    return await dispatch(opts);
  } catch (err) {
    if (err instanceof Error && err.message === 'COMPUTER_RUNTIME_MISMATCH') {
      return 'runtime_mismatch';
    }
    throw err;
  }
}

/** Whether another run is live in the request's chat (§3.1, `chat_busy`). */
function chatBusyFor(request: TurnStartRequest): boolean {
  const live = turnFacts()?.dispatcher.liveRunOf(queueKeyOf(request.sessionId));
  return live !== undefined && live !== request.runId;
}

/**
 * The lock identity of a run's turn: the run itself, under the extension
 * prefix for a mini app and the heartbeat prefix for a beat, whose context
 * record names its place by it.
 */
function clientIdOf(runId: string, origin: TurnOrigin): string {
  if (origin.kind === 'extension-message' || origin.kind === 'extension-start') {
    return `${EXTENSION_CLIENT_PREFIX}${runId}`;
  }
  if (origin.kind === 'session-relay') return relayClientId(runId);
  // An account move and an account's resume keep the identity their direct call gave (T6e).
  if (origin.kind === 'account-handoff' || origin.kind === 'account-resume') return origin.kind;
  return origin.kind === 'heartbeat'
    ? `${HEARTBEAT_CLIENT_PREFIX}${runId}`
    : turnPortClientId(runId);
}

/**
 * Build the computer face over this Mac's dispatcher.
 *
 * @param deps - Mesh, the room binding port and, in tests, the launch path.
 */
export function createComputerTurnPort(deps: ComputerTurnPortDeps): ComputerTurnPort {
  const dispatch = deps.dispatch ?? dispatchSessionMessage;
  const stopTask = stopRunTaskWith(deps.runtimeOf, deps.chatOfRun);
  // Hand-overs still inside the launch path (its awaits before the dispatcher
  // has the plan): held as surely as a pending or launching one.
  const inFlight = new Set<string>();
  const holds = (runId: string): boolean =>
    inFlight.has(runId) || pending.has(runId) || launching.has(runId) || isRunHeld(runId);
  // The account each run was handed, while this computer holds it: how many
  // turns run on an account, so two runs let go close together spread out.
  const accountOfRun = new Map<string, string>();
  const liveRunsOn = (accountId: string): number => {
    let count = 0;
    for (const [runId, account] of accountOfRun) {
      if (!holds(runId)) accountOfRun.delete(runId);
      else if (account === accountId) count += 1;
    }
    return count;
  };
  async function handOver(
    input: unknown,
    source?: DispatchSessionMessageOpts['chatBirthSource'],
    prepared?: PreparedLaunch
  ): Promise<HandOverResult> {
    const request = TurnStartRequestSchema.parse(input);
    if (holds(request.runId)) return { answer: { refused: 'already_held' } };
    if (prepared && !holdsCappedLaunch(prepared.reservation, request))
      return { answer: { refused: 'chat_busy' }, capFull: true };
    if (request.room) return handOverRoom(request, request.room);
    // A continuation (attempt 2 on, §7.3) carries DorkOS's own words, never a person's: they
    // stay at their source, out of every composer, whatever origin it copied. A run with a
    // deadline never waits as a row either (§3.5, T7).
    const composer = wordsWaitInComposer(request) && request.attempt === 1;
    const chatBusy = chatBusyFor(request);
    if (!composer && chatBusy) return { answer: { refused: 'chat_busy' } };
    if (request.prepare || request.additionalDirectories) {
      // Only a room's turn launches with them (T10, `handOverRoom`).
      throw new Error('Only a room’s turn carries launch options');
    }
    if (request.task && request.origin.kind !== 'schedule') {
      throw new Error('Only a schedule’s run carries a task’s level');
    }
    if (request.relay && !isRelayOrigin(request.origin)) {
      throw new Error('Only a relay delivery’s run carries a relay turn’s level');
    }
    // The binding (T11b, §4.7): a protected start names the runtime its source
    // was accepted for, and a chat bound to another since is refused here.
    if (protectedRuntimeMoved(request, deps.boundRuntimeOf))
      return { answer: { refused: 'runtime_mismatch' } };
    const unreachable = watcherWakeRefusal(request, deps.registry);
    if (unreachable) return { answer: { refused: unreachable } };
    // A wake into a scheduled run's chat or an agent's direct chat (one-wake §4.6, O14).
    const wakeBounds = wakeOnlyBounds(request, deps.registry);
    const ceiling = boundsBoth(request.permissionCeiling, wakeBounds?.permissionCeiling);
    let agentPath: string | undefined;
    if (request.agentId !== undefined) {
      agentPath = deps.meshCore()?.getProjectPath(request.agentId);
      if (agentPath === undefined) return { answer: { refused: 'invalid_agent_path' } };
    }
    // A message by the chat box runs under its window's id, as it always has (T6c).
    const box = chatBoxLaunchOf(request);
    const place = deps.roomSessionPlace();
    const message = chatMessageLaunchOf(
      request,
      agentPath,
      place,
      deps.todoLaunch,
      deps.homeSavesTodos
    );
    const clientId =
      box?.clientId ?? message?.clientId ?? clientIdOf(request.runId, request.origin);
    const agentRun =
      agentPath &&
      (request.origin.kind === 'heartbeat' || request.origin.kind === 'extension-message')
        ? deps.agentRunBirth?.(request, agentPath)
        : undefined;
    if (request.accountRef !== undefined) accountOfRun.set(request.runId, request.accountRef);
    const protectedTurn = request.protectedWords || prepared ? protectedTurnOf(request) : undefined;
    if (prepared && protectedTurn) {
      const lineHolds = protectedTurn.lineHolds;
      protectedTurn.lineHolds = () => lineHolds?.() !== false && prepared.ownerIsCurrent();
    }
    // A command intent runs under the identity its typed message would (W9).
    if (request.commandIntent && !deps.registry) {
      throw new Error('This computer does not run command intents');
    }
    // Nothing awaits between admission's cap check and the launch path's own
    // claim of a slot, which it takes before its first await.
    inFlight.add(request.runId);
    if (request.commandIntent && deps.registry) {
      return launchCommandIntent(deps.registry, request, clientId, ceiling).finally(() =>
        inFlight.delete(request.runId)
      );
    }
    const result = await dispatchOrRefuse(dispatch, {
      sessionId: request.sessionId,
      origin: request.origin,
      runId: request.runId,
      messageId: box?.messageId ?? request.runId,
      ...(prepared ? { preparedLaunch: prepared } : {}),
      ...message,
      ...(agentRun ? { chatBirthSource: { agentRun } } : {}),
      ...(composer ? {} : { wordsAtSource: true as const }),
      request: {
        content: startWords(request),
        ...(request.cwd !== undefined ? { cwd: request.cwd } : {}),
        ...(agentPath !== undefined ? { agentPath } : {}),
        ...(request.seedContext !== undefined ? { seedContext: request.seedContext } : {}),
        ...(request.runtime !== undefined ? { runtime: request.runtime } : {}),
        ...(request.accountRef !== undefined ? { account: request.accountRef } : {}),
        ...box?.request,
      },
      ...box?.launch,
      ...(source ? { chatBirthSource: source } : {}),
      clientId,
      meshCore: deps.meshCore() as MeshCore | undefined,
      roomSessionPlace: place,
      ...(request.launcher ? { launcher: request.launcher } : {}),
      // A composer's words into a busy chat add no turn beside the running one.
      countsTowardLaunchCap:
        !personsOwnStart(request) && request.origin.kind !== 'room' && !(composer && chatBusy),
      ...(request.unattended || wakeBounds ? { unattended: true } : {}),
      ...(request.continuationHold ? { continuationHold: true as const } : {}),
      ...(request.continues ? { continues: true as const } : {}),
      // The space side's rule over the origin it sent: the computer adds, never sources (§6.4).
      // A wake's own bounds tighten the ceiling, never loosen it (one-wake §4.6).
      ...turnTrustOf(request, ceiling),
      turnOptions: {
        ...(request.systemPromptAppend !== undefined
          ? { systemPromptAppend: request.systemPromptAppend }
          : {}),
        ...(request.settings ? { settings: request.settings } : {}),
        ...(request.approvalVerdict ? { approvalVerdict: request.approvalVerdict } : {}),
        ...(request.task
          ? {
              taskTurn: {
                permissionMode: request.task.permissionMode as PermissionModeId,
                ...(request.task.approvedAllow
                  ? { approvedAllow: request.task.approvedAllow }
                  : {}),
              },
            }
          : {}),
        ...(request.relay ? { relayTurn: request.relay } : {}),
        ...(protectedTurn ? { protectedTurn } : {}),
        ...(prepared ? { whenBusy: 'refuse' as const } : {}),
      },
    }).finally(() => inFlight.delete(request.runId));
    if (result === 'runtime_mismatch') return { answer: { refused: 'runtime_mismatch' } };
    if ('capFull' in result) return { answer: { refused: 'chat_busy' }, capFull: true };
    if (isSessionLaunchRefusal(result)) {
      return {
        answer: { refused: DOOR_REFUSALS[result.refused] },
        refusal: {
          code: result.refused,
          message: result.message,
          ...(result.agentId !== undefined ? { agentId: result.agentId } : {}),
          ...(result.launcherRefused !== undefined
            ? { launcherRefused: result.launcherRefused }
            : {}),
          ...(result.accountError
            ? {
                account: {
                  projectName: result.accountError.project?.name ?? null,
                  accountId: result.accountError.accountId,
                },
              }
            : {}),
        },
      };
    }
    if (!result.accepted) {
      if (prepared) return { answer: { refused: 'chat_busy' } };
      throw new Error('The dispatcher did not take a run it was handed');
    }
    // A steer or a stage that landed without a turn ends its run now: no
    // queue row holds its words, and none may run them a second time (§3.8).
    if (landedWithoutTurn(result)) {
      toRuns('landed', (feed) => feed.landedWithoutTurn(request.runId), undefined);
    }
    return {
      answer: { accepted: true },
      receipt: {
        ...(result.canonicalId !== undefined ? { canonicalId: result.canonicalId } : {}),
        queued: result.queued,
        queuePosition: result.queuePosition,
        outcome: result.outcome,
        ...(result.warnings ? { warnings: result.warnings } : {}),
      },
    };
  }
  /**
   * A room's turn (T10): its own launch, under the run's own lock identity
   * (T10b-2), refused `chat_busy` by any turn already holding the chat. It never
   * counts toward the launch cap, as no room turn ever has.
   */
  async function handOverRoom(
    request: TurnStartRequest,
    room: NonNullable<TurnStartRequest['room']>
  ): Promise<HandOverResult> {
    if (request.origin.kind !== 'room') throw new Error('Only a room’s run carries a room turn');
    if (!deps.roomLaunch) throw new Error('This computer does not launch room turns yet');
    // A room's words stay at the room, never in a composer (§3.1).
    if (chatBusyFor(request)) return { answer: { refused: 'chat_busy' } };
    inFlight.add(request.runId);
    try {
      return await launchRoomTurn(deps.roomLaunch, { ...request, room });
    } finally {
      inFlight.delete(request.runId);
    }
  }
  return {
    holds,
    prepared: {
      holdsSlot: holdsCappedLaunch,
      isOriginalChat,
      handOver: (request, prepared) => handOver(request, undefined, prepared),
    },
    withdraw: (runId) => {
      // A protected launch already under way is dropped at the line (T11b).
      markLaunchDead(runId);
      if (inFlight.has(runId) || launching.has(runId)) return false;
      if (pending.has(runId)) cancelPendingDispatch(runId);
      return true;
    },
    removeQueued: (sessionId, runId) => tookOff(cancelQueuedMessage(sessionId, runId)),
    // Only this run's own turn, or one item of it: the queue and any other run are left alone.
    stop: async (runId, backgroundWorkId) =>
      backgroundWorkId === undefined ? stopRunTurn(runId) : stopTask(runId, backgroundWorkId),
    answer: answerRunTurnWith(deps.runtimeOf),
    pause: (pause, runIds) => pauseHere(pause, runIds, { holds, stop: stopRunTurn }),
    resume: resumeHere,
    stopBackgroundWork: (sessionId) => stopChatBackground(deps.runtimeOf, sessionId),
    holdsBackgroundWork: (sessionId) => holdsChatBackground(deps.runtimeOf, sessionId),
    // The three launch reads (T17c), when startup handed this face the runtimes to read.
    ...(deps.registry
      ? launchReadsOf({ registry: deps.registry, roomSessionPlace: deps.roomSessionPlace })
      : {}),
    async start(input) {
      const handed = await handOver(input);
      // The worker's hand-over retries with its backoff, as it always has.
      if (handed.capFull)
        throw new Error('The launch cap filled between admission and the hand-over');
      return handed.answer;
    },
    handOver: (request) => handOver(request),
    ...(deps.extensionStart
      ? { extensionStart: extensionStartHandover(deps.extensionStart, handOver) }
      : {}),
    async accountFacts(question) {
      if (!deps.accountFacts || deps.billsPerToken?.() !== false) return NO_ACCOUNT_LEDGER;
      try {
        // A start that names no runtime or folder runs where its chat or agent does.
        const agentPath =
          question.agentPath ??
          (question.agentId !== undefined
            ? deps.meshCore()?.getProjectPath(question.agentId)
            : undefined);
        const cwd = question.cwd ?? agentPath;
        const runtime =
          question.runtime ??
          (agentPath !== undefined
            ? await deps.roomLaunch?.runtimeTypeOf({ sessionId: question.sessionId, agentPath })
            : undefined);
        if (cwd === undefined || runtime === undefined) return NO_ACCOUNT_LEDGER;
        return await deps.accountFacts({ ...question, cwd, runtime }, liveRunsOn);
      } catch {
        return NO_ACCOUNT_LEDGER;
      }
    },
    async continueChat(request) {
      if (!deps.continueChat) return { refused: 'not_supported' };
      try {
        return { sessionId: await deps.continueChat(request) };
      } catch (err) {
        const code = (err as { code?: unknown }).code;
        return { refused: typeof code === 'string' ? code : 'not_started' };
      }
    },
    ...(deps.followChat ? { followChat: deps.followChat } : {}),
    async chatAccountOut(request) {
      try {
        deps.chatAccountOut?.(request);
      } catch {
        // The limit is the composer's cue only: the run already ended, saying why.
      }
    },
  };
}

/**
 * One ceiling that is no looser than either: a list of bounds resolves to the
 * strictest of them (`resolveCeilingLevel`), so the space side's ceiling and a
 * wake's bound both hold.
 *
 * @param sent - The ceiling the start carried.
 * @param added - The one this computer adds.
 */
function boundsBoth(
  sent: TurnStartRequest['permissionCeiling'],
  added: TurnPermissionBound | undefined
): TurnStartRequest['permissionCeiling'] {
  if (added === undefined) return sent;
  if (sent === undefined) return added;
  const bounds: readonly TurnPermissionBound[] = Array.isArray(sent)
    ? (sent as readonly TurnPermissionBound[])
    : [sent as TurnPermissionBound];
  // An empty list is read-only, stricter than anything added: keep it as it is.
  if (bounds.length === 0) return sent;
  return [...bounds, added];
}
