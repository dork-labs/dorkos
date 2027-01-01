/**
 * A room turn's launch on this Mac (spec `turns-survive-restarts` §3.10 T10a,
 * DOR-5221): what `room-turn-runner.ts` did with turn code before rooms
 * started their turns through the turn port, now on the computer side.
 *
 * **What it decides, as the runner did.** The runtime is the one the chat is
 * bound to, else the agent's manifest's (ADR-0255, DOR-764); a chat bound to a
 * runtime this server does not run is refused `unknown_runtime`, naming it
 * (DOR-1720). An OpenCode chat that still stands in the room's copy of its
 * files cannot move home (spec `agent-home-desk` §8.1), so it is refused
 * `room_session_moved` and the room starts a fresh chat. A chat with no
 * settings row yet launches at its agent's level and defaults, unless a
 * stranger's message started it (DOR-1917, DOR-604). The chat's owner row is
 * written at launch and taken back when no turn runs (DOR-2447). A seat the room
 * minted for this chat carries its pending birth into that first write, and a
 * launch whose required write fails does not run (DOR-1692).
 *
 * **How the room reads its turn.** The chat's events of this run's turn are
 * forwarded to the run's watchers (`forwardRunSessionEvents`), from just after
 * its own `turn_start` to its `turn_end`.
 *
 * **A busy chat.** The turn launches under the run's own lock identity and
 * the port's default busy rule (T10b-2). A chat with a live run is refused
 * `chat_busy` at the computer face: a room trigger's run goes back in line, and
 * an aside or a hand-off seat turn ends on it (`endIfBusy`). A re-mention behind
 * the member's own last turn (DOR-1230) waits on the member's slot in
 * admission's room rule, not here.
 *
 * Nothing here imports another domain: startup hands in the runtime registry
 * and the runtime ladder (`RoomLaunchDeps`).
 *
 * @module services/session/turn-port/room-launch
 */
import type { DbTransaction } from '@dorkos/db';
import type { ContinuationBirthWriteContext } from '../../core/runtime-seam/session-birth-write.js';
import { getChatLinkStore } from '../fleet/chat-link-store.js';
import type { RoomContextData } from '@dorkos/shared/additional-context';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { PermissionModeId } from '@dorkos/shared/schemas';
import { startWords, type TurnOrigin, type TurnStartRequest } from '@dorkos/shared/turn-port';
import { logger } from '../../../lib/logger.js';
import type { RoomSeatSource } from '@dorkos/shared/turn-chat-box';
import { dispatchMessage } from '../message-dispatcher.js';
import { interruptChatOrStart } from '../message-dispatcher/turn-deps.js';
import { getOrCreateProjector } from '../session-state-projector.js';
import { persistenceModeFor } from '../projector-persistence.js';
import { resolveAgentLaunchLevel } from '../resolution/agent-launch-level.js';
import { resolveUnattendedSessionDefaults } from '../resolution/resolve-session-defaults.js';
import type { HandOverResult } from './computer-face.js';
import { turnPortClientId } from './client-id.js';
import { prepareTurnLaunch } from './preparers.js';
import { RequiredLaunchWriteError } from '../launch/prepare-turn-launch.js';
import { sessionStandsInRoomCopy } from '@dorkos/shared/room-session-copy';
import { warnIfTurnCannotPost } from './room-launch-guards.js';
import { forwardRunSessionEvents, holdRunStopper } from './run-events.js';

/** What a room turn's launch needs from outside turn code, handed in by startup. */
export interface RoomLaunchDeps {
  /** The runtime registry's reads and the chat's owner row. */
  runtimes: {
    has(type: string): boolean;
    get(type: string): AgentRuntime;
    getSessionSettings(sessionId: string): Promise<unknown>;
    persistSessionRuntime(
      sessionId: string,
      type: string,
      origin: TurnOrigin,
      agentPath: string,
      birth?: RoomSeatSource | ContinuationBirthWriteContext
    ): Promise<boolean>;
    forgetUnstartedSession(sessionId: string): Promise<unknown>;
  };
  /** The chat's bound runtime, else its agent's manifest's (`resolveTurnRuntimeType`). */
  runtimeTypeOf(turn: { sessionId: string | null; agentPath: string }): Promise<string>;
  /** The pending birth of the room seat a chat is bound to, when the room minted it. */
  pendingSeatBirth?(sessionId: string): RoomSeatSource | undefined;
  /** The run record rechecks its own admitted account move in the first bind transaction. */
  continuedRoomRunIsCurrent?(
    tx: DbTransaction,
    request: Pick<TurnStartRequest, 'sessionId' | 'runId' | 'accountRef' | 'attempt'>
  ): boolean;
}

/**
 * Launch one room turn: the computer face's answer for a request with a `room` block.
 *
 * @param deps - The registry and the runtime ladder.
 * @param request - The run's plain request; `room` set.
 */
