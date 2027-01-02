/**
 * The production {@link RoomTurnRunner}: a room post becomes a real agent turn,
 * started through the turn port (spec `turns-survive-restarts` §3.10 T10a,
 * DOR-5221).
 *
 * It is one file, separate from `room-trigger.ts`, so the cascade rules stay
 * testable without a runtime. Every caller of the runner starts its turn here:
 * a trigger's turn, the welcome-back aside and the hand-off seat turns, and
 * each keeps its own handling of how the turn ended.
 *
 * Decisions worth reading before changing anything here:
 *
 * - **The turn starts through the space face, never a runtime.** The room asks
 *   the door (`turn-door/door.ts`) to save the run and hand it over now
 *   (`handOverTurn`), so a refusal comes back in the same call. What needs a
 *   runtime (which one, a new chat's level and defaults, the owner row, the
 *   projector) is the computer side's (`session/turn-port/room-launch.ts`).
 *   Everything a room triggers is still a normal session turn, visible on
 *   `GET /api/sessions/:id/events` like any other (ADR-0264).
 *
 * - **The reply is read off the run's own turn**, which the port forwards
 *   (`turn-door/turn-reply.ts`), watched before the run is handed over so a fast
 *   turn's opening is never missed.
 *
 * - **`content` is the message, and nothing else.** Where the turn is happening
 *   rides the room block's `context` (`room_context`, ADR-0273).
 *
 * - **A busy chat ends an aside's or a hand-off seat turn's run at once**
 *   (`endIfBusy`): it comes back `busy`. A room trigger's waiting run, handed
 *   over by the turn port that let it go, waits in line instead (T10b). Its own
 *   last turn's tail is waited out (DOR-1230).
 *
 * - **Every way a turn can produce no answer is reported, not logged** (DOR-621,
 *   ADR 260726-170127): a busy chat, a failed turn and a turn that outruns the
 *   room's patience each come back named.
 *
 * - **A throw out of `run` means nothing ran**: the dispatcher rewinds the read
 *   cursor and replays the window (room-participation spec §8.3), so nothing
 *   after the turn was accepted may throw past here.
 *
 * @module server/services/rooms/room-turn-runner
 */
import { randomUUID } from 'node:crypto';
import { ulid } from 'ulidx';
import type { Room } from '@dorkos/shared/room-schemas';
import type { HandOverNowAnswer } from '@dorkos/shared/turn-hand-over';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import type { InterruptReceipt } from '@dorkos/shared/types';
import { logger } from '../../lib/logger.js';
import * as power from '../core/turn-power/turn-levels.js';
import { assertOwnDesk } from '../core/agent-identity/index.js';
import { projectRoomAttachments } from './attachments/attachment-projection.js';
import { getRoomAttachmentStore, tryGetRoomRepoService } from './index.js';
import { roomTurnMarksOf, turnBoundsOf } from './limits/teammate-turn.js';
import { refusePausedRoomTurn } from './turn-guards/paused-turn.js';
import { failedReply } from './turn-guards/turn-waits.js';
import { roomTurnDoor, type RoomTurnDoor } from './turn-door/door.js';
import { holdRoomFilesStep } from './turn-door/room-files.js';
import { boundSeed, boundWords } from './turn-door/turn-bounds.js';
import { collectReply, WAITING_NOTICE_GRACE_MS } from './turn-door/turn-reply.js';
import { AGENT_PAUSED_CODE } from '@dorkos/shared/mesh-schemas';
// The one VALUE this module takes from the port, so straight from it, not `room-trigger.js`.
import { conventionsRoomOf, RoomTurnRuntimeGoneError } from './room-turn-port.js';
import type { RoomTurnRequest, RoomTurnResult, RoomTurnRunner } from './room-trigger.js';

