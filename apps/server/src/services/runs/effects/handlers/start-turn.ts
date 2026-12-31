/**
 * `start_turn` (spec `turns-survive-restarts` §6.2, DOR-5157): the effect that
 * hands a run to the computer face, saved with the run by `start()`.
 *
 * **Repeatable until the run records `started`, then never again.** The
 * handler leases the effect and keeps it leased (`await`) until the run's
 * `started`, `superseded` or `cancelled`, each of which ends it in its own
 * transaction (`start-turns.ts`). Repeating a hand-over before `started` is
 * safe: no `started` fact means the runtime never saw the words.
 *
 * **Never handed over twice.** A run whose launch is under way (`starting`)
 * waits for its fact. A run whose words are already in the queue
 * (`queue_message_id` set and its row present) is not handed over again, so a
 * restart cannot put its words in the queue twice; one whose row is gone is
 * cancelled. A repeat the computer side already holds answers `already_held`,
 * and the run keeps its status.
 *
 * **Waiting** is admission's answer (`admission.ts`), written on the run
 * (transition 3) and retried after the backoff of §6.1 (1 s, 5 s, 30 s,
 * 2 min, then every 10 min), without counting attempts, and woken early when
 * the run it waits on lets go. A `chat_busy` refusal from the computer face
 * (the chat turned busy between admission and the hand-over) waits the same
 * way. Every other refusal cancels the run with its reason (§3.1). The run's
 * `notAfter` bounds all of it: past it the run is cancelled as `expired`, and
 * one still waiting in the dispatcher is withdrawn unless its launch has begun.
 *
 * **A hand-over that keeps failing** (the computer face throws) retries with
 * the worker's backoff, and on its last attempt cancels the run as
 * `start_failed`, so no run waits with nothing left to hand it over. A source
 * whose reader is not registered yet (early in a boot) is such a failure, not
 * words that are gone.
 *
 * **Its own writes.** The handler writes what it decided (a cancel, a wait)
 * itself, so a hand-over that outlives the worker's patience still lands:
 * the worker keeps an over-long `start_turn` leased (`onTimeout: 'await'`).
 *
 * @module services/runs/effects/handlers/start-turn
 */
import { withKeyRecord } from '@dorkos/shared/permission-semantics';
import {
  wireOriginOf,
  type TurnStartAnswer,
  type TurnStartRequest,
} from '@dorkos/shared/turn-port';
import {
  ACCOUNT_RETRY_MS,
  ACCOUNT_WAIT_ENDED,
  CHAT_ALREADY_MOVED,
  NO_ACCOUNT_LEDGER,
  type TurnAccountFacts,
} from '@dorkos/shared/turn-account';
import type { ComputerTurnPort } from '../../../session/turn-port/index.js';
import {
  accountStepReads,
  accountWaitDeadline,
  admit,
  admitAccount,
  lastTurnHitLimit,
  type AccountRuleSettings,
  type AccountVerdict,
  type AdmissionDeps,
  type AdmissionVerdict,
} from '../../admission.js';
import type { RunStore, TurnRun } from '../../run-store.js';
import { CALLER_REVOKED } from '../../run-types.js';
import type { SpaceTurnPort } from '../../turn-port.js';
import type { TurnEffect } from '../effect-store.js';
import { StartPayloadSchema, type StartPayload } from '../start-payload.js';
import type { RoomHold } from '../../room-hold.js';
import { handOverBuilt } from './start-built.js';
import { handTo } from './start-handover.js';
import { followMovedChat } from './follow-moved-chat.js';
import type { RemoteStartDeps } from './start-remote.js';
import { bringRowHere, remoteRowTurn } from '../../remote-runs/remote-queue-rows.js';
import type { RunSlots } from './start-slots.js';
import { busyRetriesOf, type StartTurns } from '../start-turns.js';
import {
  failuresOf,
  retryDelayMs,
  type EffectAnswer,
  type EffectContext,
  type EffectHandler,
} from '../worker.js';

export type { RunSlots } from './start-slots.js';

