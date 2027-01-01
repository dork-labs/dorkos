/**
 * The `start_turn` handler's hand-over to another computer (spec
 * `space-computer-contract` §5.2, §6.4, §6.5; step W15), for a run whose
 * agent is placed on a linked computer.
 *
 * 1. **Admission's computer waits.** While the computer is away, not ready
 *    for turns or busy, the run waits `queued` with that reason (§6.4). It
 *    was never sent, so nothing is cancelled. So does a run whose agent is
 *    being moved, or whose computer's status does not name the agent's runner
 *    lease yet (`moving`, W18). A run whose chat its agent has left ends
 *    there, saying why (`left-behind.ts`, W20); words a person can see wait
 *    `bound_elsewhere` instead, parked: only a move of an agent wakes them.
 * 2. **`starting` first.** In one transaction the run moves `queued` →
 *    `starting` (transition 4), owned by the computer's boot
 *    (`host:<hostId>:<bootId>`), and the home leases it on its steady clock.
 *    The same transaction asks again where the run goes and whether that boot
 *    holds the agent's runner lease, so a move that began meanwhile sends nothing;
 *    and whether a person changed the message since it was read, so the words
 *    that go are the ones its queue row holds. From then on the row is refused changes.
 *    A chat's first start also binds it there and saves what started it and its
 *    agent (`FirstStarts`); one that cannot be saved is not sent.
 *    A run its home refuses (`refusalOf`) ends there, and nothing is sent.
 * 3. **The remote face** sends the copy, then the whole start.
 * 4. **Its answer** (`remote-outcome.ts`): wait for `started`; back in line
 *    (transition 8) with a wait; one more start after `rules_missing`; or
 *    cancelled from `starting` (transition 9). **No answer never cancels:**
 *    the run keeps `starting` and the computer's status decides, and a throw
 *    after `starting` is written is no answer too, so the worker's last
 *    attempt never reaches `start_failed` for a start that may have reached
 *    the computer. An answer that comes after the run moved on, changed
 *    owner or was sent again (`RemoteLeases.isCurrentSend`) writes nothing.
 *
 * @module services/runs/effects/handlers/start-remote
 */
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import type {
  RemoteComputerFace,
  RemoteStart,
  RemoteStartOutcome,
} from '../../../core/hub-relay/remote-face/remote-face.js';
import type { TurnRun } from '../../run-store.js';
import {
  remoteComputerWait,
  type RemoteComputerState,
} from '../../remote-runs/remote-admission.js';
import type { sendLateStop } from '../../remote-runs/late-stops.js';
import type { UntoldAnswers } from '../../remote-runs/left-behind.js';
import type { RemoteLeases } from '../../remote-runs/remote-lease.js';
import { remoteHandOverStep, type RemoteHandOverStep } from '../../remote-runs/remote-outcome.js';
import { START_GIVEN_UP, nextStartAt, startsSpent } from '../../remote-runs/unsaved-starts.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import type { ChatComputerBindings } from '../../remote-runs/chat-bindings.js';
import { remoteTargetOf, staysForGood } from '../../remote-runs/remote-target.js';
import { endStaying } from '../../remote-runs/remote-elsewhere.js';
import { isRoomSideTurn } from '../../remote-runs/room-turns/sent-now.js';
import { refuseAtHome } from '../../remote-runs/refused-at-home.js';
import { changedSinceRead, type RemoteQueueSources } from '../../remote-runs/remote-queue-rows.js';
import { FORWARDING_RUNTIME_PREFIX } from '@dorkos/shared/wire/reads';
import { hostIdOfRef } from '@dorkos/shared/space-computers';
import type { TurnEffect } from '../effect-store.js';
import { failuresOf, retryDelayMs, type EffectAnswer, type EffectContext } from '../worker.js';
import type { WaitReason } from '@dorkos/shared/turn-port';
import type { StartTurnDeps } from './start-turn.js';