export async function launchRoomTurn(
  deps: RoomLaunchDeps,
  request: TurnStartRequest & { room: NonNullable<TurnStartRequest['room']> }
): Promise<HandOverResult> {
  const { room, sessionId } = request;
  const cwd = request.cwd ?? room.agentPath;
  // The room's own bag, as the room built it; the port carried it as JSON.
  const roomContext = JSON.parse(room.context) as RoomContextData;
  const boundId = room.bound ? sessionId : null;
  const runtimeType = await deps.runtimeTypeOf({ sessionId: boundId, agentPath: room.agentPath });
  if (!deps.runtimes.has(runtimeType)) {
    return {
      answer: { refused: 'unknown_runtime' },
      refusal: {
        code: 'UNKNOWN_RUNTIME',
        message: `Chat '${boundId ?? 'unbound'}' is bound to runtime '${runtimeType}', which is not registered on this server.`,
        runtime: runtimeType,
      },
    };
  }
  const runtime = deps.runtimes.get(runtimeType);
  if (
    boundId !== null &&
    runtimeType === 'opencode' &&
    (await sessionStandsInRoomCopy(runtime, boundId, {
      agentPath: room.agentPath,
      worktree: room.worktree ?? null,
    }))
  ) {
    return {
      answer: { refused: 'room_session_moved' },
      refusal: {
        code: 'ROOM_SESSION_MOVED',
        message: 'This chat stands in the room’s files; a fresh one starts at home.',
      },
    };
  }
  await warnIfTurnCannotPost({ runtime, cwd, sessionId, agentPath: room.agentPath });
  const capabilities = runtime.getCapabilities();
  // A room turn is the one place a chat's first turn runs before its row
  // exists, so its level and defaults are handed to that turn directly.
  const isNewSession = (await deps.runtimes.getSessionSettings(sessionId)) === null;
  const externalAuthor = request.origin.kind === 'room' && request.origin.externalAuthor;
  const unattendedMode: PermissionModeId | undefined =
    isNewSession && !externalAuthor
      ? (await resolveAgentLaunchLevel({ agentPath: room.agentPath, capabilities })).mode
      : undefined;
  const seed = isNewSession
    ? await resolveUnattendedSessionDefaults({
        runtimeType,
        agentPath: room.agentPath,
        declared: capabilities.settings,
      })
    : {};
  const projector = getOrCreateProjector(sessionId, cwd, {
    persist: persistenceModeFor(capabilities),
  });
  const owner = ownerRow(deps, request, runtimeType);
  let startSeq: number | null = null;
  // **A stop reaches the runtime this turn is committed to** (DOR-1721), from
  // the moment it is chosen until the turn can no longer be running, under the
  // id the runtime last named the chat: a stop is never re-derived from the
  // manifest, which a first turn's edit can change under it.
  let stopId = sessionId;
  const letGoStop = holdRunStopper(
    request.runId,
    () => interruptChatOrStart(stopId, runtime),
    () => stopId
  );
  // The owner row is on record before the room reads the turn as over, as it
  // was when the room wrote it itself (a failed turn's recovery reads it).
  let ownerWritten: Promise<void> = Promise.resolve();
  const stopForwarding = forwardRunSessionEvents(
    request.runId,
    projector,
    projector.getCursor(),
    () => startSeq,
    letGoStop,
    () => ownerWritten
  );
  const result = await dispatchMessage({
    sessionId,
    clientId: turnPortClientId(request.runId),
    content: startWords(request),
    cwd,
    forAgent: room.agentPath,
    runId: request.runId,
    messageId: request.runId,
    origin: request.origin,
    // Run at launch: the owner row first, then the room's files step.
    prepareLaunch: async () => {
      await owner.record(sessionId, true);
      if (!request.prepare) return {};
      const launched = await prepareTurnLaunch(request.prepare, sessionId);
      return launched.files ? { roomContext: { ...roomContext, files: launched.files } } : {};
    },
    roomContext,
    ...(request.accountRef !== undefined ? { accountHint: request.accountRef } : {}),
    ...(request.seedContext !== undefined ? { seedContext: request.seedContext } : {}),
    roomTurn: {
      roomId: room.roomId,
      authorId: room.authorId,
      turnId: room.turnId,
      cwd,
      ...(room.worktree !== undefined ? { worktree: room.worktree } : {}),
      agentPath: room.agentPath,
      aheadOfMain: room.aheadOfMain ?? null,
      ...(room.turnStarter !== undefined ? { turnStarter: room.turnStarter } : {}),
      ...(room.teammate ? { teammate: true as const } : {}),
      ...(room.untrustedText ? { untrustedText: true as const } : {}),
      // The seat's first turn (DOR-5645): only such a seat may count as started by the team.
      ...(isNewSession ? { firstTurn: true as const } : {}),
    },
    ...(request.systemPromptAppend !== undefined
      ? { systemPromptAppend: request.systemPromptAppend }
      : {}),
    settings: seed,
    ...(unattendedMode !== undefined ? { newSessionPermissionMode: unattendedMode } : {}),
    ...(request.permissionCeiling !== undefined
      ? { permissionCeiling: request.permissionCeiling }
      : {}),
    ...(request.additionalDirectories?.length
      ? { additionalDirectories: request.additionalDirectories }
      : {}),
    ...(request.carriedMarks ? { carriedMarks: request.carriedMarks } : {}),
    ...(request.wordsFrom ? { wordsFrom: request.wordsFrom } : {}),
    // Set when a restart cut the turn: its chat's bound is read again as it starts.
    ...(request.continuationHold ? { continuationHold: true as const } : {}),
    ...(request.continues ? { continues: true as const } : {}),
    projector,
    runtime,
    // The port's default busy rule, as every other run's: a chat with a live run was
    // refused `chat_busy` at the computer face, and a stream still closing is waited
    // out. The words stay at the room, so no queue row is written (T10b-2).
    wordsAtSource: true,
    onTurnStart: (seq) => {
      startSeq = seq;
    },
    // An accepted trigger dropped or handed back before it ever started: nothing
    // is left to read, and a chat it minted is taken back.
    onSettled: (outcome) => {
      if (outcome !== 'failed' || startSeq !== null) return;
      stopForwarding();
      void owner.forget();
    },
    onError: (err) => {
      logger.warn('[rooms] triggered turn errored', {
        sessionId,
        roomId: room.roomId,
        error: err instanceof Error ? err.message : String(err),
      });
    },
  }).catch(async (err: unknown) => {
    stopForwarding();
    await owner.forget();
    throw err;
  });
  if (!result.accepted) {
    // Under the port's default rule the dispatcher takes every launch it reaches
    // (a busy chat was refused at the computer face); answered as that refusal.
    stopForwarding();
    await owner.forget();
    return { answer: { refused: 'chat_busy' } };
  }
  const canonicalId = result.canonicalId ?? sessionId;
  stopId = canonicalId;
  // The turn started, so the chat is real: record which runtime owns it. Not
  // awaited here: the room is told the canonical id first, so a tool call
  // inside a fast turn already sees it (spec `tool-only-room-replies` §D8); the
  // turn's end reaches the room only once it is written. It logs its own failure.
  ownerWritten = owner.record(canonicalId, false);
  return {
    answer: { accepted: true },
    receipt: {
      canonicalId,
      queued: result.queued,
      queuePosition: result.queuePosition,
      outcome: result.outcome,
    },
  };
}

