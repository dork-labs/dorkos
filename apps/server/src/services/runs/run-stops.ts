/**
 * Stop requests on the run record (spec `turns-survive-restarts` §4.4, §4.7).
 *
 * Every stop asked of a turn is written to its run when it is asked, in its
 * own transaction, before the runtime is asked: a crash between the two must
 * still show that somebody asked, because recovery's rule "a stop by a person
 * or agent: nothing continues" (§7.3) reads it. The receipt is added when it
 * comes. A receipt whose outcome is `acked` or `closed` is the proof that the
 * stop ended the turn (§4.4, the rule `RunFactSchema` holds), so it records
 * the ending `stopped` on a run that is `started`, `running` or `ended`; a
 * `turn_end` read later never overwrites it. An `unconfirmed`, `failed` or
 * `not-running` receipt records nothing more: that turn ends as the runtime
 * reports it.
 *
 * **A receipt can land after the turn settled** (the runtime answers the
 * interrupt after the turn's own end). It is still read: the ending is
 * written when the receipt arrives, on a run that is `ended` but not yet
 * `settled`. Holding the settle until a receipt would leave a turn open on a
 * receipt that may never come; an ending written late is one write. Runs
 * reach `settled` only once their follow-ups are done (T4), so from then a
 * receipt that comes after `settled` is kept on the request and changes no
 * ending. A run a pause cut back to `queued` is never `stopped`: the pause's
 * own receipt finds no request left on it.
 *
 * The callers are the Stop button's route and a pause, which are not turn
 * code, so they write through `services/runs` (§3.4) until they move to the
 * port's `stop()`.
 *
 * @module services/runs/run-stops
 */
import { LIVE_TURN_RUN_STATUSES } from '@dorkos/db';
import {
  InterruptReceiptSchema,
  type InterruptReceipt,
  type InterruptSessionResponse,
} from '@dorkos/shared/schemas';
import type { RunEndingDetail, RunStopRequest, RunStore, TurnRun } from './run-store.js';
import type { SpaceTurnPortDeps } from './turn-port.js';
import { RUN_ENDS } from './run-turn-stream.js';
import type { RemoteQueueSources } from './remote-runs/remote-queue-rows.js';
import { isRemoteRunOwner } from './wire-receipts/remote-owner.js';

/** The source's first withdrawal decision, including the Stop caller when known. */
export interface StartWithdrawal {
  why: string;
  by?: RunStopRequest['by'];
  detail?: RunEndingDetail;
}

/** Only legacy starts return undefined. A pending retirement must never fall through. */
export function withdrawExtensionStart(
  store: RunStore,
  run: TurnRun,
  withdrawal: StartWithdrawal
): boolean | undefined {
  const owner = store.startOwner(run);
  if (owner === 'unowned') return false;
  return owner?.source.withdraw(run, withdrawal);
}

/** Read the verified owner of a first extension start, including after a chat rekey. */
export function originalStartOwner(store: RunStore, run: TurnRun) {
  if (run.openedBy !== 'caller' || run.attempt !== 1 || run.continuesRunId !== null)
    return undefined;
  const owner = store.startOwner(run);
  if (owner && owner !== 'unowned' && owner.original.attempt !== run.attempt) return 'unowned';
  return owner;
}

function awaitingConfirmation(intent: { state: string; pendingStopAt: string | null }) {
  return intent.state === 'retiring' || intent.pendingStopAt !== null;
}

/** Whether the original extension run is waiting for its computer's Stop confirmation. */
export function hasPendingExtensionStop(store: RunStore, run: TurnRun): boolean {
  const owner = originalStartOwner(store, run);
  return Boolean(owner && owner !== 'unowned' && awaitingConfirmation(owner.original));
}

type ComposerStartStop = Omit<InterruptSessionResponse, 'cancelledQueued'>;

const denied: ComposerStartStop = { receipt: { outcome: 'failed', runtime: 'unknown' } };
// The compatibility receipt names no adapter. The envelope says what the source retained.
const waiting: ComposerStartStop = {
  receipt: { outcome: 'unconfirmed', runtime: 'unknown' },
  pendingConfirmation: true,
};

/** Read the real destination's saved Stop after its exact original request has settled. */
export function confirmedExtensionStop(
  run: TurnRun,
  intent: { state: string; retirementReason: string | null; pendingStopAt: string | null }
): ComposerStartStop | undefined {
  if (
    intent.state !== 'consumed' ||
    intent.retirementReason === null ||
    intent.pendingStopAt !== null
  )
    return undefined;
  if (run.ending !== 'stopped' || run.runtime === null) return undefined;
  const requests = run.endingDetail.stopRequests ?? [];
  for (let index = requests.length - 1; index >= 0; index--) {
    const request = requests[index]!;
    if (request.via === 'stop' && (request.outcome === 'acked' || request.outcome === 'closed')) {
      return { receipt: { outcome: request.outcome, runtime: run.runtime } };
    }
  }
  return undefined;
}

