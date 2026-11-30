/**
 * `start_turn` for a run whose turn is built when it is let go (T10b, spec
 * turns-survive-restarts §3.10): a room trigger's waiting run, whose words are
 * the room's entries and whose context is the room as it stands then.
 *
 * After admission's `go`, with the slot taken in the same synchronous step, the
 * handler asks the run's word source to build the turn (`WordSource.build`),
 * hands what it built to the computer face, and tells the source what the
 * computer face answered (`WordSource.handed`). A build that throws frees its
 * slot and is retried with the worker's backoff. A build with nothing to answer
 * cancels the run; the source has written its line. A run a halt or a leave
 * took back while it was building is not handed over.
 *
 * Such a run never ends because its chat is busy: it waits like any other run
 * (`chat_busy`), and a room's run is never left waiting `paused` (§3.5): a room
 * run that admission finds paused is cancelled, and the room says so.
 *
 * @module services/runs/effects/handlers/start-built
 */
import type { HandOverResult } from '../../../session/turn-port/index.js';
import { admit } from '../../admission.js';
import type { TurnRun } from '../../run-store.js';
import type { TurnEffect } from '../effect-store.js';
import { startPayloadOf, type StartPayload } from '../start-payload.js';
import {
  EFFECT_MAX_ATTEMPTS,
  failuresOf,
  type EffectAnswer,
  type EffectContext,
} from '../worker.js';
import { endOrWait, requestOf, type StartTurnDeps } from './start-turn.js';

/**
 * Let a built run go: admission, the slot, the build, the hand-over.
 *
 * @param deps - The handler's sources.
 * @param run - The run, `queued`, with a word source that builds.
 * @param effect - Its `start_turn`.
 * @param ctx - The worker's context.
 * @param start - Its saved start.
 */
export async function handOverBuilt(
  deps: StartTurnDeps,
  run: TurnRun,
  effect: TurnEffect,
  ctx: EffectContext,
  start: StartPayload
): Promise<EffectAnswer> {
  if (run.origin === null) {
    deps.starts.cancel(run.id, 'start_lost');
    return { kind: 'done' };
  }
  if (deps.computer()?.holds(run.id)) return { kind: 'await' };
  const verdict = (deps.admit ?? admit)({ ...run, origin: run.origin }, start, {
    runs: deps.runs,
    ...deps.admission,
  });
  if ('wait' in verdict) return endOrWait(deps, run, effect, ctx, verdict, start);
  deps.scheduleCap?.claim(run, start);
  const letGo = (): void => deps.scheduleCap?.release(run.id);
  let built: Awaited<ReturnType<typeof deps.port.build>>;
  try {
    built = await deps.port.build(run, start);
  } catch (err) {
    letGo();
    throw err;
  }
  if (built.kind === 'nothing') {
    letGo();
    deps.starts.cancel(run.id, built.why);
    return { kind: 'done' };
  }
  if (built.kind === 'busy') {
    letGo();
    return endOrWait(deps, run, effect, ctx, { wait: 'chat_busy' }, start);
  }
  const now = deps.runs.get(run.id);
  if (now?.status !== 'queued') {
    letGo();
    deps.port.handed(run, undefined);
    return { kind: 'done' };
  }
  // The origin the build computed from its pick is the run's true one, and what a
  // continuation copies (T10b-2, §5): an external author's turn says so on the run.
  const origin = JSON.stringify(built.input.origin);
  if (JSON.stringify(now.origin) !== origin) deps.runs.annotate(run.id, { originJson: origin });
  let result: HandOverResult;
  try {
    const computer = deps.computer();
    if (!computer) throw new Error('The computer face is not wired yet');
    const request = requestOf(
      now,
      built.input.origin,
      built.input.content,
      startPayloadOf(built.input),
      verdict,
      built.input.room?.context
    );
    const handOver = (): Promise<HandOverResult> =>
      computer.handOver
        ? computer.handOver(request)
        : computer.start(request).then((answer) => ({ answer }));
    result = await (built.within ? built.within(handOver) : handOver());
  } catch (err) {
    letGo();
    deps.port.handed(run, undefined);
    if (failuresOf(effect) + 1 < EFFECT_MAX_ATTEMPTS) throw err;
    deps.starts.cancel(run.id, 'start_failed');
    return { kind: 'done' };
  }
  const { answer } = result;
  if ('accepted' in answer) {
    // Taken back while it was handed over (a Stop): its launch meets the cancelled
    // run and starts nothing, so its source hears it was not handed (DOR-5555).
    const gone = deps.runs.get(run.id)?.status === 'cancelled';
    deps.port.handed(run, gone ? undefined : result);
    return gone ? { kind: 'done' } : { kind: 'await' };
  }
  // The computer face is already running this run from an earlier hand-over:
  // its slot stays, or a second turn could start over the same checkout.
  if (answer.refused === 'already_held') {
    deps.port.handed(run, undefined);
    return { kind: 'await' };
  }
  letGo();
  if (answer.refused === 'chat_busy' || result.capFull) {
    deps.port.handed(run, undefined);
    return endOrWait(deps, run, effect, ctx, { wait: 'chat_busy' }, start);
  }
  deps.starts.cancel(run.id, answer.refused);
  deps.port.handed(run, result);
  return { kind: 'done' };
}
