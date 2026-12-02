/**
 * The scripted turn runners the rooms harness stands in for a model with.
 *
 * Split out of `room-test-harness.ts`, which re-exports every name here. When a
 * trigger's waiting run is let go by the turn port (T10b), the room hands the
 * runner its run and a hand-over (`RoomTurnRequest.handOver`): a scripted runner
 * then hands the turn over first, as the production runner does, so the run
 * record, admission and the room's slots are the real ones, and it ends the run
 * on the harness's computer face once its scripted outcome settles.
 *
 * @module server/services/rooms/__tests__/room-test-runners
 */
import { mockInterruptReceipt } from '@dorkos/test-utils';
import type { InterruptReceipt } from '@dorkos/shared/types';
import type { RoomContextData } from '@dorkos/shared/additional-context';
import type { ProjectableAttachment } from '../room-context.js';
import { ulid } from 'ulidx';
import { AGENT_PAUSED_CODE } from '@dorkos/shared/mesh-schemas';
import type { HandOverNowAnswer } from '@dorkos/shared/turn-hand-over';
import type { RunEnding } from '@dorkos/shared/turn-port';
import { RoomTurnRuntimeGoneError } from '../room-turn-port.js';
import { turnInputOf } from '../room-turn-runner.js';
import type { RunEnder } from './room-test-record.js';
import type { RoomService } from '../room-service.js';
import type { RoomTurnRequest, RoomTurnResult, RoomTurnRunner } from '../room-trigger.js';
import { viewerOf } from './room-viewers.js';

/** What a scripted turn answers: its result (a session id optional), or an error to throw. */
type ScriptedOutcome =
  (Omit<RoomTurnResult, 'sessionId'> & { sessionId?: string }) | { throws: Error };

/** One turn the dispatcher asked for, as the test sees it. */
export interface RecordedTurn {
  roomId: string;
  authorId: string;
  /** The agent's home — its identity, and where the turn stands. */
  agentPath: string;
  /**
   * The directory the turn runs in: always {@link RecordedTurn.agentPath} for a
   * room turn (spec `agent-home-desk` §5.1). Recorded separately so a test can
   * pin that the two are one value.
   */
  cwd: string;
  /**
   * The folders the turn is granted, exactly as placement computed them.
   * Optional only so a hand-written runner that records less still fits; both
   * runners this module builds record it.
   */
  additionalDirectories?: RoomTurnRequest['additionalDirectories'];
  /** The agent's copy of the room's files, or `null` for a room without files. */
  worktree?: string | null;
  /** The launch-time step the dispatcher runs, when the turn has a copy. */
  prepareLaunch?: RoomTurnRequest['prepareLaunch'];
  sessionId: string | null;
  /**
   * The words the turn was asked with. Equal to the triggering entry's text for
   * every ordinary trigger, and the whole point of the recording for the one
   * caller where it is not: the welcome-back offer (DOR-1046).
   */
  prompt: string;
  /**
   * Whether the message that triggered this turn came from off this machine —
   * the fact the turn runner holds a stranger's turn to the mode that asks by.
   * Optional so a hand-written runner that records less still fits.
   */
  externalAuthor?: boolean;
  /** The per-turn ceiling the dispatcher set (spec `trusted-by-default-flip` §4). */
  permissionCeiling?: RoomTurnRequest['permissionCeiling'];
  /** Set when a teammate's message started the turn (DOR-2955). */
  teammate?: true;
  /** Set when the seat turn carries on work whose turn held a network sign-in's mark (DOR-3561). */
  carriedOutsider?: true;
  /** Set when the turn answers or carries words from outside the team (DOR-4023, DOR-4029). */
  outsideWords?: true;
  /** A moved seat's launch hint (re-seat), when the turn carried one. */
  accountHint?: string;
  /** A moved seat's summary of the session it replaces, when the turn carried one. */
  seedContext?: string;
  /** What the agent was told about the room — derived by the real dispatcher. */
  roomContext: RoomContextData;
  /**
   * The files that context refers to, as the dispatcher planned them.
   *
   * Recorded beside the context rather than derived from it, because the whole
   * claim under test is that the two are ONE value: a test that rebuilt the
   * plan from the rendered paths could not catch them disagreeing.
   */
  attachmentProjection: readonly ProjectableAttachment[];
}

