/**
 * Handing a run over now (spec `turns-survive-restarts` §3.5, T6): the space
 * face's start for a caller that answers its own asker at once and so must
 * hear what became of the hand-over: a spin-off's first message (its agent is
 * told the new chat's id, or why it did not start) and a message sent from the
 * web (the page is told the chat's id).
 *
 * It saves the run and its `start_turn` exactly as `start()` does, then asks
 * admission and, when admission lets it go, the computer face, in this call
 * rather than on the worker's next pass. Its answer is one of three:
 *
 * - **handed**: the computer face took the run, with what this Mac's launch
 *   path said (the chat's id, the words' place in its queue). The run's
 *   `start_turn` then belongs to the worker, which waits for its `started`.
 * - **waiting**: admission holds the run (a full machine, a full set of web
 *   chats, a paused agent), or the chat turned busy in between. The run waits
 *   with its reason and its place (§4.6), and the worker hands it over when
 *   it may go. Replacing a restored command row needs the computer's queue
 *   acknowledgement in this call.
 * - **refused**: the computer face refused it at the door; the run is
 *   cancelled with the reason, and the answer carries the sentence the launch
 *   path gave, so the asker hears what it heard before.
 *
 * A start refused before anything is saved throws `TurnStartRefusedError` as
 * `start()` does. A hand-over that throws cancels its run (`start_failed`) and
 * rethrows, so a caller's own handling of a launch error is unchanged.
 *
 * **One hand-over at a time.** The saved `start_turn` is due only after
 * {@link HAND_OVER_NOW_GRACE_MS}, so the worker leaves it alone while this call
 * hands it over; should the launch take longer, the worker's own attempt finds
 * the run held and answers `already_held`. Either way one launch happens.
 *
 * @module services/runs/hand-over-now
 */
import { startWords, type StartTurnInput, type WaitReason } from '@dorkos/shared/turn-port';
import { logger } from '../../lib/logger.js';
import { RESTORED_COMMAND_WAITING, type HandOverNowAnswer } from '@dorkos/shared/turn-hand-over';
import { accountOutLine } from '@dorkos/shared/turn-account';
import type { ComputerTurnPort, HandOverResult } from '../session/turn-port/index.js';
import type { admit, AdmissionDeps } from './admission.js';
import type { EffectStore } from './effects/effect-store.js';
import {
  accountFactsOf,
  accountVerdictOf,
  continueRefusedWait,
  continueRunElsewhere,
  endOnAccount,
  goOnAccount,
  requestOf,
  waitForAccount,
  type RunSlots,
} from './effects/handlers/start-turn.js';
import { StartPayloadSchema } from './effects/start-payload.js';
import { followMovedChat } from './effects/handlers/follow-moved-chat.js';
import type { StartTurns } from './effects/start-turns.js';
import type { RunStore, TurnRun } from './run-store.js';
import { chatRunsOf } from './run-view.js';
import type { SpaceTurnPort } from './turn-port.js';
import type { RemoteStartDeps } from './effects/handlers/start-remote.js';
import { leaveToRemote } from './remote-runs/remote-elsewhere.js';
import { isRoomSideTurn, sentNow } from './remote-runs/room-turns/sent-now.js';

/**
 * How long a run handed over now keeps the worker away from its `start_turn`:
 * long enough for a launch that makes a workspace, short enough that a run
 * whose hand-over was lost (a bug, a throw outside it) is soon picked up.
 */
const HAND_OVER_NOW_GRACE_MS = 60_000;

/** What a hand-over now needs: the record's own parts, as `createRunRecord` builds them. */
export interface HandOverNowDeps {
  runs: RunStore;
  effects: EffectStore;
  starts: StartTurns;
  port: SpaceTurnPort;
  computer: () => ComputerTurnPort | undefined;
  /** Admission's sources and admission itself. */
  admission: Omit<AdmissionDeps, 'runs'>;
  admit: typeof admit;
  /** Every slot a run takes when admission lets it go (the scheduler's, the web's). */
  slots: RunSlots;
  now: () => number;
  /** Where runs of agents on another computer go (W15); none, every run stays here. */
  remote?: RemoteStartDeps;
}

/**
 * Save a run and hand it over now. See the module documentation.
 *
 * @param deps - The run record's parts.
 * @param input - The start, as `start()` takes it.
 * @param opts.runId - The run's id, when the caller minted it.
 * @throws {TurnStartRefusedError} When the start is refused before anything is saved.
 */