/** The agent of a chat's first start. */
interface FirstStartAgent {
  readonly agentId: string;
  /** The agent's home on this home. */
  readonly path: string;
  /** Whether the chat keeps it; a scheduled run whose file changed, or cannot be read, leaves none. */
  readonly onChat: boolean;
}

/** What a chat's first start on another computer saves on the home. */
export interface FirstStarts {
  /**
   * The agent the chat's first start is for: `not_loaded` until the agent list
   * is read after a restart, `gone` when no such agent is registered.
   */
  agentOfStart(request: TurnStartRequest, agentId: string): FirstStartAgent | 'not_loaded' | 'gone';
  /**
   * Save the chat's runtime there (`remote:<hostId>:<runtimeType>`), what
   * started it and its agent, and use up its reservation, in the binding's
   * transaction. The first write wins.
   *
   * @returns `false`, with nothing written, when the chat has a different agent.
   */
  saveFirstStart(start: {
    readonly sessionId: string;
    readonly runtime: string;
    readonly origin: TurnStartRequest['origin'];
    readonly agent: FirstStartAgent;
  }): boolean;
}

/** What the handler needs to send a run to another computer. */
export interface RemoteStartDeps extends RemoteQueueSources, FirstStarts {
  /** The chats' bindings to other computers, written at `starting`. */
  readonly bindings: Pick<ChatComputerBindings, 'bind'>;
  /** The runtime that would run the agent on that computer (its `agents.sync` answer), or `null`. */
  runtimeTypeOf(computerId: string, agentId: string): string | null;
  /**
   * The agent's home on that computer, as its `agents.sync` answer named it
   * (`homePath`), or `null` before it answered. A remote start's `cwd`.
   */
  homeOnComputer(computerId: string, agentId: string): string | null;
  /** Why the home refuses this start now, in the words its caller is told, or `null`. */
  refusalOf(request: TurnStartRequest): string | null;
  /** The computer as the home knows it now. */
  stateOf(computerId: string): RemoteComputerState;
  /** The computer's face. */
  faceFor(computerId: string): RemoteComputerFace;
  /** The start to send: the request, the prompt facts, its blocks (built at send time) and its copy. */
  startOf(run: TurnRun, request: TurnStartRequest, computerId: string): RemoteStart;
  /** The home's leases of remote runs. */
  readonly leases: RemoteLeases;
  /** Send a held run's stop no door has sent (`late-stops.ts`), supplied so a start loads none of it. */
  readonly sendLateStop: typeof sendLateStop;
  /**
   * Whether the computer's latest status, of exactly this boot, names the
   * agent's runner lease, and this home granted it to that boot (W18).
   */
  leaseNamed(hostId: string, agentId: string, bootId: string): boolean;
  /** What becomes of an approval's answer whose chat stays behind (W20). */
  readonly untoldAnswers: UntoldAnswers;
  /** A computer refused a start for want of a lease, with no move under way (W18). */
  noteNoLease(hostId: string): void;
}

/** A parked start's time: far past any backoff, so only a wake makes it due. */
const PARKED_UNTIL = Number.MAX_SAFE_INTEGER;

/**
 * Hand a run to the computer its chat is bound to, else its agent is placed
 * on (`remote-target.ts`), or `null` when it runs here (this Mac's face takes
 * it, as today).
 *
 * @param deps - The handler's deps, with `remote`.
 * @param effect - The `start_turn` effect.
 * @param ctx - The worker's context.
 * @param request - The admitted start.
 */