/** A runner that answers from a script instead of a model. */
export interface ScriptedTurnRunner extends RoomTurnRunner {
  /** Every turn the dispatcher has asked for, in the order it asked. */
  readonly turns: RecordedTurn[];
  /**
   * Every turn a halt asked it to stop, in the order it asked.
   *
   * Recorded rather than stubbed away because "the halt route interrupts every
   * in-flight turn in the room" is the assertion RP8 asks for, and a no-op
   * `interrupt` would let a halt that stopped nothing pass it.
   */
  readonly interrupted: Array<{ sessionId: string; agentPath: string }>;
  /**
   * Every refusal a scripted post ran into, newest last.
   *
   * A refused `post_to_room` does not fail a turn in production — the agent is
   * handed an error and the turn ends however it ends — so {@link
   * ScriptedTurnRunner.sayInRoom} swallows one and records it here. A test about
   * a bound (the per-turn ceiling, a stopped turn) reads this rather than
   * catching a rejection the product would never raise.
   */
  readonly refusals: string[];
  /**
   * Hand this runner the service its scripted turns speak through.
   *
   * Called by {@link createRoomHarness} once the service exists. A runner asked
   * to speak before that throws rather than silently saying nothing, because a
   * silent turn is a legitimate outcome here and a wiring mistake that looked
   * like one would pass.
   *
   * @param service - The live room service.
   */
  speaksThrough(service: RoomService): void;
  /**
   * Say something in the room this turn was triggered from, the way an agent
   * does: through the real `post_to_room` capability, mid-turn.
   *
   * **This is the only way a scripted turn puts anything in the room**, because
   * it is the only way a real one does. A turn's own words are never posted for
   * it, so a fake that returned text and expected the room to publish it would
   * be testing a path the product does not have.
   *
   * @param request - The turn being taken.
   * @param text - What to say.
   * @param opts.replyTo - The thread to answer inside. Defaults to the thread
   *   the triggering entry is in, which is what a well-behaved agent does and
   *   what the room used to do on the agent's behalf.
   */
  sayInRoom(request: RoomTurnRequest, text: string, opts?: { replyTo?: string }): void;
}

/**
 * A runner that says nothing and keeps every turn's request in `into`, for a
 * test that reads what each turn was asked.
 *
 * @param into - Where each request goes.
 */
export function recordingRunner(into: RoomTurnRequest[]): ScriptedTurnRunner {
  return scriptedRunner((request) => {
    into.push(request);
    return null;
  });
}

/**
 * Build a runner that says `reply(request)` in the room for every turn, minting
 * a session id the first time each `(room, agent)` pair answers.
 *
 * The string is POSTED through the tool and also narrated back to the turn's own
 * session, which is what a well-behaved agent does: the room gets the message,
 * and the session transcript records that the agent wrote it.
 *
 * @param reply - What the agent says. Return `null` for a turn that says
 *   nothing — which is silence, and earns the `agent_declined` notice when a
 *   person had asked.
 */
export function scriptedRunner(
  reply: (request: RoomTurnRequest) => string | null = () => 'on it'
): ScriptedTurnRunner {
  const runner: ScriptedTurnRunner = outcomeRunner((request) => {
    const said = reply(request);
    // Blank counts as nothing, exactly as `null` does: an agent with nothing to
    // say does not call the tool with nothing in it. Several suites say "this
    // turn produced nothing" by returning whitespace, and a fake that posted it
    // would put a blank message in a room the product never would.
    if (said !== null && said.trim() !== '') runner.sayInRoom(request, said);
    return { text: said };
  });
  return runner;
}

/**
 * {@link outcomeRunner} that also SAYS its `text` in the room, through the tool.
 *
 * The middle case between the two above, and it exists because a scenario often
 * needs both halves: a turn that answers in one branch and reports `busy` or
 * `failed` in another. {@link scriptedRunner} cannot express the refusal;
 * {@link outcomeRunner} does not speak. This does both, and the rule is the one
 * a real agent follows — a non-blank answer is posted, and a turn that was
 * refused says nothing.
 *
 * A LATE answer is not posted here: it lands after this function has returned,
 * so a scenario about a late turn calls {@link ScriptedTurnRunner.sayInRoom}
 * itself at the moment it means the words to arrive.
 *
 * @param outcome - The whole turn result; see {@link outcomeRunner}.
 */