/** What the handler needs. */
export interface StartTurnDeps {
  runs: RunStore;
  starts: StartTurns;
  port: SpaceTurnPort;
  /** The computer face; `undefined` until startup wired it (the attempt then retries). */
  computer: () => ComputerTurnPort | undefined;
  /** Runs of agents placed on another computer go there (W15); none, every run stays here. */
  remote?: RemoteStartDeps;
  /** Whether a queue row still holds its words. */
  queueRowExists: (queueMessageId: string) => boolean;
  /** Admission's sources. */
  admission: Omit<AdmissionDeps, 'runs'>;
  /** Admission itself; tests stand in for a chat turning busy right after it. */
  admit?: typeof admit;
  /** The caps a run takes a slot under the moment admission lets it go (the scheduler's, the web's, a room's). */
  scheduleCap?: RunSlots;
  /** A room trigger's run was made to wait on a slot: the room shows it held (T10b). */
  roomWaits?: (run: TurnRun, hold: RoomHold, reason: 'chat_busy' | 'agent_busy') => void;
}

/** The handler, bound to what it needs. */
export function startTurnHandler(deps: StartTurnDeps): EffectHandler {
  return {
    onTimeout: 'await',
    handle: (effect, ctx) => handOver(deps, effect, ctx),
    onExpired: (effect) => {
      if (effect.runId === null) return;
      // A run that waited for an account with room ends saying so (DOR-5190).
      const accountWait = deps.runs.get(effect.runId)?.waitReason === 'account_out';
      deps.starts.cancel(effect.runId, accountWait ? ACCOUNT_WAIT_ENDED : 'expired');
    },
    checkHeld: (effect) => {
      // Waiting for a launch this process no longer holds (its plan was
      // dropped without a word to the record): hand it over again, now.
      const run = effect.runId === null ? undefined : deps.runs.get(effect.runId);
      if (run?.status !== 'queued' || deps.runs.unownedStart(run)) return;
      if (deps.computer()?.holds(run.id) !== false) return;
      // A row in the queue is the queue's to start: this effect is done.
      if (run.queueMessageId !== null) {
        if (deps.queueRowExists(run.queueMessageId)) {
          deps.starts.handOffToQueue(run.id);
        }
        return;
      }
      deps.starts.reopen(run, 0);
    },
    expireHeld: (effect) => {
      const run = effect.runId === null ? undefined : deps.runs.get(effect.runId);
      if (run?.status !== 'queued') return;
      const owner = deps.runs.startOwner(run);
      // An owned offer expires through its receipt. Other launches end as before (§4.7).
      if (owner === 'unowned' || (!owner && deps.computer()?.withdraw(run.id) === false)) return;
      deps.starts.expire(run.id);
    },
  };
}

