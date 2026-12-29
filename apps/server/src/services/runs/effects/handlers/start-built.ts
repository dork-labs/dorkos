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
 * **A protected source's run** (T11b, §4.7) differs only where its source
 * declares itself protected; a room trigger's behaviour does not change:
 *
 * - its source's `busy` names when and why (`source_deferred`), and the wait
 *   does not count toward the worker's attempts;
 * - a run whose claim is made is never built again: the computer face still
 *   holds it, or it is cancelled `outcome_unknown`;
 * - `chat_busy`, `agent_paused` (waits `paused`), a full cap (`machine_full`)
 *   give the claim back in the transaction that records the wait;
 *   `unknown_runtime` gives it back and is tried again with the counted
 *   backoff, then cancelled; any other refusal cancels the run, and its source
 *   ends its receipt with the reason (`endedWithoutTurn`).
 *
 * @module services/runs/effects/handlers/start-built
 */
import { startWords } from '@dorkos/shared/turn-port';
import type { HandOverResult } from '../../../session/turn-port/index.js';
import { admit, type AccountVerdict } from '../../admission.js';
import { marksColumn } from '../../run-rows.js';
import type { TurnRun } from '../../run-store.js';
import { noteAgentChatCapWait } from '../../run-turn-stream.js';
import { continuedBuild } from '../../recovery/continue-after-restart.js';
import type { TurnEffect } from '../effect-store.js';
import { startPayloadOf, type StartPayload } from '../start-payload.js';
import {
  EFFECT_MAX_ATTEMPTS,
  failuresOf,
  type EffectAnswer,
  type EffectContext,
} from '../worker.js';
import {
  accountFactsOf,
  accountVerdictOf,
  continueRunElsewhere,
  endOnAccount,
  endOrWait,
  goOnAccount,
  requestOf,
  type StartTurnDeps,
} from './start-turn.js';
import { remoteHandTo } from './start-remote.js';
import { belongsElsewhere } from '../../remote-runs/remote-elsewhere.js';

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
  const guarded = deps.port.isProtected(run);
  // Claimed and not held (a hand-over that threw, or no answer): never built again.
  if (guarded && deps.port.claimed(run)) {
    deps.starts.cancel(run.id, OUTCOME_UNKNOWN);
    return { kind: 'done' };
  }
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
    const wait = built.wait ?? 'chat_busy';
    const busy = built.retryAt !== undefined ? { wait, retryAt: built.retryAt } : { wait };
    return endOrWait(deps, run, effect, ctx, busy, start);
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
  if (JSON.stringify(now.origin) !== origin) {
    // Its starting mark follows (§6.4), and a mark is only ever added, never cleared.
    const marks = marksColumn(built.input.origin);
    deps.runs.annotate(run.id, { originJson: origin, ...(marks ? { marks } : {}) });
  }
  const builtStart = continuedBuild(start, startPayloadOf(built.input));
  const account = await builtAccount(deps, now, builtStart, ctx.now());
  if ('refuse' in account) {
    letGo();
    deps.port.handed(run, undefined);
    await endOnAccount(deps, run, account);
    return { kind: 'done' };
  }
  const handing = account.run;
  let result: HandOverResult;
  try {
    const { docEvents } = built.input;
    const request = {
      ...requestOf(
        handing,
        built.input.origin,
        startWords(built.input),
        account.seedContext !== undefined
          ? { ...builtStart, seedContext: account.seedContext }
          : builtStart,
        { ...verdict, ...account.go },
        built.input.room?.context
      ),
      ...(docEvents ? { docEvents } : {}),
    };
    // A run that belongs to another computer goes there, never to this Mac's face (W15).
    const sent = await remoteHandTo(deps, effect, ctx, request);
    if (sent) {
      if (sent.kind !== 'await') letGo();
      deps.port.handed(run, sent.kind === 'await' ? { answer: { accepted: true } } : undefined);
      return sent;
    }
    const computer = deps.computer();
    if (!computer) throw new Error('The computer face is not wired yet');
    const handOver = async (): Promise<HandOverResult> => {
      // Its agent moved away since the remote hand-over was asked: it waits, and is asked again (W18).
      if (belongsElsewhere(deps.remote, request.sessionId, request.agentId))
        return { answer: { refused: 'chat_busy' } };
      return computer.handOver
        ? computer.handOver(request)
        : { answer: await computer.start(request) };
    };
    result = await (built.within ? built.within(handOver) : handOver());
  } catch (err) {
    letGo();
    deps.port.handed(run, undefined);
    // After a protected claim a throw is not a wait: the claim stands, and the
    // next pass cancels the run `outcome_unknown` unless the computer holds it.
    if (guarded)
      return { kind: 'wait', retryAt: ctx.now(), outcome: { failures: failuresOf(effect) } };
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
  if (guarded) return protectedRefusal(deps, now, effect, ctx, start, result);
  if (answer.refused === 'chat_busy' || result.capFull) {
    deps.port.handed(run, undefined);
    return endOrWait(deps, run, effect, ctx, { wait: 'chat_busy' }, start);
  }
  deps.starts.cancel(run.id, answer.refused);
  deps.port.handed(run, result);
  return { kind: 'done' };
}

