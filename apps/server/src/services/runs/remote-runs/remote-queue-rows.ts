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
 * `lost_contact` before its words were delivered, and gone with a run
 * cancelled before its turn. When its agent moves here before the run started,
 * the row goes and the run starts here with its own words ({@link bringRowHere}).
 *
 * Which chats: the one target rule (`remote-target.ts`), so a new chat's first
 * message lands here by its agent's placement, before the chat is bound.
 *
 * @module services/runs/remote-runs/remote-queue-rows
 */
import { wordsWaitInComposer, type StartTurnInput } from '@dorkos/shared/turn-port';
import type { RunStore, TurnRun } from '../run-store.js';
import type { RemoteChatQueue } from './remote-chat-queue.js';
import type { RemoteLeases } from './remote-lease.js';
import { remoteTargetOf, type RemoteTargetSources } from './remote-target.js';

/** The remote queue, and where runs go. */
export interface RemoteQueueSources extends RemoteTargetSources {
  /** The home's queue for chats bound to another computer. */
  readonly queue: Pick<
    RemoteChatQueue,
    'enqueue' | 'get' | 'list' | 'markInTurn' | 'markRestored' | 'delivered'
  >;
  /** The home's leases of remote runs, which a run leaving its turn gives up. */
  readonly leases?: Pick<RemoteLeases, 'drop'>;
}

/**
 * Put a remote chat's composer words in line on the home, inside `start()`'s
 * transaction. A run whose words do not wait in a composer, or whose chat runs
 * here, is left as it came.
 *
 * @param remote - The remote queue and the target rule, when composed.
 * @param runs - The run record.
 * @param start - The parsed start.
 * @param run - The run just saved.
 */
export function queueRemoteWords(
  remote: RemoteQueueSources | undefined,
  runs: Pick<RunStore, 'annotate' | 'get'>,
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
  return runs.get(run.id) ?? run;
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
 * start here does, its words still in its own saved start.
 *
 * @param remote - The remote queue.
 * @param runs - The run record.
 * @param run - The run, `queued`, whose row is a remote one.
 * @returns The run as it stands now.
 */
export function bringRowHere(
  remote: Pick<RemoteQueueSources, 'queue'>,
  runs: Pick<RunStore, 'annotate' | 'get' | 'transaction'>,
  run: TurnRun
): TurnRun {
  return runs.transaction(() => {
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
 * drops its lease, so the lease map holds only live runs.
 *
 * @param remote - The remote queue and leases, when composed.
 * @param run - The run, as stored after its move.
 */
export function remoteRunMoved(
  remote: Pick<RemoteQueueSources, 'queue' | 'leases'> | undefined,
  run: TurnRun
): void {
  if (!remote) return;
  if (!LEASED.has(run.status)) remote.leases?.drop(run.id);
  remoteRowMoved(remote, run);
}

/** Keep a remote row in step with its run. */
function remoteRowMoved(remote: Pick<RemoteQueueSources, 'queue'>, run: TurnRun): void {
  if (run.queueMessageId === null) return;
  const row = remote.queue.get(run.queueMessageId);
  if (!row) return;
  if (run.status === 'started') remote.queue.markInTurn(row.id);
  else if (run.status === 'running' || run.status === 'cancelled') remote.queue.delivered(row.id);
  // Ended before its words were delivered (lost contact, or an earlier boot's
  // `started` run): the words come back as a draft, never sent by themselves.
  else if (run.status === 'ended' && run.deliveredAt === null) remote.queue.markRestored(row.id);
}