/** One hand-over attempt. */
async function handOver(
  deps: StartTurnDeps,
  effect: TurnEffect,
  ctx: EffectContext
): Promise<EffectAnswer> {
  let run = effect.runId === null ? undefined : deps.runs.get(effect.runId);
  if (!run) return { kind: 'drop', reason: 'run_gone' };
  // A launch under way ends this with its fact; any other status already did.
  if (run.status === 'starting') return { kind: 'await' };
  if (run.status !== 'queued') return { kind: 'done' };
  if (deps.runs.unownedStart(run))
    return { kind: 'wait', retryAt: ctx.now() + retryDelayMs(effect.attempts) };
  // A remote chat's row: nothing pumps it, so this handler hands its oldest over (W15).
  const remoteRow = remoteRowTurn(deps.remote, run);
  if (remoteRow === 'behind') return waitFor(deps, run, effect, ctx, { wait: 'chat_busy' });
  if (remoteRow === 'comes_here') run = bringRowHere(deps.remote!, deps, run);
  if (run.queueMessageId !== null && remoteRow !== 'next') {
    // Its words are a queue row: the queue starts it (the pump, adoption, a
    // re-arm), so this effect's work is done rather than awaited forever.
    if (deps.queueRowExists(run.queueMessageId))
      return { kind: 'done', outcome: { inQueue: true } };
    deps.starts.cancel(run.id, 'removed');
    return { kind: 'done' };
  }
  // Its source's reader registers during boot; until then, try again later.
  if (!deps.port.canReadWords(run)) throw new Error(`No reader for ${run.sourceRef} yet`);
  const start = StartPayloadSchema.safeParse(effect.payload);
  if (start.success && deps.port.builds(run)) {
    return handOverBuilt(deps, run, effect, ctx, start.data);
  }
  // Sent to a chat whose work went on elsewhere: it follows, and the next pass hands it over there.
  const followed = await followMovedChat(deps, run);
  if (followed === 'refused') return { kind: 'done' };
  if (followed !== 'stay') return goAgainNow(effect, ctx);
  const words = deps.port.wordsOf(run) ?? deps.port.commandIntentOf(run.id);
  // A room turn's context is kept in this process with its words (T10).
  const context = start.success && start.data.room ? deps.port.roomContextOf(run.id) : undefined;
  if (
    words === undefined ||
    run.origin === null ||
    !start.success ||
    (start.data.room !== undefined && context === undefined)
  ) {
    deps.starts.cancel(run.id, 'start_lost');
    return { kind: 'done' };
  }
  // Read before admission, so nothing awaits between its answer and the slot's claim.
  const facts = await accountFactsOf(deps, run, start.data);
  // A run whose sender may no longer send starts no turn (spec `send-to-an-agent` §8.6).
  // Asked after the await, so a key revoked while the facts were read still counts.
  if (deps.port.callerRevoked(run)) {
    deps.starts.cancel(run.id, CALLER_REVOKED);
    return { kind: 'done' };
  }
  const admitted = { ...run, origin: run.origin };
  const opened = (deps.admit ?? admit)(admitted, start.data, {
    runs: deps.runs,
    ...deps.admission,
  });
  if ('wait' in opened) return endOrWait(deps, run, effect, ctx, opened, start.data);
  const verdict = accountVerdictOf(deps, admitted, start.data, facts, ctx.now());
  if ('wait' in verdict) {
    waitForAccount(deps.runs, deps.starts, run, verdict, ctx.now());
    return endOrWait(deps, run, effect, ctx, verdict, start.data);
  }
  if ('refuse' in verdict) {
    await endOnAccount(deps, run, verdict);
    return { kind: 'done' };
  }
  if ('continueIn' in verdict) {
    return continueElsewhere(deps, run, effect, ctx, verdict.continueIn, start.data);
  }
  goOnAccount(deps, run, verdict);
  // Nothing awaits between admission's answer and the slot's claim.
  deps.scheduleCap?.claim(run);
  let answer: TurnStartAnswer;
  let held = false;
  try {
    const request = requestOf(run, run.origin, words, start.data, verdict, context);
    const result = await handTo(deps, effect, ctx, request);
    if ('kind' in result) {
      held = result.kind === 'await';
      return result;
    }
    answer = result;
    held = 'accepted' in answer || answer.refused === 'already_held';
  } finally {
    if (!held) deps.scheduleCap?.release(run.id);
  }
  if ('accepted' in answer || answer.refused === 'already_held') return { kind: 'await' };
  if (answer.refused === 'chat_busy') {
    return endOrWait(deps, run, effect, ctx, { wait: 'chat_busy' }, start.data);
  }
  deps.starts.cancel(run.id, answer.refused);
  return { kind: 'done' };
}

/**
 * What the computer knows about the accounts a run could use, when it has none
 * yet and the account rule decides its account, or it is a person's own turn,
 * whose chat's account may be out (DOR-5190). Never throws.
 */
export async function accountFactsOf(
  deps: Pick<StartTurnDeps, 'computer'>,
  run: TurnRun,
  start: StartPayload
): Promise<TurnAccountFacts> {
  if (
    run.origin === null ||
    !accountStepReads(run.origin, start.unattended) ||
    run.accountRef !== null
  ) {
    return NO_ACCOUNT_LEDGER;
  }
  const face = deps.computer();
  if (!face?.accountFacts) return NO_ACCOUNT_LEDGER;
  return face.accountFacts({
    sessionId: run.sessionId,
    ...(start.runtime !== undefined ? { runtime: start.runtime } : {}),
    ...(start.cwd !== undefined ? { cwd: start.cwd } : {}),
    ...(start.accountHint !== undefined ? { accountHint: start.accountHint } : {}),
    ...(run.agentId !== null ? { agentId: run.agentId } : {}),
    ...(agentPathOf(start) !== undefined ? { agentPath: agentPathOf(start)! } : {}),
  });
}