/**
 * The two bounds on how long a room pays attention to one turn.
 *
 * **`waitMs` bounds the WAIT, not the turn.** The turn itself is never
 * cancelled: it keeps running and keeps streaming to its own session, and when
 * it finally closes its answer is posted into the room with the delay said out
 * loud (the late-answer note in `notices/notice-copy.ts`). An earlier revision dropped
 * it at this deadline on the theory that a very late reply is worse than none —
 * which gets the trade backwards. Silence is the worse failure, and a person who
 * waited ten minutes for an answer deserves it more than the room deserves to be
 * tidy.
 *
 * **`ceilingMs` is the hard stop on the subscription.** The stall watchdog
 * inside the dispatched turn already ends any turn whose runtime goes quiet, so
 * reaching this means a turn producing events and never closing. The room stops
 * listening and says the turn failed, which is true, rather than holding one
 * live subscription per trigger forever.
 *
 * Both come from user config (`rooms.replyWaitMinutes`,
 * `rooms.lateReplyCeilingMinutes`) and both are read PER TURN, so a change takes
 * effect on the next message rather than the next restart — the same contract
 * `maxAgentDepth` and the spend caps keep.
 *
 * **Neither number is sourced.** `meta/agent-etiquette.md` §9: no vendor
 * publishes a defensible figure for how long a person will wait on an agent and
 * no study establishes one, so these are set by using the product. They are
 * meant to be tuned, and the honest thing is to say so rather than to invent a
 * citation later.
 */
export interface RoomTurnRunnerOptions {
  /** How long the room waits for the answer before continuing without it. */
  waitMs?: () => number;
  /** How long the late collector keeps listening before giving the turn up. */
  ceilingMs?: () => number;
  /**
   * How long a prompt may stand before the room mentions it
   * ({@link WAITING_NOTICE_GRACE_MS}).
   *
   * Unlike its two siblings this is NOT user config — it is here so a test can
   * shorten it without shortening the wall clock, and it has no reader in
   * production.
   */
  waitingGraceMs?: () => number;
  /**
   * This room's own conventions, composed for one turn — spec `project-rooms`
   * §3.3. `null` for a room with no files, which is every room today unless the
   * operator gave one a repo.
   *
   * Injected so a test can hand the runner a block without standing up a git
   * repository; production defaults to the room-repo service, and to `null`
   * wherever no such service was bootstrapped.
   *
   * @param room - The room being answered.
   */
  roomConventions?: (room: Room) => Promise<string | null>;
}

/** The shipped wait, used when a caller supplies no reader. */
const DEFAULT_REPLY_WAIT_MS = 10 * 60_000;

/** The shipped ceiling, used when a caller supplies no reader. */
const DEFAULT_LATE_REPLY_CEILING_MS = 60 * 60_000;

/**
 * The production reader for a room's `ROOM.md` conventions block.
 *
 * Resolved through the registered room-repo service, and `null` when there is
 * none: a room turn is somebody's message being answered, and it must not fail
 * because an optional subsystem was never bootstrapped. The service's own
 * `hasRepo` — feature flag included — is what makes a room without files answer
 * `null` too, so nothing here needs a second copy of that question.
 *
 * @param room - The room being answered.
 * @returns The block, or `null` when this turn carries none.
 */
async function readRoomConventions(room: Room): Promise<string | null> {
  return (await tryGetRoomRepoService()?.conventionsFor(room)) ?? null;
}

/**
 * One in-flight turn, as a stop reaches it: its run, and whether a stop is
 * still owed to it.
 *
 * **A Stop pressed while a turn is starting has nothing to land on** (DOR-1424):
 * the runtime answers `not-running` until its process is up, and the turn then
 * runs the prompt to completion. So such a stop is remembered on the TURN and
 * asked again, once, at the first thing the turn's runtime produces. A mark on
 * the turn's own object cannot be found by the next turn on that chat, however
 * the halt addressed it (DOR-1721), and it is re-aimed once, never on a timer.
 * A stop that arrives before the run is saved is owed the same way. A booting
 * turn's stop can be asked twice of the same run (once when pressed, once at
 * its first output); both reach that run's own turn, so the second is harmless.
 */