export async function remoteHandTo(
  deps: StartTurnDeps,
  effect: TurnEffect,
  ctx: EffectContext,
  request: TurnStartRequest
): Promise<EffectAnswer | null> {
  const remote = deps.remote;
  if (!remote) return null;
  // A protected source's run names no agent: its chat's agent is the one (§6.1).
  const agentId = request.agentId ?? remote.agentOfChat(request.sessionId);
  // A wait names its reason on the effect, so its release wakes it at once (§6.4).
  const retry = (waiting: WaitReason) => ({
    kind: 'wait' as const,
    // A chat never follows its agent: nothing but a move changes this wait (§9).
    // While that move is still under way, it is asked again. So is a room's turn, whose
    // next build moves its agent's seat to a new chat.
    retryAt:
      waiting === 'bound_elsewhere' &&
      request.origin.kind !== 'room' &&
      staysForGood(remote, request.sessionId, agentId) !== null
        ? PARKED_UNTIL
        : ctx.now() + retryDelayMs(effect.attempts),
    outcome: { waiting, failures: failuresOf(effect) },
  });
  // A room's side turn waits for no computer: it ends, and its caller asks again in its own time.
  const sideTurn = isRoomSideTurn(request, deps.starts.savedStart(request.runId));
  const waitFor = (reason: WaitReason, retryAt?: number): EffectAnswer => {
    if (sideTurn) {
      deps.starts.cancel(request.runId, 'refused_busy');
      return { kind: 'done' };
    }
    deps.starts.waiting(request.runId, reason);
    return { ...retry(reason), ...(retryAt === undefined ? {} : { retryAt }) };
  };
  // Its chat stays for good where its agent left it: it ends, or its words wait there (W20).
  const endOrWait = (reason: WaitReason): EffectAnswer => {
    const run = { id: request.runId, sessionId: request.sessionId, agentId: agentId ?? null };
    if (reason === 'bound_elsewhere' && endStaying(remote, deps.starts, run))
      return { kind: 'done' };
    return waitFor(reason);
  };
  const target = remoteTargetOf(remote, request.sessionId, agentId);
  if (target.kind === 'here') return null;
  if (target.kind === 'wait') return endOrWait(target.wait);
  const { placement, binding } = target;

  const state = remote.stateOf(placement.computerId);
  const wait = remoteComputerWait(state);
  if (wait !== null || state.bootId === null) return waitFor(wait ?? 'computer_away');
  const agent = binding ? null : remote.agentOfStart(request, agentId!);
  if (agent === 'not_loaded') return waitFor('computer_not_ready');
  if (agent === 'gone') {
    deps.starts.cancel(request.runId, START_GIVEN_UP);
    return { kind: 'done' };
  }
  const runtimeType =
    binding?.runtimeType ??
    request.runtime ??
    (agentId === undefined ? null : remote.runtimeTypeOf(placement.computerId, agentId));
  // Paths are the computer's own, from its sync answer; the home never maps one (§5.2, O7).
  const cwd = agentId === undefined ? null : remote.homeOnComputer(placement.computerId, agentId);
  // No runtime or home there for the agent yet: the computer is not ready for it.
  if (runtimeType === null || cwd === null) return waitFor('computer_not_ready');
  const bootId = state.bootId;
  // Let go of there before (`unsaved-starts.ts`): given up on once that is too often and no start
  // of it can still arrive, else it waits its turn out, whatever woke it.
  const detail = deps.runs.get(request.runId)?.endingDetail ?? {};
  if (startsSpent(detail, placement.hostId) && remote.leases.isSettled(request.runId)) {
    deps.starts.cancel(request.runId, START_GIVEN_UP);
    return { kind: 'done' };
  }
  const nextAt = nextStartAt(detail, placement.hostId, ctx.now());
  if (nextAt !== null) return waitFor('computer_not_ready', nextAt);
  // Asked in the transaction that writes `starting`: a move asked since the read above sends nothing.
  const goesNow = (): WaitReason | null => {
    const now = remoteTargetOf(remote, request.sessionId, agentId);
    if (now.kind === 'wait') return now.wait;
    // Admission lets a person's words by, since a Mac's own queue holds them; no queue holds these.
    const { open } = deps.runs.shownRunsOf(request.sessionId);
    if (open.some((one) => one.status !== 'queued')) return 'chat_busy';
    if (now.kind === 'here' || now.placement.hostId !== placement.hostId) return 'moving';
    return remote.leaseNamed(placement.hostId, agentId!, bootId) ? null : 'moving';
  };
  const { additionalDirectories: _homeFolders, ...rest } = request;
  const sent: TurnStartRequest = { ...rest, cwd, ...(agentId ? { agentId } : {}) };
  type Unsent = { waits: WaitReason } | 'changed' | 'refused' | 'other_agent' | null;
  const written = deps.runs.transaction((): TurnRun | Unsent => {
    const now = deps.runs.get(request.runId);
    if (now?.status !== 'queued') return null;
    const waits = goesNow();
    if (waits !== null) return { waits };
    if (now.queueMessageId !== null && changedSinceRead(remote, deps.starts, request)) {
      return 'changed';
    }
    // Before the chat's first records, so a refused run leaves none.
    const refusal = remote.refusalOf(request);
    if (refusal !== null) {
      refuseAtHome(deps.runs, now, refusal);
      return 'refused';
    }
    // The chat's binding and records, written once, in the transaction that writes `starting` (§6.3).
    if (agent) {
      const { sessionId, origin } = request;
      const runtime = `${FORWARDING_RUNTIME_PREFIX}${hostIdOfRef(placement.hostId) ?? placement.hostId}:${runtimeType}`;
      if (!remote.saveFirstStart({ sessionId, runtime, origin, agent })) return 'other_agent';
      remote.bindings.bind({
        sessionId,
        hostId: placement.hostId,
        agentId: agent.agentId,
        runtimeType,
        boundAt: deps.runs.stamp(),
      });
    }
    return deps.runs.move(now, 'starting', {
      ownerEpoch: remoteRunOwner(placement.hostId, bootId),
      leaseUntil: null,
      waitReason: null,
    });
  });
  if (written === null) return { kind: 'await' };
  if (written === 'other_agent') {
    deps.starts.cancel(request.runId, START_GIVEN_UP);
    return { kind: 'done' };
  }
  // Read again from the start, with what the person changed.
  if (written === 'changed') {
    return { kind: 'wait', retryAt: ctx.now(), outcome: { failures: failuresOf(effect) } };
  }
  if (written === 'refused') return { kind: 'done' };
  if ('waits' in written) return endOrWait(written.waits);
  const run = written;
  const send = remote.leases.lease(run.id);
  remote.leases.building(run.id, send);

  try {
    const face = remote.faceFor(placement.computerId);
    // A stop recorded on the run before its start leaves keeps it on the home (W16), and so
    // does a status that put it back in line meanwhile: this send is no longer its own (W17).
    const start = {
      ...remote.startOf(run, sent, placement.computerId),
      stopped: () => stoppedOnHome(deps, run.id) || !remote.leases.isCurrentSend(run.id, send),
      onLeaving: () => remote.leases.left(run.id, send),
    };
    let outcome = await sendOnce(face, start);
    let step = remoteHandOverStep(outcome, false);
    if (step.kind === 'resend') {
      outcome = await sendOnce(face, start);
      step = remoteHandOverStep(outcome, true);
    }
    if (outcome.kind === 'answered' || (outcome.kind === 'no_answer' && outcome.settled)) {
      remote.leases.settle(run.id, send);
    }
    // A stop recorded while the start was on its way reaches the computer now (W16).
    if (heldThere(outcome)) await stopLateStops(deps, remote, face, { run, send });
    return applyStep(deps, remote, face, { run, send, agentId, sideTurn }, step, retry);
  } catch {
    // Past `starting` the start may have left: the computer's status decides, never a cancel.
    remote.leases.left(run.id, send);
    return { kind: 'await' };
  }
}

