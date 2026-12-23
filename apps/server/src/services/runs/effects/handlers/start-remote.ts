/**
 * The `start_turn` handler's hand-over to another computer (spec
 * `space-computer-contract` §5.2, §6.4, §6.5; step W15), for a run whose
 * agent is placed on a linked computer.
 *
 * 1. **Admission's computer waits.** While the computer is away, not ready
 *    for turns or busy, the run waits `queued` with that reason (§6.4). It
 *    was never sent, so nothing is cancelled.
 * 2. **`starting` first.** In one transaction the run moves `queued` →
 *    `starting` (transition 4), owned by the computer's boot
 *    (`host:<hostId>:<bootId>`), and the home leases it on its steady clock.
 * 3. **The remote face** sends the copy, then the whole start.
 * 4. **Its answer** (`remote-outcome.ts`): wait for `started`; back in line
 *    (transition 8) with a wait; one more start after `rules_missing`; or
 *    cancelled from `starting` (transition 9). **No answer never cancels:**
 *    the run keeps `starting` and the computer's status decides, and a throw
 *    after `starting` is written is no answer too, so the worker's last
 *    attempt never reaches `start_failed` for a start that may have reached
 *    the computer.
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
import type { RemoteLeases } from '../../remote-runs/remote-lease.js';
import { remoteHandOverStep, type RemoteHandOverStep } from '../../remote-runs/remote-outcome.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import type { TurnEffect } from '../effect-store.js';
import { retryDelayMs, type EffectAnswer, type EffectContext } from '../worker.js';
import type { StartTurnDeps } from './start-turn.js';

/** Where an agent is placed, as the home's own record says. */
interface RemotePlacement {
  /** The computer's channel id. */
  readonly computerId: string;
  /** Its record id, `dork:host:` and a ULID. */
  readonly hostId: string;
}

/** What the handler needs to send a run to another computer. */
export interface RemoteStartDeps {
  /**
   * The computer the agent is placed on, or `null` when it runs here. Read
   * from the home's own placement record, never from a computer's report.
   */
  placementOf(agentId: string): RemotePlacement | null;
  /** The computer as the home knows it now. */
  stateOf(computerId: string): RemoteComputerState;
  /** The computer's face. */
  faceFor(computerId: string): RemoteComputerFace;
  /** The start to send: the request, the prompt facts, its blocks (built at send time) and its copy. */
  startOf(run: TurnRun, request: TurnStartRequest, computerId: string): RemoteStart;
  /** The home's leases of remote runs. */
  readonly leases: RemoteLeases;
}

/**
 * Hand a run to the computer its agent is placed on, or `null` when it is
 * placed on none (this Mac's face takes it, as today).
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
  const placement =
    remote && request.agentId !== undefined ? remote.placementOf(request.agentId) : null;
  if (!remote || !placement) return null;
  const retry = (): EffectAnswer => ({
    kind: 'wait',
    retryAt: ctx.now() + retryDelayMs(effect.attempts),
  });

  const state = remote.stateOf(placement.computerId);
  const wait = remoteComputerWait(state);
  if (wait !== null || state.bootId === null) {
    deps.starts.waiting(request.runId, wait ?? 'computer_away');
    return retry();
  }
  const run = deps.runs.transaction(() => {
    const now = deps.runs.get(request.runId);
    if (now?.status !== 'queued') return null;
    return deps.runs.move(now, 'starting', {
      ownerEpoch: remoteRunOwner(placement.hostId, state.bootId!),
      leaseUntil: null,
      waitReason: null,
    });
  });
  if (!run) return { kind: 'await' };
  remote.leases.lease(run.id);

  try {
    const face = remote.faceFor(placement.computerId);
    const start = remote.startOf(run, request, placement.computerId);
    let step = remoteHandOverStep(await sendOnce(face, start), false);
    if (step.kind === 'resend') step = remoteHandOverStep(await sendOnce(face, start), true);
    return applyStep(deps, remote, face, run, step, retry);
  } catch {
    // Past `starting` the start may have left: the computer's status decides, never a cancel.
    return { kind: 'await' };
  }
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

/** Write what the step decided. */
function applyStep(
  deps: StartTurnDeps,
  remote: RemoteStartDeps,
  face: RemoteComputerFace,
  run: TurnRun,
  step: RemoteHandOverStep,
  retry: () => EffectAnswer
): EffectAnswer {
  if (step.kind === 'await' || step.kind === 'resend') return { kind: 'await' };
  remote.leases.drop(run.id);
  face.release(run.id);
  if (step.kind === 'cancel') {
    deps.starts.cancel(run.id, step.why);
    return { kind: 'done' };
  }
  deps.runs.transaction(() => {
    const now = deps.runs.get(run.id);
    if (now?.status !== 'starting') return;
    deps.runs.move(now, 'queued', { ownerEpoch: null, leaseUntil: null, waitReason: step.wait });
  });
  return retry();
}