interface InFlightTurn {
  /** The turn's run, once the room has minted it. */
  runId: string;
  /** A stop is owed: asked before the turn could be stopped. */
  stopOwed: boolean;
  /** Whether the run has been saved, so a stop can be asked of it. */
  handed: boolean;
}

/**
 * What a stop answers when this room has no run of the chat to aim it at: no
 * open turn, as the turn port (not a runtime) answers it. A room's stops go to
 * its run's turn, never to a runtime it would have to choose for itself.
 */
const NO_TURN: InterruptReceipt = {
  outcome: 'not-running',
  reason: 'no-open-turn',
  runtime: 'turn-port',
};

/**
 * Build the runner that turns a room trigger into a real session turn.
 *
 * @param options - Readers for the two bounds; the shipped numbers by default.
 * @param door - The turn port as rooms reach it; the registered seat by default.
 * @returns A {@link RoomTurnRunner} that starts every turn through the turn port.
 */
export function createSessionRoomTurnRunner(
  options: RoomTurnRunnerOptions = {},
  door: () => RoomTurnDoor | undefined = roomTurnDoor
): RoomTurnRunner {
  const readWaitMs = options.waitMs ?? (() => DEFAULT_REPLY_WAIT_MS);
  const readCeilingMs = options.ceilingMs ?? (() => DEFAULT_LATE_REPLY_CEILING_MS);
  const readGraceMs = options.waitingGraceMs ?? (() => WAITING_NOTICE_GRACE_MS);
  const readRoomConventionsBlock = options.roomConventions ?? readRoomConventions;
  /** Each chat's in-flight turn, by every id it answers a stop under. */
  const turns = new Map<string, InFlightTurn>();

  /** Ask a turn's run to stop, and owe it once more when nothing was there yet. */
  const stopTurn = async (
    port: RoomTurnDoor,
    turn: InFlightTurn,
    sessionId: string
  ): Promise<InterruptReceipt> => {
    if (!turn.handed) {
      turn.stopOwed = true;
      return NO_TURN;
    }
    const receipt = (await port.stopTurn(turn.runId)) ?? NO_TURN;
    logger.info('[rooms] interrupted a turn', { sessionId, ...receipt });
    // `not-running` alone arms the re-aim: `unconfirmed` and `failed` mean a turn IS there, and
    // a second stop at it is the retry loop DOR-1424 forbids.
    if (receipt.outcome === 'not-running') turn.stopOwed = true;
    return receipt;
  };

  const runOn = async (
    port: RoomTurnDoor,
    request: RoomTurnRequest,
    boundSessionId: string | null
  ): Promise<RoomTurnResult> => {
    const sessionId = boundSessionId ?? randomUUID();
    const runId = request.runId ?? ulid();
    const turn: InFlightTurn = { runId, stopOwed: false, handed: false };
    const turnIds = new Set<string>([sessionId]);
    turns.set(sessionId, turn);
    const forgetTurn = (): void => {
      for (const id of turnIds) if (turns.get(id) === turn) turns.delete(id);
    };
    // Before the turn, never after: the context names these files by path relative to the turn's
    // folder (ADR 260807-233816). It never throws.
    await projectRoomAttachments({
      store: getRoomAttachmentStore,
      roomId: request.room.id,
      cwd: request.cwd,
      attachments: request.attachmentProjection,
    });
    // **The room's own conventions, resolved ONCE and pinned to this turn** (spec `project-rooms`
    // §3.3), riding `systemPromptAppend` because they are true of every turn. Guarded: a throw out
    // of `run` must mean nothing ran.
    let roomConventions: string | null = null;
    try {
      roomConventions = await readRoomConventionsBlock(conventionsRoomOf(request));
    } catch (err) {
      logger.warn('[rooms] could not read the room’s conventions; answering without them', {
        roomId: request.room.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    const waitMs = readWaitMs();
    // **This turn's canvas id**: it travels to the runtime as `roomTurn.turnId`,
    // so the `control_ui` handler and this collector count one ledger.
    const canvasTurnId = ulid();
    const collecting = collectReply(port, runId, {
      waitMs,
      roomId: request.room.id,
      authorId: request.authorId,
      turnId: canvasTurnId,
      cwd: request.cwd,
      worktree: request.worktree,
      aheadOfMain: request.roomContext.files?.ahead ?? null,
      // A ceiling below the wait would stop listening before the room stopped
      // waiting, so it is clamped, silently, to the wait.
      ceilingMs: Math.max(readCeilingMs(), waitMs),
      onWaiting: request.onWaiting,
      onActivity: request.onActivity,
      graceMs: readGraceMs(),
      // Where a Stop pressed during boot finally lands (DOR-1424).
      onProducing: () => {
        if (!turn.stopOwed) return;
        turn.stopOwed = false;
        logger.info('[rooms] a turn stopped while it was starting can be stopped now', {
          sessionId,
          roomId: request.room.id,
        });
        // Not awaited: this runs inside the read of the stream the stop closes.
        void port.stopTurn(runId).then(
          (receipt) => {
            if (!receipt || receipt.outcome === 'acked' || receipt.outcome === 'closed') return;
            logger.warn('[rooms] a turn stopped during its boot could not be stopped', {
              sessionId,
              roomId: request.room.id,
              ...receipt,
            });
          },
          (err: unknown) => {
            logger.warn('[rooms] could not stop a turn that was stopped during its boot', {
              sessionId,
              roomId: request.room.id,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        );
      },
    });
    // The files step placement built, run when the turn launches (`room-files`).
    const releaseFiles = request.prepareLaunch
      ? holdRoomFilesStep(request.room.id, request.authorId, request.prepareLaunch)
      : () => undefined;
    // The turn and its files step are kept for exactly as long as the turn can be running or
    // still launch, the late window included. Never awaited; a throwing publisher must not escape.
    void collecting.afterDeadline
      .finally(() => {
        forgetTurn();
        releaseFiles();
      })
      .catch(() => undefined);
    // A stamp, not a limit (`outside-words.ts`): a stranger's or a mini app's words (DOR-4023).
    // A clean turn clears it once accepted. Its chain's origin goes beside it (DOR-5645).
    if (request.externalAuthor || request.outsideWords) power.noteRoomTurnWords(sessionId, true);
    power.noteRoomChainOrigin(canvasTurnId, request.savedOrigin, request.chainOrigin ?? 'unknown');
    // Whether its outside words were all this room's own, for the same-room reply rule (§8.2.1).
    if (request.ownRoomWords) power.noteRoomOwnWords(canvasTurnId, request.room.id);
    power.addEverOutside(sessionId, request.everOutside ?? []);
    // Stop landed before the hand-over (in an await above): nothing is handed over, so
    // the stopped turn does no work at all. A trigger's run is taken back (DOR-5555).
    if (turn.stopOwed) {
      collecting.cancel();
      forgetTurn();
      releaseFiles();
      if (request.handOver) port.withdraw(runId, 'halted');
      return { sessionId, text: null, unanswered: 'busy' };
    }
    let answer: HandOverNowAnswer;
    // The run exists from here: a stop is asked of it, and owed when nothing was there yet.
    turn.handed = true;
    // A trigger's waiting run is handed back to the turn port that let it go
    // (T10b); any other turn hands itself over through the door.
    const handTurnOver = request.handOver ?? port.handOver.bind(port);
    try {
      answer = await handTurnOver(
        {
          // A room turn, carrying the one fact that decides its power (DOR-2105).
          origin: { kind: 'room', externalAuthor: request.externalAuthor },
          ...turnInputOf(
            request,
            sessionId,
            boundSessionId !== null,
            canvasTurnId,
            roomConventions
          ),
        },
        { runId }
      );
    } catch (err) {
      collecting.cancel();
      forgetTurn();
      releaseFiles();
      throw err;
    }
    if (answer.kind !== 'handed') {
      collecting.cancel();
      forgetTurn();
      releaseFiles();
      // A fresh chat at home is a turn of its own: it hands itself over.
      const { runId: _letGoRun, handOver: _letGo, ...fresh } = request;
      return endedBeforeTurn(port, answer, request, sessionId, boundSessionId, () =>
        runOn(port, fresh, null)
      );
    }
    // A turn that never started is taken back once the room has its line, so it
    // never starts later, with the true reason: the ceiling gave it up (a report
    // that never came), or its launch failed (its events ended with no turn).
    void collecting.afterDeadline
      .then(() => port.withdraw(runId, collecting.gaveUp() ? 'expired' : 'start_failed'))
      .catch(() => undefined);
    const canonicalId = answer.receipt?.canonicalId ?? sessionId;
    if (!request.externalAuthor && !request.outsideWords) power.noteRoomTurnWords(sessionId, false);
    // The runtime renamed the chat, so a late halt may ask under either name.
    if (canonicalId !== sessionId) {
      turnIds.add(canonicalId);
      turns.set(canonicalId, turn);
      // The level was recorded under the placeholder; the posts are vouched for
      // under the canonical id.
      power.aliasTurnLevel(sessionId, canonicalId);
    }
    // As early as it is knowable, so a mid-turn tool post stamps the real id
    // (spec `tool-only-room-replies` §D8).
    request.onSessionBound(canonicalId, answer.continued);
    const reply = await collecting.beforeDeadline;
    if (!reply) {
      // The room stops WAITING here; the turn keeps running and posts late.
      logger.info('[rooms] still working past the wait deadline; the answer will post late', {
        sessionId: canonicalId,
        roomId: request.room.id,
      });
      return {
        sessionId: canonicalId,
        text: null,
        late: collecting.afterDeadline,
        ...(answer.continued ? { continued: answer.continued } : {}),
      };
    }
    return {
      sessionId: canonicalId,
      text: reply.text,
      ...(reply.failed ? failedReply(reply) : {}),
      ...(answer.continued ? { continued: answer.continued } : {}),
    };
  };

  return {
    async run(request: RoomTurnRequest): Promise<RoomTurnResult> {
      // **A paused agent starts no turn here** (spec `audit-trail` PR5): thrown
      // before anything is saved, so it is a turn that never started.
      refusePausedRoomTurn(request);
      // **The desk guard** (spec `agent-home-desk` §3.4, invariant I3): a room
      // turn stands in its agent's home and nowhere else.
      assertOwnDesk(request.agentPath, request.cwd, 'home');
      const port = door();
      if (!port) throw new Error('DorkOS is still starting. The room will try again.');
      return runOn(port, request, request.sessionId);
    },

    async interrupt({ sessionId }): Promise<InterruptReceipt> {
      const turn = turns.get(sessionId);
      const port = door();
      // No turn in flight on this chat: nothing to stop, and nothing to owe,
      // since the next turn on it is the room asking again.
      if (!turn || !port) return NO_TURN;
      return stopTurn(port, turn, sessionId);
    },
  };
}

/**
 * The port's start for one room turn, but its origin: plain data, with the room's own block.
 *
 * @param request - The room's turn.
 * @param sessionId - The chat it runs on.
 * @param bound - Whether that chat is already bound to a runtime.
 * @param turnId - The canvas turn id the computer side marks the turn's edits with.
 * @param conventions - The room's conventions block, or `null`.
 * @internal Exported for testing.
 */
export function turnInputOf(
  request: RoomTurnRequest,
  sessionId: string,
  bound: boolean,
  turnId: string,
  conventions: string | null
): Omit<StartTurnInput, 'origin'> {
  const marks = roomTurnMarksOf(request);
  const { carriedMarks, ...bounds } = turnBoundsOf(request);
  return {
    sessionId,
    cwd: request.cwd,
    // Within the port's caps, cut and saying so (`turn-door/turn-bounds.ts`).
    content: boundWords(request.prompt),
    tier: request.teammate ? 'teammate' : 'owner',
    endIfBusy: true,
    // Omitted, never an empty string, for a room with no files.
    ...(conventions !== null ? { systemPromptAppend: conventions } : {}),
    ...(request.agentId !== undefined ? { agentId: request.agentId } : {}),
    // This turn's bound from who wrote it, never stored; its folders (I5); a mark it carries.
    ...bounds,
    ...(carriedMarks?.outsider ? { carriedMarks: { outsider: true as const } } : {}),
    ...(request.accountHint !== undefined ? { accountHint: request.accountHint } : {}),
    ...(request.seedContext !== undefined ? { seedContext: boundSeed(request.seedContext) } : {}),
    ...(request.prepareLaunch
      ? {
          prepare: {
            kind: 'room-files' as const,
            roomId: request.room.id,
            authorId: request.authorId,
          },
        }
      : {}),
    room: {
      roomId: request.room.id,
      authorId: request.authorId,
      turnId,
      agentPath: request.agentPath,
      bound,
      ...(request.worktree !== null ? { worktree: request.worktree } : {}),
      aheadOfMain: request.roomContext.files?.ahead ?? null,
      ...marks,
      context: JSON.stringify(request.roomContext),
    },
  };
}

/**
 * A run that ended before any turn: what the room hears, as it heard it when
 * it called the dispatcher itself. A busy chat is `busy`, and the room tries
 * again on its own (DOR-2823). A conversation kept in the room's files starts a
 * fresh one at home, once. A refusal is thrown, as a turn that never started.
 */
async function endedBeforeTurn(
  port: RoomTurnDoor,
  answer: Exclude<HandOverNowAnswer, { kind: 'handed' }>,
  request: RoomTurnRequest,
  sessionId: string,
  boundSessionId: string | null,
  fresh: () => Promise<RoomTurnResult>
): Promise<RoomTurnResult> {
  if (answer.kind === 'waiting') {
    // Only a pause holds a room's run (a busy chat ends it, and it never counts
    // toward the launch cap). It is taken back, and the room says paused.
    port.withdraw(answer.runId, answer.waitReason === 'paused' ? 'paused' : 'refused_busy');
    if (answer.waitReason === 'paused') {
      refusePausedRoomTurn(request);
      throw Object.assign(new Error('The agent is paused.'), { code: AGENT_PAUSED_CODE });
    }
    return busy(request, sessionId);
  }
  switch (answer.reason) {
    case 'chat_busy':
      return busy(request, sessionId);
    case 'room_session_moved':
      if (boundSessionId === null) break;
      logger.info('[rooms] starting a fresh session at the agent’s home for this room', {
        roomId: request.room.id,
        previousSessionId: boundSessionId,
      });
      return fresh();
    case 'unknown_runtime':
      // Named, so the room's line names the program and both ways back (DOR-1720).
      throw new RoomTurnRuntimeGoneError(answer.refusal?.runtime ?? 'unknown', boundSessionId);
    case 'agent_paused':
      refusePausedRoomTurn(request);
      throw Object.assign(new Error(answer.refusal?.message ?? 'The agent is paused.'), {
        code: AGENT_PAUSED_CODE,
      });
    default:
      break;
  }
  throw new Error(answer.refusal?.message ?? `The turn was refused (${answer.reason}).`);
}

/** The chat was busy with something that is not this room: not run now (DOR-621). */
function busy(request: RoomTurnRequest, sessionId: string): RoomTurnResult {
  logger.info('[rooms] skipped a trigger: the session is busy', {
    sessionId,
    roomId: request.room.id,
  });
  return { sessionId, text: null, unanswered: 'busy' };
}