/** Whether a person's stop was recorded on the run on the home. */
function stoppedOnHome(deps: StartTurnDeps, runId: string): boolean {
  return (deps.runs.get(runId)?.endingDetail.stopRequests ?? []).some((ask) => ask.via === 'stop');
}

/** Whether the computer took the start, or already held it. */
function heldThere(outcome: RemoteStartOutcome): boolean {
  if (outcome.kind !== 'answered') return false;
  const { answer } = outcome;
  return 'accepted' in answer || answer.refused === 'already_held';
}

/**
 * A stop recorded on the run while its start was on its way, after the face's
 * last check and before the computer answered, that no door has sent yet
 * (`late-stops.ts`). Sent now, as the computer holds the run; only while the
 * run is still the `starting` this very send wrote. When no answer comes, the
 * status that lists the run as held sends it instead (`status-handler.ts`).
 */
async function stopLateStops(
  deps: StartTurnDeps,
  remote: RemoteStartDeps,
  face: RemoteComputerFace,
  attempt: { run: TurnRun; send: number }
): Promise<void> {
  const { run, send } = attempt;
  const now = deps.runs.get(run.id);
  if (now?.status !== 'starting' || now.ownerEpoch !== run.ownerEpoch) return;
  if (!remote.leases.isCurrentSend(run.id, send)) return;
  const home = { runs: deps.runs, leases: remote.leases };
  await remote.sendLateStop(home, run.id, (id) => face.stop(id));
}