/** A room seat's agent home, which its start names. */
function agentPathOf(start: StartPayload): string | undefined {
  return start.room?.agentPath ?? start.roomTrigger?.agentPath;
}

/**
 * Admission's account step for a run, with whether its chat's last turn ran
 * into a limit read from the run record (DOR-5190).
 */
export function accountVerdictOf(
  deps: Pick<StartTurnDeps, 'runs' | 'admission'>,
  run: TurnRun & { origin: NonNullable<TurnRun['origin']> },
  start: StartPayload,
  facts: TurnAccountFacts,
  now: number
): AccountVerdict {
  const afterLimit =
    facts.ledger && lastTurnHitLimit(deps.runs, run.sessionId, facts.current.usableAgainAt, now);
  return admitAccount(run, start, facts, now, accountSettingsOf(deps), { afterLimit });
}

/** The person's settings the account rule reads. */
function accountSettingsOf(deps: {
  admission: Pick<AdmissionDeps, 'mainForAgents'>;
}): AccountRuleSettings {
  return { mainForAgents: deps.admission.mainForAgents?.() === true };
}

/** Admission's `continue`: where the run's work goes on, and why. */
type ContinueMove = Extract<AccountVerdict, { continueIn: unknown }>['continueIn'];

/**
 * Admission's `continue` (DOR-5190): the run's chat is on an account that
 * cannot take the turn, so the computer makes the new chat the work goes on in
 * and the run moves there before it starts (`StartTurns.continueIn`), with the
 * old chat's summary as its seed and its new account written, and its source
 * is told. Shared by every hand-over: the worker's, a hand-over now's and a
 * built run's.
 *
 * @returns The run as it now stands in the new chat, with the seed its start
 *   now carries; `already_moved` when another run moved the chat on while
 *   this one asked, so it follows that move instead (`followMovedChat`); or
 *   `undefined` when no new chat was made.
 */
export async function continueRunElsewhere(
  deps: Pick<StartTurnDeps, 'computer' | 'starts' | 'runs' | 'port'>,
  run: TurnRun,
  move: ContinueMove
): Promise<{ run: TurnRun; seedContext?: string } | 'already_moved' | undefined> {
  const face = deps.computer();
  const made = face?.continueChat
    ? await face.continueChat({ sessionId: run.sessionId, why: move.why, resetsAt: move.resetsAt })
    : { refused: 'not_supported' };
  if ('refused' in made && made.refused === CHAT_ALREADY_MOVED) return 'already_moved';
  if (!('sessionId' in made)) return undefined;
  const moved = deps.starts.continueIn(run.id, made.sessionId, move);
  if (!moved) return undefined;
  const now = deps.runs.get(run.id) ?? moved.run;
  deps.port.accountMoved(now, {
    from: move.from,
    to: move.to,
    why: move.why,
    fromChat: moved.run.sessionId,
  });
  return { ...moved, run: now };
}

/**
 * The wait for a run whose work could not go on in a new chat: as when no
 * account has room, until its account's reset when that is known.
 */
export function continueRefusedWait(
  move: ContinueMove,
  now: number
): Extract<AccountVerdict, { wait: unknown }> {
  const resetAt = move.resetsAt === null ? Number.NaN : Date.parse(move.resetsAt);
  const resetKnown = Number.isFinite(resetAt) && resetAt > now;
  return {
    wait: 'account_out',
    retryAt: resetKnown ? resetAt : now + ACCOUNT_RETRY_MS,
    resetKnown,
    onlyMainHadRoom: false,
    waitsOn: move.from.id,
  };
}

/**
 * The worker's `continue`: once the run moved, it is handed over on the next
 * pass, in the new chat, where it is never moved again; a computer that makes
 * no new chat leaves it waiting for an account. When another run moved the
 * chat on meanwhile, the run looks again soon, with the busy backoff, and
 * follows that move: never a wait for the account's reset.
 */