export function speakingRunner(
  outcome: (request: RoomTurnRequest) => ScriptedOutcome
): ScriptedTurnRunner {
  const runner: ScriptedTurnRunner = outcomeRunner((request) => {
    const result = outcome(request);
    if ('throws' in result) return result;
    const said = result.text?.trim();
    if (said !== undefined && said !== '' && result.unanswered === undefined) {
      runner.sayInRoom(request, result.text!);
    }
    return result;
  });
  return runner;
}

/**
 * The same runner, for the outcomes a reply string cannot express: a session
 * that was busy, a turn that failed, an answer still on its way, or a turn that
 * posts more than once.
 *
 * Kept separate from {@link scriptedRunner} so the common case stays a
 * one-liner, and shared with it so both mint sessions the same way.
 *
 * **`sessionId` is optional, and returning one is not cosmetic.** A runtime may
 * answer on a DIFFERENT session than the one it was asked with — Claude Code
 * assigns its own canonical id on the first turn and writes the transcript
 * under it. Every fake here used to echo the requested id back, so no test
 * could see the difference between the two; supply one to model a runtime that
 * renames the session out from under the room.
 *
 * @param outcome - The whole turn result; `sessionId` defaults to the requested one.
 * @param outcome.throws - Throw instead of returning, for the runtime-is-down path.
 */
export function outcomeRunner(
  outcome: (request: RoomTurnRequest) => ScriptedOutcome
): ScriptedTurnRunner {
  const turns: RecordedTurn[] = [];
  const interrupted: Array<{ sessionId: string; agentPath: string }> = [];
  const voice = roomVoice();
  let minted = 0;
  return {
    turns,
    interrupted,
    ...voice,
    interrupt(request): Promise<InterruptReceipt> {
      interrupted.push(request);
      // Nothing is being held here, so nothing was stopped — the honest answer
      // for a runner whose turns are already over by the time a halt runs.
      return Promise.resolve(mockInterruptReceipt('not-running'));
    },
    run: (request: RoomTurnRequest): Promise<RoomTurnResult> => play(request),
  };
  function play(request: RoomTurnRequest): Promise<RoomTurnResult> {
    const sessionId = request.sessionId ?? `session-${(minted += 1)}`;
    // **Reported BEFORE the body runs, exactly as the production runner
    // reports it** (spec `tool-only-room-replies` §D8). A scripted turn that
    // posts through the tool does it from inside `outcome`, and by then the
    // claim has to already carry the session id, which is what stamps the
    // entry. Reporting after would let a test assert a post while the
    // mechanism that provenances it was never exercised.
    request.onSessionBound(sessionId);
    turns.push({
      roomId: request.room.id,
      authorId: request.authorId,
      agentPath: request.agentPath,
      cwd: request.cwd,
      additionalDirectories: request.additionalDirectories,
      worktree: request.worktree,
      prepareLaunch: request.prepareLaunch,
      sessionId: request.sessionId,
      prompt: request.prompt,
      externalAuthor: request.externalAuthor,
      ...(request.permissionCeiling !== undefined
        ? { permissionCeiling: request.permissionCeiling }
        : {}),
      ...(request.teammate ? { teammate: request.teammate } : {}),
      ...(request.carriedOutsider ? { carriedOutsider: request.carriedOutsider } : {}),
      ...(request.accountHint !== undefined ? { accountHint: request.accountHint } : {}),
      ...(request.seedContext !== undefined ? { seedContext: request.seedContext } : {}),
      roomContext: request.roomContext,
      attachmentProjection: request.attachmentProjection,
    });
    const result = outcome(request);
    if ('throws' in result) return Promise.reject(result.throws);
    const { sessionId: ranOn, ...reply } = result;
    return Promise.resolve({ sessionId: ranOn ?? sessionId, ...reply });
  }
}

/**
 * The voice every scripted runner here speaks with — the real posting
 * capability, bound once the harness has a service to speak through.
 *
 * Shared between {@link outcomeRunner} and {@link gatedRunner} rather than
 * written twice, because "how a fake turn says something in a room" is exactly
 * the thing two copies of would drift on. **Exported for the hand-rolled runners
 * a few suites build inline**: spread it into one and `createRoomHarness` binds
 * it like any other, which is cheaper than making every such runner reimplement
 * a seam it mostly does not use.
 *
 * @returns The three members {@link ScriptedTurnRunner} requires for speaking.
 */
