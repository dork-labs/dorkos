import type { TurnStartAnswer, TurnStartRequest } from '@dorkos/shared/turn-port';
import type { TurnEffect } from '../effect-store.js';
import {
  EFFECT_MAX_ATTEMPTS,
  failuresOf,
  retryDelayMs,
  type EffectAnswer,
  type EffectContext,
} from '../worker.js';
import type { StartTurnDeps } from './start-turn.js';
import { remoteHandTo } from './start-remote.js';
import { belongsElsewhere } from '../../remote-runs/remote-elsewhere.js';

/** Hand over admitted words, using the original extension receipt when one was reserved. */
export async function handTo(
  deps: StartTurnDeps,
  effect: TurnEffect,
  ctx: EffectContext,
  request: TurnStartRequest
): Promise<TurnStartAnswer | EffectAnswer> {
  try {
    // Admission awaited account facts. Recheck ownership at the dispatch edge.
    const owner = deps.runs.startOwner({ id: request.runId, origin: request.origin });
    if (owner === 'unowned')
      return { kind: 'wait', retryAt: ctx.now() + retryDelayMs(effect.attempts) };
    if (!owner) {
      // An agent placed on another computer runs there (W15); its errors never cancel it.
      const remote = await remoteHandTo(deps, effect, ctx, request);
      if (remote) return remote;
    }
    const computer = deps.computer();
    if (!owner) {
      if (!computer) throw new Error('The computer face is not wired yet');
      // Its agent moved away while the remote hand-over was asked: nothing awaits from here to
      // the face taking the run, so a move either sees it held or is seen here (W18).
      if (belongsElsewhere(deps.remote, request.sessionId, request.agentId))
        return { kind: 'wait', retryAt: ctx.now() + retryDelayMs(effect.attempts) };
      return await computer.start(request);
    }
    const { source, original } = owner;
    const reply =
      original.state === 'reserved' || original.state === 'offered'
        ? await source.handOver(request, computer?.extensionStart)
        : undefined;
    return deps.runs.transaction<TurnStartAnswer | EffectAnswer>(() => {
      const run = deps.runs.get(request.runId);
      const intent = source.get(request.runId);
      if (
        run?.origin?.kind !== 'extension-start' ||
        run.openedBy !== 'caller' ||
        run.attempt !== request.attempt ||
        intent?.generation !== original.generation ||
        intent.attempt !== request.attempt
      )
        throw new Error('The extension start changed during handover.');
      if (
        intent.retirementReason !== null ||
        intent.state === 'retiring' ||
        intent.state === 'revoked'
      )
        return { kind: 'done' };
      if (reply?.outcome === 'consumed') {
        if (source.acknowledge(reply.start, 'consumed') !== 'consumed')
          throw new Error('The extension start changed during acknowledgement.');
      }
      if (reply && 'handover' in reply && reply.handover) return reply.handover.answer;
      if (run.status === 'starting' || run.status === 'started' || run.status === 'running')
        return { kind: 'await' };
      if (run.status !== 'queued') return { kind: 'done' };
      if (intent.state === 'consumed' || reply?.outcome === 'consumed') {
        // Creation committed; the dispatch answer was lost. Wait for real turn
        // facts. The destination's receipt prevents another first dispatch.
        return { kind: 'wait', retryAt: ctx.now() + retryDelayMs(effect.attempts) };
      }
      throw new Error('Waiting for the original computer to confirm this extension start.');
    });
  } catch (err) {
    if (failuresOf(effect) + 1 < EFFECT_MAX_ATTEMPTS) throw err;
    deps.starts.cancel(request.runId, 'start_failed');
    return { kind: 'done' };
  }
}