async function continueElsewhere(
  deps: StartTurnDeps,
  run: TurnRun,
  effect: TurnEffect,
  ctx: EffectContext,
  move: ContinueMove,
  start: StartPayload
): Promise<EffectAnswer> {
  const went = await continueRunElsewhere(deps, run, move);
  if (went !== undefined && went !== 'already_moved') return goAgainNow(effect, ctx);
  const wait = continueRefusedWait(move, ctx.now());
  waitForAccount(deps.runs, deps.starts, run, wait, ctx.now());
  return endOrWait(deps, run, effect, ctx, went ? { wait: wait.wait } : wait, start);
}

/**
 * End a run admission refused for its account, naming the account. A person's
 * own chat whose account is out also gets its usage limit written by the
 * computer, so the composer offers the continue choices (DOR-5190), unless a
 * turn is still running there: that turn meets the limit itself.
 */
export async function endOnAccount(
  deps: Pick<StartTurnDeps, 'starts' | 'computer' | 'runs'>,
  run: TurnRun,
  verdict: Extract<AccountVerdict, { refuse: unknown }>
): Promise<void> {
  const { id, ...account } = verdict.account;
  deps.starts.cancel(run.id, verdict.refuse, { account });
  if (verdict.refuse !== 'account_out') return;
  const live = deps.runs.liveRunOf(run.sessionId);
  if (live && live.id !== run.id) return;
  try {
    await deps
      .computer()
      ?.chatAccountOut?.({ sessionId: run.sessionId, accountId: id, resetsAt: account.until });
  } catch {
    // The limit is the composer's cue only: the run already ended, saying why.
  }
}

/** Look at a run that moved chats again on the worker's next pass, counting nothing. */
function goAgainNow(effect: TurnEffect, ctx: EffectContext): EffectAnswer {
  const outcome = { busyRetries: busyRetriesOf(effect), failures: failuresOf(effect) };
  return { kind: 'wait', retryAt: ctx.now(), outcome };
}

/**
 * Bound a run's first account wait (it never waits past its account's reset,
 * or a day), and keep whether only the main sign-in had room, so the line
 * that ends it says so (DOR-5190), and which account it waits on, so the app
 * can count the agents waiting on an account (DOR-3115).
 */
export function waitForAccount(
  runs: RunStore,
  starts: Pick<StartTurns, 'setDeadline'>,
  run: TurnRun,
  wait: Extract<AccountVerdict, { wait: unknown }>,
  now: number
): void {
  if (run.notAfter === null) starts.setDeadline(run.id, accountWaitDeadline(wait, now));
  const kept = run.endingDetail.mainSignInKept === true;
  if (wait.onlyMainHadRoom === kept && run.endingDetail.waitsOn === wait.waitsOn) return;
  const { mainSignInKept: _kept, ...rest } = run.endingDetail;
  runs.annotate(run.id, {
    endingDetail: {
      ...rest,
      ...(wait.onlyMainHadRoom ? { mainSignInKept: true } : {}),
      waitsOn: wait.waitsOn,
    },
  });
}

/**
 * Write the account a run goes on, once, and tell its source when admission
 * moved it to another (DOR-5190).
 */
export function goOnAccount(
  deps: Pick<StartTurnDeps, 'runs' | 'port'>,
  run: TurnRun,
  verdict: Extract<AccountVerdict, { go: true }>
): void {
  if (run.accountRef !== null || verdict.accountRef === undefined) return;
  deps.runs.annotate(run.id, { accountRef: verdict.accountRef });
  if (verdict.moved) deps.port.accountMoved(run, verdict.moved);
}

/**
 * A run that may not wait for a busy chat (`endIfBusy`: a room's aside, a command intent) ends
 * `refused_busy`; a room's run that meets a pause is cancelled, since a room
 * run never waits `paused` and the room writes its line (§3.5); any other wait
 * is written and waited out.
 *
 * @param deps - The handler's sources.
 * @param run - The run.
 * @param effect - Its `start_turn`.
 * @param ctx - The worker's context.
 * @param verdict - Admission's wait.
 * @param start - Its saved start.
 */
