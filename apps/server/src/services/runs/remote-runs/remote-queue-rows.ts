/**
 * A remote chat's queue row and its run (spec `space-computer-contract` §6.4,
 * §5.2 item 7; step W15). The space face writes the row at `start()` for words
 * that belong in a composer, in the transaction that saves the run, and the
 * run's `queue_message_id` points at it (the row takes the run's id). Nothing
 * pumps a remote chat's queue: the `start_turn` handler hands its run over
 * itself, and only the chat's oldest waiting row goes first.
 *
 * The row follows its run: `in_turn` at `started`, deleted at `delivered`
 * (the run reaches `running`), a restored draft when the run ends
 * `lost_contact` before its words were delivered, or was given up on after its
 * computer let it go too often, and gone with a run otherwise
 * cancelled before its turn. When its agent moves here before the run started,
 * the row goes and the run starts here with the row's words ({@link bringRowHere}).
 *
 * **The row is the one copy of the words** (W18). `start()` keeps no other, the
 * send reads the row in the write that sends it, and what a person changed
 * since is what goes ({@link remoteWordsOf}, {@link changedSinceRead}).
 *
 * Which chats: the one target rule (`remote-target.ts`), so a new chat's first
 * message lands here by its agent's placement, before the chat is bound.
 *
 * @module services/runs/remote-runs/remote-queue-rows
 */
import { isDeepStrictEqual } from 'node:util';
import {
  wordsWaitInComposer,
  type StartTurnInput,
  type TurnStartRequest,
} from '@dorkos/shared/turn-port';
import { cutWordsAtRow } from '../effects/composer-words.js';
import type { EffectStore } from '../effects/effect-store.js';
import type { StartTurns } from '../effects/start-turns.js';
import type { RunStore, TurnRun } from '../run-store.js';
import { givenUpOn } from './unsaved-starts.js';
import type { RemoteChatQueue } from './remote-chat-queue.js';
import type { RemoteLeases } from './remote-lease.js';
import type { stopRemoteRun } from './remote-run-face.js';
import { remoteTargetOf, type RemoteTargetSources } from './remote-target.js';

/** The remote queue, and where runs go. */
export interface RemoteQueueSources extends RemoteTargetSources {
  /** The home's queue for chats bound to another computer. */
  readonly queue: Pick<
    RemoteChatQueue,
    'enqueue' | 'get' | 'list' | 'markInTurn' | 'markRestored' | 'delivered'
  >;
  /** The home's leases of remote runs, which a run leaving its turn gives up. */
  readonly leases?: Pick<RemoteLeases, 'drop' | 'forget'>;
  /**
   * Stop a run another computer owns, through that computer (`stopRemoteRun`,
   * W16). Supplied here, so the port's stop and a pause load no routing code.
   */
  readonly stopRun: typeof stopRemoteRun;
}

/**
 * Put a remote chat's composer words in line on the home, inside `start()`'s
 * transaction. A run whose words do not wait in a composer, or whose chat runs
 * here, is left as it came.
 *
 * @param remote - The remote queue and the target rule, when composed.
 * @param record - The run record and the outbox.
 * @param start - The parsed start.
 * @param run - The run just saved.
 */
export function queueRemoteWords(
  remote: RemoteQueueSources | undefined,
  {
    runs,
    effects,
  }: { runs: Pick<RunStore, 'annotate' | 'get'>; effects: Pick<EffectStore, 'cutStartField'> },
  start: StartTurnInput,
  run: TurnRun
): TurnRun {
  // A command intent (W9) carries no words to keep in the composer.
  const content = start.content;
  if (!remote || content === undefined || !wordsWaitInComposer(start)) return run;
  if (remoteTargetOf(remote, start.sessionId, start.agentId).kind === 'here') return run;
  remote.queue.enqueue({
    id: run.id,
    sessionId: start.sessionId,
    content,
    ...(start.chatBox ? { clientMessageId: start.chatBox.window } : {}),
  });
  runs.annotate(run.id, { queueMessageId: run.id });
  cutWordsAtRow(effects, run.id);
  return runs.get(run.id) ?? run;
}

/**
 * The words of a run whose words wait in a remote row, as the row reads now;
 * `undefined` for any other run. The row takes its run's id.
 *
 * @param remote - The remote queue, when composed.
 * @param runId - The run.
 */
export function remoteWordsOf(
  remote: Pick<RemoteQueueSources, 'queue'> | undefined,
  runId: string
): string | undefined {
  return remote?.queue.get(runId)?.content;
}

/**
 * Whether a person changed a remote run's words, or lowered how loosely they
 * run, after its start was read. Asked in the write that sends it.
 *
 * @param remote - The remote queue.
 * @param starts - The saved starts.
 * @param start - The start, as it was read.
 */