type OriginalOwner = Exclude<ReturnType<typeof originalStartOwner>, 'unowned' | undefined>;

function stopOriginal(
  store: RunStore,
  run: TurnRun,
  owner: OriginalOwner
): ComposerStartStop | undefined {
  const confirmed = confirmedExtensionStop(run, owner.original);
  if (confirmed) return confirmed;
  if (owner.source.withdraw(run, { why: 'stopped' })) {
    return { receipt: { outcome: 'not-running', reason: 'no-open-turn', runtime: 'unknown' } };
  }
  const intent = owner.source.get(run.id);
  if (!intent || !awaitingConfirmation(intent)) return undefined;
  store.noteChatChanged(run.sessionId);
  return waiting;
}

/** Stop only the exact original extension run shown on the pending chat page. */
export function stopExpectedExtensionStart(store: RunStore, chatId: string, runId: string) {
  const run = store.getForChat(runId, chatId);
  if (!run) return undefined;
  const owner = originalStartOwner(store, run);
  if (!owner || owner === 'unowned') return undefined;
  if (owner.original.state === 'revoked' || owner.original.state === 'withdrawn') return undefined;
  return stopOriginal(store, run, owner);
}

/** Capture an exact original run before clearing its chat's queue or making a runtime call. */
export function prepareComposerStartStop(
  store: RunStore,
  chatId: string
): (() => ComposerStartStop) | undefined {
  const { open, lastEnded } = store.shownRunsOf(chatId);
  const live = open.find((run) => run.status !== 'queued');
  const candidates = live ? [live] : open;
  const originals = candidates.flatMap((run) => {
    const owner = originalStartOwner(store, run);
    return owner ? [{ run, owner }] : [];
  });
  const selected = originals[0];
  if (!selected) {
    if (!live && lastEnded && hasPendingExtensionStop(store, lastEnded)) return () => waiting;
    return undefined;
  }
  const { run, owner } = selected;
  if (originals.length !== 1 || owner === 'unowned') return () => denied;
  return () => stopOriginal(store, run, owner) ?? denied;
}

/** Withdraw queued work without contacting an unverified computer for a saved start. */
export function withdrawRun(deps: SpaceTurnPortDeps, runId: string, why: string): boolean {
  const run = deps.runs.get(runId);
  if (run?.status !== 'queued') return false;
  const retired = withdrawExtensionStart(deps.runs, run, { why });
  if (retired !== undefined) return retired;
  const computer = deps.computer?.();
  if (run.queueMessageId !== null) {
    computer?.removeQueued(run.sessionId, run.queueMessageId);
  } else {
    // Disarm a waiting plan. An in-flight handover sees the cancelled run.
    computer?.withdraw(run.id);
    deps.starts?.()?.cancel(run.id, why);
  }
  return deps.runs.get(runId)?.status === 'cancelled';
}

/** The request {@link writeStopRequest} wrote, for its receipt to find it again. */
export interface StopRequestRef {
  /** The run it was written on. */
  runId: string;
  /** When it was asked, as written. */
  at: string;
  /** Which door asked. */
  via: RunStopRequest['via'];
}

/**
 * Write a stop request on the chat's turn, if one is running. A starting run
 * keeps a Stop too, so a run Stop caught before its turn began and that comes
 * back in line is never built again (DOR-5566); a pause's mark is kept only on
 * a turn that has started, since a pause lifts and the run then runs as asked.
 *
 * @param store - The run store.
 * @param target - A chat's queue key, or one exact run. A run-specific request
 *   must not retire other runs or reach a successor turn during chat lookup.
 * @param request - Who asked, and through which door.
 * @returns The request as written, for {@link writeStopReceipt}; `undefined`
 *   when no turn of the chat is `started` or `running` (or `starting`, for a Stop).
 */
export function writeStopRequest(
  store: RunStore,
  target: string | { runId: string },
  request: Pick<RunStopRequest, 'by' | 'via'>
): StopRequestRef | undefined {
  return store.transaction(() => {
    const live = typeof target === 'string' ? store.liveRunOf(target) : store.get(target.runId);
    if (!live || !LIVE_TURN_RUN_STATUSES.some((status) => status === live.status)) return undefined;
    if (live.status === 'starting' && request.via !== 'stop') return undefined;
    const at = store.stamp();
    const stopRequests = [
      ...(live.endingDetail.stopRequests ?? []),
      { at, via: request.via, ...(request.by !== undefined ? { by: request.by } : {}) },
    ];
    store.annotate(live.id, { endingDetail: { ...live.endingDetail, stopRequests } });
    return { runId: live.id, at, via: request.via };
  });
}