export function endOrWait(
  deps: StartTurnDeps,
  run: TurnRun,
  effect: TurnEffect,
  ctx: EffectContext,
  verdict: Extract<AdmissionVerdict, { wait: unknown }>,
  start: StartPayload
): EffectAnswer {
  if (verdict.wait === 'chat_busy' && start.endIfBusy) {
    deps.starts.cancel(run.id, 'refused_busy');
    return { kind: 'done' };
  }
  if (verdict.wait === 'paused' && run.origin?.kind === 'room') {
    deps.starts.cancel(run.id, 'paused');
    return { kind: 'done' };
  }
  if (start.roomTrigger && (verdict.wait === 'chat_busy' || verdict.wait === 'agent_busy')) {
    deps.roomWaits?.(run, start.roomTrigger, verdict.wait);
  }
  return waitFor(deps, run, effect, ctx, verdict);
}

/** Write the run's wait (transition 3) and hand the effect back until it may go again. */
function waitFor(
  deps: StartTurnDeps,
  run: TurnRun,
  effect: TurnEffect,
  ctx: EffectContext,
  verdict: Extract<AdmissionVerdict, { wait: unknown }>
): EffectAnswer {
  deps.starts.waiting(run.id, verdict.wait);
  const busyRetries = busyRetriesOf(effect) + 1;
  const retryAt = verdict.retryAt ?? ctx.now() + retryDelayMs(busyRetries);
  const outcome = { busyRetries, waiting: verdict.wait, failures: failuresOf(effect) };
  ctx.release(retryAt, outcome);
  return { kind: 'wait', retryAt, outcome };
}

/**
 * The computer face's request: the run's identity, its words inline, and what
 * admission decided. Also what a caller handing its run over now sends
 * (`hand-over-now.ts`), so both hand-overs ask for the same turn.
 *
 * @param run - The run, `queued`.
 * @param origin - Its origin.
 * @param words - Its words, or the command intent it runs instead.
 * @param start - Its `start_turn` payload.
 * @param verdict - Admission's go.
 */
export function requestOf(
  run: TurnRun,
  origin: NonNullable<TurnRun['origin']>,
  words: string | NonNullable<TurnStartRequest['commandIntent']>,
  start: StartPayload,
  verdict: Extract<AdmissionVerdict, { go: true }>,
  context?: NonNullable<TurnStartRequest['room']>['context']
): TurnStartRequest {
  const {
    accountHint: _accountHint,
    endIfBusy: _endIfBusy,
    roomTrigger: _roomTrigger,
    // Only its id is saved; the request carries the whole intent, as held.
    commandIntent: _savedIntent,
    room,
    ...options
  } = start;
  // A saved start with no key record gets it here, from who the start says sent it.
  const byKey =
    start.launcher?.kind === 'program' ||
    start.launcher?.kind === 'unidentified' ||
    (origin.kind === 'direct-send' && (origin.caller === 'program' || origin.caller === 'peer'));
  if (byKey && options.permissionCeiling !== undefined) {
    options.permissionCeiling = withKeyRecord(options.permissionCeiling);
  }
  return {
    runId: run.id,
    attempt: run.attempt,
    ...(run.continuesRunId !== null ? { continuesRunId: run.continuesRunId } : {}),
    sessionId: run.sessionId,
    ...(run.agentId !== null ? { agentId: run.agentId } : {}),
    ...(run.askedByRef !== null ? { askedByRef: run.askedByRef } : {}),
    ...(typeof words === 'string' ? { content: words } : { commandIntent: words }),
    origin,
    wireOrigin: wireOriginOf(origin),
    ...(run.notAfter !== null ? { notAfter: run.notAfter } : {}),
    ...stripUndefined(options),
    ...(room && context ? { room: { ...room, context } } : {}),
    ...(verdict.accountRef !== undefined ? { accountRef: verdict.accountRef } : {}),
  };
}

/** The defined fields of an object: the port's objects are strict and carry no `undefined`. */
function stripUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}