export function changedSinceRead(
  remote: Pick<RemoteQueueSources, 'queue'>,
  starts: Pick<StartTurns, 'savedStart'>,
  start: TurnStartRequest
): boolean {
  const words = remoteWordsOf(remote, start.runId);
  if (words === undefined) return false;
  const ceiling = starts.savedStart(start.runId)?.permissionCeiling;
  return words !== start.content || !isDeepStrictEqual(ceiling, start.permissionCeiling);
}

/**
 * Whether a run's words wait as a remote queue row, and if so whether it is
 * the chat's oldest: `none` (its chat runs here, or it has no row), `comes_here`
 * (it waited for another computer, and its chat runs here now), `next`
 * (hand it over now), `behind` (an older row goes first, or it is in a turn),
 * or `gone` (a person removed it).
 *
 * @param remote - The remote queue and the target rule, when composed.
 * @param run - The run, `queued`.
 */
export function remoteRowTurn(
  remote: RemoteQueueSources | undefined,
  run: Pick<TurnRun, 'queueMessageId' | 'sessionId' | 'agentId'>
): 'none' | 'comes_here' | 'next' | 'behind' | 'gone' {
  if (!remote || run.queueMessageId === null) return 'none';
  const row = remote.queue.get(run.queueMessageId);
  if (remoteTargetOf(remote, run.sessionId, run.agentId ?? undefined).kind === 'here')
    return row?.state === 'queued' ? 'comes_here' : 'none';
  if (!row) return 'gone';
  if (row.state !== 'queued') return 'behind';
  const waiting = remote.queue.list(run.sessionId).filter((m) => !m.restored);
  return waiting[0]?.id === row.id ? 'next' : 'behind';
}

/**
 * A run that waited for another computer runs here now: its agent moved here
 * before it started (W18). Its row goes, in one write, and it waits as any
 * start here does, the row's words kept in its own saved start again.
 *
 * @param remote - The remote queue.
 * @param record - The run record and the saved starts.
 * @param run - The run, `queued`, whose row is a remote one.
 * @returns The run as it stands now.
 */
export function bringRowHere(
  remote: Pick<RemoteQueueSources, 'queue'>,
  { runs, starts }: { runs: RunStore; starts: Pick<StartTurns, 'keepWords'> },
  run: TurnRun
): TurnRun {
  return runs.transaction(() => {
    const words = remoteWordsOf(remote, run.id);
    if (words !== undefined) starts.keepWords(run.id, words);
    if (run.queueMessageId !== null) remote.queue.delivered(run.queueMessageId);
    runs.annotate(run.id, { queueMessageId: null });
    return runs.get(run.id) ?? run;
  });
}

/** The statuses in which a run holds a lease on the home. */
const LEASED = new Set(['starting', 'started', 'running']);

/**
 * Keep a remote run's row and lease in step with it, inside the run's move:
 * any move out of its turn (an `ended` fact, a stop, a cancel, back in line)
 * drops its lease, so the lease map holds only live runs. One back in line
 * before its turn started has its start handed over again: nothing else sends
 * a remote row (W20). One with a wait reason was put back by its own
 * hand-over, which answers when it goes again.
 *
 * @param remote - The remote queue and leases, when composed.
 * @param run - The run, as stored after its move.
 * @param starts - The saved starts.
 */
export function remoteRunMoved(
  remote: Pick<RemoteQueueSources, 'queue' | 'leases'> | undefined,
  run: TurnRun,
  starts: Pick<StartTurns, 'reopen'> | undefined
): void {
  if (!remote) return;
  if (run.status === 'queued') remote.leases?.drop(run.id);
  else if (!LEASED.has(run.status)) remote.leases?.forget(run.id);
  remoteRowMoved(remote, run);
  if (run.status !== 'queued' || run.queueMessageId === null || run.waitReason !== null) return;
  if (remote.queue.get(run.queueMessageId)?.state === 'queued') starts?.reopen(run);
}

/** Keep a remote row in step with its run. */
function remoteRowMoved(remote: Pick<RemoteQueueSources, 'queue'>, run: TurnRun): void {
  if (run.queueMessageId === null) return;
  const row = remote.queue.get(run.queueMessageId);
  if (!row) return;
  if (run.status === 'started') remote.queue.markInTurn(row.id);
  else if (run.status === 'cancelled' && givenUpOn(run.endingDetail) !== null)
    remote.queue.markRestored(row.id);
  else if (run.status === 'running' || run.status === 'cancelled') remote.queue.delivered(row.id);
  // Ended before its words were delivered (lost contact, or an earlier boot's
  // `started` run): the words come back as a draft, never sent by themselves.
  else if (run.status === 'ended' && run.deliveredAt === null) remote.queue.markRestored(row.id);
}