export function roomVoice(): Pick<ScriptedTurnRunner, 'refusals' | 'speaksThrough' | 'sayInRoom'> {
  const refusals: string[] = [];
  let service: RoomService | undefined;
  return {
    refusals,
    speaksThrough(bound) {
      service = bound;
    },
    sayInRoom(request, text, opts = {}) {
      if (service === undefined) {
        throw new Error(
          'this runner was asked to speak before it was handed a service; ' +
            'build it through createRoomHarness, or call speaksThrough() yourself'
        );
      }
      try {
        service.postFromTool(request.room.id, viewerOf(service, request.authorId), {
          authorId: request.authorId,
          text,
          // Answer where you were asked. The room used to do this on the agent's
          // behalf on the text path; a tool post carries whatever the caller
          // passes, so a well-behaved agent passes the thread it is in.
          ...((opts.replyTo ?? request.entry.threadRootEntryId)
            ? { replyTo: opts.replyTo ?? request.entry.threadRootEntryId! }
            : {}),
        });
      } catch (err) {
        // Swallowed on purpose — see {@link ScriptedTurnRunner.refusals}.
        refusals.push(err instanceof Error ? err.message : String(err));
      }
    },
  };
}

/**
 * The runner the room service is handed: any scripted runner, played the way
 * the production runner plays a turn the turn port lets go (T10b). A turn that
 * carries a hand-over (`RoomTurnRequest.handOver`) is handed over first; once
 * the computer face took it, the scripted runner plays it, and its run ends on
 * that computer face when the outcome settles. Every other turn is played as it
 * is. The scripted runner itself is untouched, so a test reads it as before.
 *
 * @param runner - The scripted runner a test drives.
 * @param ender - The harness's computer face.
 */
export function overThePort(runner: RoomTurnRunner, ender: RunEnder): RoomTurnRunner {
  return {
    interrupt: (request) => runner.interrupt(request),
    async run(request) {
      if (request.handOver === undefined || request.runId === undefined) return runner.run(request);
      const runId = request.runId;
      const answer = await request.handOver(
        {
          origin: { kind: 'room', externalAuthor: request.externalAuthor },
          ...turnInputOf(
            request,
            request.sessionId ?? '',
            request.sessionId !== null,
            ulid(),
            null
          ),
        },
        { runId }
      );
      // A conversation its runtime kept in the room's files: a fresh chat at
      // home, a turn of its own, as the production runner starts it.
      if (answer.kind === 'refused' && answer.reason === 'room_session_moved') {
        const { handOver: _moved, runId: _run, ...fresh } = request;
        return runner.run(fresh);
      }
      if (answer.kind !== 'handed') return endedBeforeTurn(answer, request);
      const end = (ending: RunEnding): void => ender.end(runId, ending);
      const { handOver: _handOver, ...played } = request;
      try {
        const result = await runner.run(played);
        if (result.late) {
          result.late.then(
            (late) => end(late.unanswered === 'failed' ? 'failed' : 'completed'),
            () => end('failed')
          );
        } else end(result.unanswered === 'failed' ? 'failed' : 'completed');
        return result;
      } catch (err) {
        end('failed');
        throw err;
      }
    },
  };
}

/**
 * What a scripted turn the turn port did not take amounts to, as the production
 * runner reads the same answer: back in line is `busy`; a refusal is thrown.
 */
function endedBeforeTurn(
  answer: Exclude<HandOverNowAnswer, { kind: 'handed' }>,
  request: RoomTurnRequest
): RoomTurnResult {
  const sessionId = request.sessionId ?? '';
  if (answer.kind === 'waiting' || answer.reason === 'chat_busy') {
    return { sessionId, text: null, unanswered: 'busy' };
  }
  if (answer.reason === 'unknown_runtime') {
    throw new RoomTurnRuntimeGoneError(answer.refusal?.runtime ?? 'unknown', request.sessionId);
  }
  const message = answer.refusal?.message ?? `The turn was refused (${answer.reason}).`;
  if (answer.reason === 'agent_paused') {
    throw Object.assign(new Error(message), { code: AGENT_PAUSED_CODE });
  }
  throw new Error(message);
}
