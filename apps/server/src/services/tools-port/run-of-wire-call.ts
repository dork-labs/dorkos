/**
 * The run rule for a call from an agent computer (spec `space-computer-contract`
 * §5.3, step W12, DOR-5291): which run the call belongs to, or why it belongs
 * to none.
 *
 * An agent computer always knows its turn, so over the wire a run is never
 * inferred (security K2). The caller is what the home proved: the computer's
 * record and its boot, from the channel (K1). The call is refused, and nothing
 * runs, when:
 *
 * - it names no run;
 * - no run has that id, or the run is another chat's or another agent's (a run
 *   with no recorded agent is refused too: over the wire every run names one);
 * - the run is not owned by exactly this computer's boot: another computer's
 *   run, or an earlier boot's (G10);
 * - the agent's placement does not name this computer (G15), or the agent is
 *   being moved off it (W18);
 * - the run's chat ended;
 * - a main-thread call's run is not the chat's live run now, is still
 *   starting, was asked to stop or pause, or its agent is paused on the
 *   space (G10, Security M1b);
 * - a call from background work does not pass the background rules of
 *   `run-of-call.ts`: the item registered, inside the deadline the home
 *   counts from its own end time, the agent not paused, its level still
 *   admitting the run's (G10); or, once the run ended, the home no longer lets
 *   that item go on (its signed background copy ended, or stopped naming it).
 *
 * Every refusal is the one `not_your_run` code (M4); the words here are for
 * the log line only.
 *
 * @module services/tools-port/run-of-wire-call
 */
import type { ToolsPortContext } from '@dorkos/shared/tools-port';
import { liveRunRefusal, runOfBackgroundCall, type RunOfCall } from './run-of-call.js';
import type { RunReads, WireCaller } from './types.js';

/**
 * Decide which run a call from an agent computer belongs to.
 *
 * @param reads - The run record's reads.
 * @param ctx - What the call names.
 * @param caller - The computer and agent the home proved.
 * @param now - The port's clock, epoch ms.
 */
export async function runOfWireCall(
  reads: RunReads,
  ctx: ToolsPortContext,
  caller: Pick<WireCaller, 'proof' | 'agentId' | 'sessionId'>,
  now: number
): Promise<RunOfCall> {
  const wire = reads.wire;
  if (!wire) return { refused: 'no wire reads' };
  // Startup builds the caller from the same call, so this is a consistency check, not proof.
  if (ctx.agentId !== caller.agentId || ctx.sessionId !== caller.sessionId) {
    return { refused: 'another agent or chat than the caller' };
  }
  if (ctx.runId === undefined) return { refused: 'no run named' };
  const run = wire.runById(ctx.runId);
  if (!run) return { refused: 'no such run' };
  if (run.sessionId !== ctx.sessionId) return { refused: 'another chat’s run' };
  if (run.agentId === null || run.agentId !== ctx.agentId) {
    return { refused: 'another agent’s run' };
  }
  const { hostId, bootId } = caller.proof;
  if (!wire.isOwnedBy(run.ownerEpoch, hostId, bootId)) {
    return { refused: 'a run this computer’s boot does not own' };
  }
  if (wire.placementHostOf(run.agentId) !== hostId) {
    return { refused: 'an agent placed on another computer' };
  }
  if (wire.leaving(run.agentId)) {
    return { refused: 'an agent being moved off this computer' };
  }
  if (!reads.background || reads.background.chatEnded(run.sessionId, run.id)) {
    return { refused: 'the run’s chat ended' };
  }
  if (ctx.backgroundWorkId !== undefined) {
    // A helper the computer saw spawn is never taken on its word: only a registered item counts.
    const helper = { agentId: run.agentId, sessionId: run.sessionId };
    const named = { runId: run.id, backgroundWorkId: ctx.backgroundWorkId };
    const decided = await runOfBackgroundCall(reads, reads.background, helper, named, now);
    if ('refused' in decided || !decided.endedRunWork) return decided;
    // Read last, after the waits above: a stop or a pause may have ended the copy meanwhile.
    return wire.letsGoOn(run.id, ctx.backgroundWorkId)
      ? decided
      : { refused: 'background work the home no longer lets go on' };
  }
  const live = reads.liveRunOf(run.sessionId);
  if (live?.id !== run.id) return { refused: 'a run that is not live' };
  const why = liveRunRefusal(reads, live, run.agentId);
  return why !== undefined ? { refused: why } : { run: live };
}