export async function handOverNow(
  deps: HandOverNowDeps,
  input: StartTurnInput,
  opts: { runId?: string } = {}
): Promise<HandOverNowAnswer> {
  const saved = deps.port.start(input, {
    ...opts,
    handOverAt: deps.now() + HAND_OVER_NOW_GRACE_MS,
  });
  return letGoNow(deps, input, saved, {});
}

/**
 * Admission and the hand-over for a saved run; once more in the chat it went
 * to when it followed its chat's move there, or admission carried its work on
 * in a new chat (`continue`), each at most once. A run whose chat another run
 * moved on while it asked follows that move, once more.
 */
async function letGoNow(
  deps: HandOverNowDeps,
  input: StartTurnInput,
  saved: { runId: string; queuePosition: number },
  moved: { followed?: true; continued?: true; refollowed?: true }
): Promise<HandOverNowAnswer> {
  const { runId } = saved;
  // Sent to a chat whose work went on elsewhere: it follows first, once (DOR-5190).
  const followed = moved.followed ? 'stay' : await followMovedChat(deps, deps.runs.get(runId)!);
  if (followed === 'refused') return { kind: 'refused', runId, reason: 'chat_moved' };
  if (followed !== 'stay') return letGoNow(deps, input, saved, { ...moved, followed: true });
  const run = deps.runs.get(runId)!;
  const start = StartPayloadSchema.parse(deps.effects.openStartOf(runId)?.payload);
  const command = start.chatBox?.packageCommand;
  const replacesDraft = command?.kind === 'selected' && command.restoredMessageId !== undefined;
  const waiting = (reason?: WaitReason): HandOverNowAnswer => {
    if (replacesDraft) {
      // The computer has not swapped the queue row. A waiting receipt would leave
      // the same draft available to every other window and promise a second send.
      deps.starts.cancel(runId, 'package_command_unavailable');
      return {
        kind: 'refused',
        runId,
        reason: 'package_command_unavailable',
        refusal: {
          code: RESTORED_COMMAND_WAITING.refused,
          message: RESTORED_COMMAND_WAITING.message,
        },
      };
    }
    if (reason !== undefined) deps.starts.waiting(runId, reason);
    toWorker(deps, runId);
    const view = deps.runs.get(runId);
    // Its place as the chat's stream shows it (§4.6): behind the chat's keyed
    // starts, and behind a new direct chat's messages sent before it (DOR-5512).
    const shown = chatRunsOf(deps.runs, deps.effects, run.sessionId).find((r) => r.id === runId);
    return {
      kind: 'waiting',
      runId,
      ...(view?.waitReason ? { waitReason: view.waitReason } : {}),
      queuePosition: shown?.queuePosition ?? saved.queuePosition,
      ...followedOf(run),
    };
  };
  // Read before admission, so nothing awaits between its answer and the slots' claim.
  const facts = await accountFactsOf(deps, run, start);
  const opened = deps.admit({ ...run, origin: run.origin! }, start, {
    runs: deps.runs,
    ...deps.admission,
  });
  const account =
    'wait' in opened
      ? undefined
      : accountVerdictOf(deps, { ...run, origin: run.origin! }, start, facts, deps.now());
  if (account && 'wait' in account)
    waitForAccount(deps.runs, deps.starts, run, account, deps.now());
  const verdict = account ?? opened;
  // A run that may not wait for a busy chat (a room's turn, a command intent) is refused at once.
  const refusedBusy = (): HandOverNowAnswer => {
    deps.starts.cancel(runId, 'refused_busy');
    return { kind: 'refused', runId, reason: 'chat_busy' };
  };
  if ('wait' in verdict) {
    // A room's run never waits `paused` (§3.5): it is cancelled, and the room says so.
    if (verdict.wait === 'paused' && run.origin?.kind === 'room') {
      deps.starts.cancel(runId, 'paused');
      return { kind: 'refused', runId, reason: 'agent_paused' };
    }
    return verdict.wait === 'chat_busy' && start.endIfBusy ? refusedBusy() : waiting(verdict.wait);
  }
  if ('refuse' in verdict) {
    await endOnAccount(deps, run, verdict);
    // A person's own chat whose account is out: their words go back to the
    // composer, which offers the continue choices (DOR-5190).
    if (verdict.refuse === 'account_out') {
      const message = accountOutLine(verdict.account.name);
      return {
        kind: 'refused',
        runId,
        reason: 'account_out',
        refusal: { code: 'ACCOUNT_OUT', message },
      };
    }
    // A task pinned to its account; no task hands its run over now.
    return { kind: 'refused', runId, reason: 'account_not_allowed' };
  }
  // Its chat's account is out: the work goes on in a new chat made now, and this
  // hand-over goes on there; a run already moved once is never moved again.
  if ('continueIn' in verdict) {
    if (replacesDraft) return waiting('account_out');
    const went = moved.continued
      ? undefined
      : await continueRunElsewhere(deps, run, verdict.continueIn);
    if (went === 'already_moved' && !moved.refollowed) {
      return letGoNow(deps, input, saved, { refollowed: true });
    }
    if (went && went !== 'already_moved') {
      return letGoNow(deps, input, saved, { ...moved, followed: true, continued: true });
    }
    waitForAccount(
      deps.runs,
      deps.starts,
      run,
      continueRefusedWait(verdict.continueIn, deps.now()),
      deps.now()
    );
    return waiting('account_out');
  }
  goOnAccount(deps, run, verdict);
  // A run that belongs to another computer is never handed to this Mac's face (W15).
  const elsewhere = leaveToRemote(deps.remote, deps.starts, run);
  // A room's side turn holds the seat and waits for no computer: it goes now, or its caller asks again.
  if (elsewhere.kind !== 'here' && isRoomSideTurn(run, start)) {
    const went = elsewhere.kind === 'sent_on' && (await sentNow(deps, runId));
    return went
      ? { kind: 'handed', runId, ...continuedOf(run), ...followedOf(run) }
      : refusedBusy();
  }
  if (elsewhere.kind === 'waits') return waiting(elsewhere.wait);
  if (elsewhere.kind === 'ended') return { kind: 'refused', runId, reason: 'chat_not_reachable' };
  if (elsewhere.kind === 'sent_on') return waiting();
  const computer = deps.computer();
  if (!computer) return waiting();
  // Nothing awaits between admission's answer and the slots' claim.
  deps.slots.claim(run);
  let handed: HandOverResult;
  try {
    const request = requestOf(
      run,
      run.origin!,
      deps.port.wordsOf(run) ??
        deps.port.commandIntentOf(runId) ??
        input.commandIntent ??
        startWords(input),
      start,
      verdict,
      input.room?.context
    );
    handed = computer.handOver
      ? await computer.handOver(request)
      : { answer: await computer.start(request) };
  } catch (err) {
    deps.slots.release(runId);
    deps.starts.cancel(runId, 'start_failed');
    throw err;
  }
  const { answer } = handed;
  if ('accepted' in answer) {
    // The computer took it, so a turn may be running: nothing after this may
    // read as a start that never happened. The worker's own pass reaches the
    // effect later if this write fails.
    try {
      toWorker(deps, runId);
    } catch (err) {
      logger.warn('[runs] a handed-over run could not be passed to the worker', {
        runId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return {
      kind: 'handed',
      runId,
      ...(handed.receipt ? { receipt: handed.receipt } : {}),
      ...continuedOf(run),
      ...followedOf(run),
    };
  }
  deps.slots.release(runId);
  if (handed.capFull) return waiting('machine_full');
  if (answer.refused === 'chat_busy') return start.endIfBusy ? refusedBusy() : waiting('chat_busy');
  if (answer.refused === 'already_held') return waiting();
  deps.starts.cancel(runId, answer.refused);
  return {
    kind: 'refused',
    runId,
    reason: answer.refused,
    ...(handed.refusal ? { refusal: handed.refusal } : {}),
  };
}

/**
 * The run's `start_turn` is the worker's from now: due at once, so a waiting
 * run is looked at again under the worker's own backoff and wakes, and a run
 * handed over is followed until its `started`. An effect the worker already
 * holds, or one already ended, is left as it is.
 */
function toWorker(deps: Pick<HandOverNowDeps, 'effects' | 'now'>, runId: string): void {
  if (deps.effects.openStartOf(runId)?.state === 'pending') {
    deps.effects.reopenStartOf(runId, deps.now());
  }
}

/** The chat a run runs in, for its caller, when it followed its chat's move there. */
function followedOf(run: Pick<TurnRun, 'sessionId' | 'endingDetail'>): { sessionId?: string } {
  return run.endingDetail.sentTo !== undefined ? { sessionId: run.sessionId } : {};
}

/**
 * Where a run's work came from when admission carried it on in a new chat
 * (DOR-5190), for the caller's answer: a room says the move once, keyed by the
 * new chat.
 *
 * @param run - The run, as handed over.
 */
function continuedOf(run: Pick<TurnRun, 'sessionId' | 'endingDetail'>): {
  continued?: NonNullable<Extract<HandOverNowAnswer, { kind: 'handed' }>['continued']>;
} {
  const from = run.endingDetail.continuedFrom;
  return from
    ? {
        continued: {
          fromChat: from.chat,
          toChat: run.sessionId,
          from: from.from,
          to: from.to,
          why: from.why,
        },
      }
    : {};
}