/**
 * The account step for a built run (DOR-5190), once its turn is built and
 * before the hand-over: the account it goes on, written once; a pinned run
 * refused; and a room seat on an account that cannot take the turn carried on
 * in a new chat made now, where it is handed over. A built run never waits for
 * an account: with none to move to it goes where its caller pointed it, and its
 * room says what the turn met.
 */
async function builtAccount(
  deps: StartTurnDeps,
  run: TurnRun,
  start: StartPayload,
  now: number
): Promise<
  | { run: TurnRun; go: { accountRef?: string }; seedContext?: string }
  | Extract<AccountVerdict, { refuse: unknown }>
> {
  if (run.origin === null) return { run, go: {} };
  const facts = await accountFactsOf(deps, run, start);
  const verdict = accountVerdictOf(deps, { ...run, origin: run.origin }, start, facts, now);
  if ('refuse' in verdict) return verdict;
  if ('continueIn' in verdict) {
    const moved = await continueRunElsewhere(deps, run, verdict.continueIn);
    // A room re-points its own seat when the seat's chat moved; a built run never follows.
    return moved && moved !== 'already_moved'
      ? {
          run: moved.run,
          go: { accountRef: verdict.continueIn.to.id },
          ...(moved.seedContext !== undefined ? { seedContext: moved.seedContext } : {}),
        }
      : { run, go: {} };
  }
  if ('wait' in verdict) {
    return { run, go: start.accountHint !== undefined ? { accountRef: start.accountHint } : {} };
  }
  goOnAccount(deps, run, verdict);
  return { run, go: verdict.accountRef !== undefined ? { accountRef: verdict.accountRef } : {} };
}

/** Kept in a run's `ending_detail` when nobody can know whether its turn ran (§7.3). */
const OUTCOME_UNKNOWN = 'outcome_unknown';

/** The refusals after which a protected run waits, with its claim given back (§4.7). */
const PROTECTED_WAITS = { chat_busy: 'chat_busy', agent_paused: 'paused' } as const;

/**
 * What a protected run does on the computer face's refusal, after its claim
 * (T11b, §4.7 "The moments"): a wait gives the claim back in the transaction
 * that records it; `unknown_runtime` gives it back and is tried again with the
 * counted backoff; anything else cancels the run, and its source ends its
 * receipt with the reason.
 *
 * @param deps - The handler's sources.
 * @param run - The run, `queued`.
 * @param effect - Its `start_turn`.
 * @param ctx - The worker's context.
 * @param start - Its saved start.
 * @param result - The computer face's refusal.
 */
function protectedRefusal(
  deps: StartTurnDeps,
  run: TurnRun,
  effect: TurnEffect,
  ctx: EffectContext,
  start: StartPayload,
  result: HandOverResult
): EffectAnswer {
  const refused = 'refused' in result.answer ? result.answer.refused : undefined;
  const wait = result.capFull
    ? 'machine_full'
    : refused !== undefined && refused in PROTECTED_WAITS
      ? PROTECTED_WAITS[refused as keyof typeof PROTECTED_WAITS]
      : undefined;
  if (wait !== undefined) {
    // The launch cap turned it back: the agent-chat limit holds it (DOR-3441).
    if (result.capFull) noteAgentChatCapWait(run.id, true);
    return deps.runs.transaction(() => {
      deps.port.giveBack(run);
      return endOrWait(deps, run, effect, ctx, { wait }, start);
    });
  }
  if (refused === 'unknown_runtime' && failuresOf(effect) + 1 < EFFECT_MAX_ATTEMPTS) {
    deps.port.giveBack(run);
    throw new Error('The computer does not know the runtime this start names');
  }
  deps.starts.cancel(run.id, refused ?? 'start_failed');
  deps.port.handed(run, result);
  return { kind: 'done' };
}
