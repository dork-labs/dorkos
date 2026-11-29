/**
 * The gated scripted runner: its turns finish only when a test says so.
 * Re-exported by `room-test-harness.ts`, beside the other scripted runners.
 *
 * @module server/services/rooms/__tests__/room-test-gated-runner
 */
import { mockInterruptReceipt } from '@dorkos/test-utils';
import type { InterruptReceipt } from '@dorkos/shared/types';
import type {
  LateRoomReply,
  RoomTurnRequest,
  RoomTurnResult,
  RoomTurnWaiting,
} from '../room-trigger.js';
import { roomVoice, type ScriptedTurnRunner } from './room-test-runners.js';

/** A runner whose turns only finish when the test says so. */
export interface GatedRunner extends ScriptedTurnRunner {
  /** How many turns are being held for one agent right now. */
  holdsFor(authorId: string): number;
  /** Let one agent's oldest held turn answer now. */
  release(authorId: string): void;
  /** Let every held turn, for every agent, answer now. */
  releaseAll(): void;
  /**
   * Make one agent's oldest held turn report that it has stopped for a person.
   *
   * The turn keeps running — that is the whole state being modelled. A turn
   * parked on an approval is not over; it is producing nothing until somebody
   * acts, which is why the report rides a callback rather than the result.
   */
  waitOnPerson(authorId: string, waiting: RoomTurnWaiting): void;
}

/**
 * Build a runner that holds every turn open until released.
 *
 * Holding is what makes any of this observable: a turn that answered would take
 * and release its claim inside one `await`, and every state in between — parked
 * on a person, blocking another room, interruptible — is a state the test never
 * gets to look at.
 *
 * @param opts.interruptEndsTurn - Whether an interrupt finishes the turn it
 *   stops. `true` is the ordinary runtime: the query aborts, the stream closes,
 *   and the turn settles a moment later. `false` is the runtime that does not
 *   come back — a hung subprocess, a lost socket — which is the case a halt's
 *   own claim release exists for, and the only runtime a test can use to prove
 *   the release went through the seam at all.
 * @param opts.interruptedTurnStillAnswers - Whether the turn an interrupt ends
 *   comes back WITH what the model had already produced. That is what a real
 *   runtime does when the interrupt loses its race with a model that had all but
 *   finished (DOR-1232, measured 2026-08-15) — `interrupt` is delivered, and the
 *   stream closes a moment later carrying the complete answer.
 * @param opts.answersLate - Whether every turn outruns the room's WAIT: `run`
 *   returns at once with `{ text: null, late }`, the way the real runner reports
 *   the deadline passing, and the answer arrives on the `late` promise whenever
 *   the test lands it. It is the only way to reach `deliverLate`, which is a
 *   whole delivery path with its own claim release — and the one a Stop pressed
 *   during the late window has to reach.
 * @param opts.interruptFindsNothing - Whether the stop lands on NOTHING: the
 *   runtime has no turn to aim it at, so `interrupt` answers `false` and the
 *   held turn keeps running. That is the boot window (DOR-1424) — a Stop
 *   pressed before the agent's process has bound its turn — and the only shape
 *   in which the room can honestly say it could not reach the agent (DOR-1425).
 */