/**
 * Write the chat's owner row at launch. Only this launch's disposable id can
 * be taken back when no turn runs. Log failed writes, and stop the launch if
 * the write was required to record a seat's or continuation's pending birth.
 *
 * @param deps - The registry and the readers for the seat and run.
 * @param request - The run's plain request; `room` set.
 * @param runtimeType - The runtime the chat runs on.
 * @internal Exported for testing.
 */
export function ownerRow(
  deps: RoomLaunchDeps,
  request: TurnStartRequest & { room: NonNullable<TurnStartRequest['room']> },
  runtimeType: string
): { record(id: string, atLaunch: boolean): Promise<void>; forget(): Promise<void> } {
  const { room, sessionId } = request;
  let minted = false;
  return {
    async record(id, atLaunch) {
      const seat = atLaunch && room.bound ? seatBirthOf(deps, room, id) : undefined;
      const move = atLaunch ? getChatLinkStore()?.pendingBirth(id) : undefined;
      const pending: RoomSeatSource | ContinuationBirthWriteContext | undefined =
        seat ??
        (move && {
          ...move,
          movedRoomRunIsCurrent: (tx) =>
            id === sessionId && deps.continuedRoomRunIsCurrent?.(tx, request) === true,
        });
      try {
        const wrote = await deps.runtimes.persistSessionRuntime(
          id,
          runtimeType,
          request.origin,
          room.agentPath,
          ...(pending ? [pending] : [])
        );
        if (atLaunch) minted = wrote && !room.bound;
      } catch (err) {
        logger.warn('[rooms] could not record which runtime owns this session', {
          sessionId: id,
          roomId: room.roomId,
          runtimeType,
          error: err instanceof Error ? err.message : String(err),
        });
        // A pending owned birth has to reach its first write before the turn runs.
        if (pending) throw new RequiredLaunchWriteError(err);
      }
    },
    async forget() {
      if (!minted) return;
      minted = false;
      try {
        // A saved continuation owns the id even after its birth was recorded.
        if (getChatLinkStore()?.linkTo(sessionId)) return;
        await deps.runtimes.forgetUnstartedSession(sessionId);
      } catch (err) {
        logger.warn('[rooms] could not take back the binding of a turn that never ran', {
          sessionId,
          roomId: room.roomId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
  };
}

/**
 * The pending birth of the seat this room turn runs on: only the seat of this
 * exact room and member, and only for the chat the seat names.
 */
function seatBirthOf(
  deps: RoomLaunchDeps,
  room: NonNullable<TurnStartRequest['room']>,
  sessionId: string
): RoomSeatSource | undefined {
  const seat = deps.pendingSeatBirth?.(sessionId);
  if (!seat || seat.roomId !== room.roomId || seat.authorId !== room.authorId) return undefined;
  // The room's own turn, never a person's HTTP send, and under the turn's own agent.
  const { delivery: _personHttp, ...source } = seat;
  return { ...source, agentPath: room.agentPath };
}