/** One send; a throw is no answer, since the start may have left. */
async function sendOnce(face: RemoteComputerFace, start: RemoteStart): Promise<RemoteStartOutcome> {
  try {
    return await face.start(start);
  } catch (err) {
    return {
      kind: 'no_answer',
      error: { status: 503, code: 'internal', message: String(err) },
    };
  }
}

/**
 * Write what the step decided, only while the run is still the `starting` this
 * very send wrote: same owner, and no later send of the run since (a second
 * send to the same boot writes the same owner, so the send is what tells
 * them apart). An answer that arrives after the run moved on, changed owner
 * or was sent again writes nothing, leaves the lease and the sent start
 * alone, and leaves the `start_turn` to whoever moved it. The check and the
 * write share one transaction; the lease and the sent start, held in memory,
 * are let go only once that write has committed.
 */
function applyStep(
  deps: StartTurnDeps,
  remote: RemoteStartDeps,
  face: RemoteComputerFace,
  attempt: { run: TurnRun; send: number; agentId: string | undefined; sideTurn: boolean },
  step: RemoteHandOverStep,
  retry: (waiting: WaitReason) => EffectAnswer
): EffectAnswer {
  if (step.kind === 'await' || step.kind === 'resend') return { kind: 'await' };
  const { run, send, agentId, sideTurn } = attempt;
  const applied = deps.runs.transaction(() => {
    const now = deps.runs.get(run.id);
    if (now?.status !== 'starting' || now.ownerEpoch !== run.ownerEpoch) return false;
    if (!remote.leases.isCurrentSend(run.id, send)) return false;
    // `cancel` answers false only for an extension start it defers or cannot own
    // (`deferCancel`, `unownedStart`). Neither reaches here: only an extension
    // start has a start owner, `handTo` never asks `remoteHandTo` for a run with
    // one, and an extension start with no intent is cancelled, never deferred.
    if (step.kind === 'cancel') return deps.starts.cancel(run.id, step.why);
    if (sideTurn) return deps.starts.cancel(run.id, 'refused_busy');
    deps.runs.move(now, 'queued', { ownerEpoch: null, leaseUntil: null, waitReason: step.wait });
    return true;
  });
  // Not this send's to decide any more: whoever moved the run owns its start now.
  if (!applied) return { kind: 'await' };
  remote.leases.drop(run.id);
  face.release(run.id);
  if (step.kind === 'requeue' && step.noLease) {
    noteDisagreement(remote, run.sessionId, agentId);
  }
  return step.kind === 'cancel' || sideTurn ? { kind: 'done' } : retry(step.wait);
}

/**
 * The computer said it does not run the agent though its status named the
 * lease: a fault on its record, unless the agent is being moved (W18).
 */
function noteDisagreement(
  remote: RemoteStartDeps,
  sessionId: string,
  agentId: string | undefined
): void {
  const target = remoteTargetOf(remote, sessionId, agentId);
  if (target.kind === 'there') remote.noteNoLease(target.placement.hostId);
}