export function gatedRunner({
  interruptEndsTurn = true,
  interruptedTurnStillAnswers = false,
  answersLate = false,
  interruptFindsNothing = false,
} = {}): GatedRunner {
  const turns: ScriptedTurnRunner['turns'] = [];
  const interrupted: ScriptedTurnRunner['interrupted'] = [];
  const voice = roomVoice();
  const held = new Map<
    string,
    Array<{ request: RoomTurnRequest; finish: () => void; stop: () => void; stopped?: boolean }>
  >();
  /** The oldest held turn for one agent, or a failure naming what was wanted. */
  const oldest = (authorId: string, verb: string) => {
    const turn = held.get(authorId)?.[0];
    if (!turn) throw new Error(`no turn is being held for ${authorId}, so it cannot ${verb}`);
    return turn;
  };
  return {
    turns,
    interrupted,
    ...voice,
    interrupt(request): Promise<InterruptReceipt> {
      interrupted.push(request);
      // The stop reached a runtime with no turn bound to it — it stopped
      // nothing, and says so (DOR-1424, DOR-1425).
      if (interruptFindsNothing) return Promise.resolve(mockInterruptReceipt('not-running'));
      // A real interrupt ENDS the turn: the runtime stops, the stream closes,
      // and the collector resolves with whatever there was. A fake that only
      // recorded the call would leave the dispatcher awaiting a turn nothing can
      // finish — which is not what a halt does, and would let a halt that never
      // reached the runtime pass.
      if (!interruptEndsTurn) {
        // **The turn does not settle, and it does not speak again either.** This
        // models the runtime that will not come back promptly: the interrupt was
        // delivered, so whatever the turn produces from here reaches its own
        // session and nothing else. A fake whose stopped turn still called the
        // posting tool would put a halted turn's words in the room.
        for (const [, queued] of held) {
          for (const turn of queued) {
            if (turn.request.agentPath === request.agentPath) turn.stopped = true;
          }
        }
        return Promise.resolve(mockInterruptReceipt('acked'));
      }
      let stoppedSomething = false;
      for (const [authorId, queued] of held) {
        if (queued[0]?.request.agentPath !== request.agentPath) continue;
        for (const turn of queued.splice(0)) turn.stop();
        held.delete(authorId);
        stoppedSomething = true;
      }
      return Promise.resolve(mockInterruptReceipt(stoppedSomething ? 'acked' : 'not-running'));
    },
    run(request: RoomTurnRequest): Promise<RoomTurnResult> {
      return voice.overThePort(request, () => play(request));
    },
    holdsFor(authorId) {
      return held.get(authorId)?.length ?? 0;
    },
    release(authorId) {
      held.get(authorId)?.shift()?.finish();
    },
    releaseAll() {
      // Snapshot the values first: finishing a turn can put the next one in
      // behind it, and iterating the live map would then answer a turn this call
      // never saw.
      for (const queued of [...held.values()]) {
        for (const turn of queued.splice(0)) turn.finish();
      }
    },
    waitOnPerson(authorId, waiting) {
      oldest(authorId, 'wait on a person').request.onWaiting(waiting);
    },
  };
  function play(request: RoomTurnRequest): Promise<RoomTurnResult> {
    turns.push({
      roomId: request.room.id,
      authorId: request.authorId,
      agentPath: request.agentPath,
      cwd: request.cwd,
      additionalDirectories: request.additionalDirectories,
      worktree: request.worktree,
      prepareLaunch: request.prepareLaunch,
      sessionId: request.sessionId,
      prompt: request.entry.body.text,
      externalAuthor: request.externalAuthor,
      ...(request.permissionCeiling !== undefined
        ? { permissionCeiling: request.permissionCeiling }
        : {}),
      ...(request.teammate ? { teammate: request.teammate } : {}),
      ...(request.carriedOutsider ? { carriedOutsider: request.carriedOutsider } : {}),
      roomContext: request.roomContext,
      attachmentProjection: request.attachmentProjection,
    });
    const sessionId = request.sessionId ?? 'session-1';
    // What a stopped turn hands back. Nothing, for a runtime that dropped what
    // it was saying — but `interruptedTurnStillAnswers` models the one that
    // measurably does not: the interrupt is delivered and the stream still
    // closes with the whole answer in it. The room has to throw that away
    // either way (DOR-1232), which is what makes the second shape worth having
    // a fake for.
    const stoppedText = interruptedTurnStillAnswers ? 'on it' : null;
    /**
     * This turn's own record, so a stop that reaches it while it is parked is
     * still readable once `release` has taken it out of the queue.
     */
    const mine: {
      request: RoomTurnRequest;
      finish: () => void;
      stop: () => void;
      stopped: boolean;
    } = { request, finish: () => {}, stop: () => {}, stopped: false };
    /** Park this turn's two endings where the test's levers can reach them. */
    const park = (finish: () => void, stop: () => void): void => {
      mine.finish = finish;
      mine.stop = stop;
      const queued = held.get(request.authorId) ?? [];
      queued.push(mine);
      held.set(request.authorId, queued);
    };
    // **A released turn SPEAKS, and a stopped one does not try to.** The room
    // posts nothing on a turn's behalf, so a held turn that only resolved with
    // text would release into silence and every test that waits for an answer
    // would wait for ever. A stopped turn deliberately does not call the tool:
    // `stoppedText` models the runtime that closes its stream with the whole
    // answer in it after an interrupt was delivered (DOR-1232), and what the
    // room must do with that is nothing.
    /** Say "on it" in the room, unless a stop has already reached this turn. */
    const speak = (): void => {
      if (mine.stopped) return;
      voice.sayInRoom(request, 'on it');
    };
    if (answersLate) {
      // The room stopped WAITING and the turn did not stop: `run` resolves now
      // with no text, and the answer lands on `late` when the test says so.
      return Promise.resolve({
        sessionId,
        text: null,
        late: new Promise<LateRoomReply>((resolve) => {
          park(
            () => {
              speak();
              resolve({ text: 'on it', waitedMs: 1 });
            },
            () => resolve({ text: stoppedText, waitedMs: 1 })
          );
        }),
      });
    }
    return new Promise<RoomTurnResult>((resolve) => {
      park(
        () => {
          speak();
          resolve({ sessionId, text: 'on it' });
        },
        () => resolve({ sessionId, text: stoppedText })
      );
    });
  }
}