/**
 * Add the receipt to the stop request it answers: the one
 * {@link writeStopRequest} wrote, matched by its time and door, still without
 * a receipt. A request a pause cut cleared finds nothing. An outcome outside
 * the receipt vocabulary (ADR 260823-021312) is not kept.
 *
 * @param store - The run store.
 * @param request - The request {@link writeStopRequest} wrote.
 * @param receipt - What the runtime answered.
 */
export function writeStopReceipt(
  store: Pick<RunStore, 'get' | 'transaction' | 'annotate'>,
  request: StopRequestRef,
  receipt: { outcome: string }
): void {
  const outcome = InterruptReceiptSchema.shape.outcome.safeParse(receipt.outcome);
  if (!outcome.success) return;
  store.transaction(() => {
    const run = store.get(request.runId);
    const requests = run?.endingDetail.stopRequests;
    if (!run || !requests) return;
    const index = requests.findIndex(
      (asked) => asked.at === request.at && asked.via === request.via && asked.outcome === undefined
    );
    if (index === -1) return;
    const stopRequests = requests.map((request, i) =>
      i === index ? { ...request, outcome: outcome.data } : request
    );
    const confirmed =
      (outcome.data === 'acked' || outcome.data === 'closed') &&
      (run.status === 'started' || run.status === 'running' || run.status === 'ended');
    store.annotate(run.id, {
      endingDetail: { ...run.endingDetail, stopRequests },
      ...(confirmed ? { ending: 'stopped' } : {}),
    });
  });
}

/** The receipt for the stop of a run on another computer that nothing confirmed. */
const UNCONFIRMED: InterruptReceipt = { outcome: 'unconfirmed', runtime: 'unknown' };

/**
 * Stop a run another computer owns, through the port a home's startup supplies
 * (`RemoteQueueSources.stopRun`, spec `space-computer-contract` §5.2, W16). The
 * run's owner decides, not the port: with no port the stop reads
 * `unconfirmed`, and the caller never asks this Mac's face.
 *
 * @param runs - The run record.
 * @param remote - The home's way to other computers, when startup supplied one.
 * @param runId - The run.
 * @param backgroundWorkId - One item the run registered, for a task stop.
 * @returns The receipt, or `undefined` for a run of this Mac.
 */
export async function stopRunElsewhere(
  runs: Pick<RunStore, 'get'>,
  remote: Pick<RemoteQueueSources, 'stopRun'> | undefined,
  runId: string,
  backgroundWorkId?: string
): Promise<InterruptReceipt | undefined> {
  if (!isRemoteRunOwner(runs.get(runId)?.ownerEpoch ?? null)) return undefined;
  return (await remote?.stopRun(runs, runId, backgroundWorkId)) ?? UNCONFIRMED;
}

/**
 * The space face's `stop` (§3.1), leaving the chat's queue and other runs
 * alone. A run not begun is taken back and cancelled (`stopped`). A running
 * turn has the request written on it before its computer is asked, and the
 * receipt after, so a crash in between still shows it was asked (§4.4). A
 * launch under way has no turn to stop yet: the request is written on it
 * (DOR-5566), so a run put back in line from `starting` is never built again,
 * but the computer is not asked, and the caller asks again once the run has
 * `started`.
 *
 * With `backgroundWorkId` (a task stop, spec `space-computer-contract` §17.1
 * item 1), only that one item of the run is stopped, whether its turn is still
 * running or has ended: the run's computer is asked, and the turn and its
 * record are left alone, so its other background work is not refused.
 *
 * @param deps - The space face's stores and computer.
 * @param runId - The run.
 * @param by - Who asked, as a `dork:` reference, when known.
 * @param backgroundWorkId - One item the run registered.
 * @returns The receipt, or `undefined` when nothing was asked to stop.
 */
export async function stopOneRun(
  deps: SpaceTurnPortDeps,
  runId: string,
  by?: string,
  backgroundWorkId?: string
): Promise<InterruptReceipt | undefined> {
  const run = deps.runs.get(runId);
  if (!run) return undefined;
  if (backgroundWorkId !== undefined) {
    const remote = await stopRunElsewhere(deps.runs, deps.remote, runId, backgroundWorkId);
    return remote ?? deps.computer?.()?.stop(runId, backgroundWorkId);
  }
  if (RUN_ENDS.has(run.status)) return undefined;
  if (withdrawExtensionStart(deps.runs, run, { why: 'stopped', by }) !== undefined) return;
  if (run.status === 'queued' && withdrawRun(deps, runId, 'stopped')) return undefined;
  const request = writeStopRequest(deps.runs, run.sessionId, {
    via: 'stop',
    ...(by !== undefined ? { by } : {}),
  });
  const computer = deps.computer?.();
  if (request?.runId !== runId || run.status === 'starting') return undefined;
  // A run another computer owns is stopped there, never at this Mac (W16).
  const receipt =
    (await stopRunElsewhere(deps.runs, deps.remote, runId)) ?? (await computer?.stop(runId));
  if (receipt) writeStopReceipt(deps.runs, request, receipt);
  return receipt;
}
