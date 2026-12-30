/**
 * Upkeep of the queue outside a turn: sweeping the queues of sessions that have
 * gone away, listing a queue, disarming a removed message, and suspending a
 * stopped host's protected dispatches.
 *
 * @module services/session/message-dispatcher/queue-upkeep
 */
import { remoteQueueFor } from '../remote-queue/remote-queue-seat.js';
import { isExtensionClientId } from '@dorkos/shared/extension-id';
import type { QueuedMessage } from '@dorkos/shared/schemas';
import {
  getMessageQueueStore,
  setQueuedWaitingOn,
  toQueuedMessage,
} from '../message-queue-store.js';
import {
  forgetSessionAliases,
  primaryOf,
  projectorFor,
  queueKeyOf,
} from '../resolution/session-key-registry.js';
import { getStagedContextStore } from '../staged-context-store.js';
import { deleteTurnContextForSessions } from '../turn-context/record-turn-context.js';
import { forgetContextWarning } from '../agent-compaction/context-warning.js';
import { forgetTurnCutoff } from '../turn-cutoff/turn-cutoff.js';
import { forgetTimersStopped } from '../turn-cutoff/timers-stopped.js';
import { forgetBackgroundStopped } from '../turn-cutoff/background-stopped.js';
import { logger } from '../../../lib/logger.js';
import { isChatClientId } from '@dorkos/shared/chat-client-id';
import {
  emitLifecycle,
  inFlight,
  launching,
  orphanedSessions,
  pending,
  pendingCompactions,
  sweptWhileLaunching,
} from './state.js';
import { dropCompaction } from './agent-compaction.js';
import { forgetSlotWait, sentOverADayAgo } from './slot-hold.js';
import type { WaitReasonOf } from './types.js';

/**
 * How many session ids the orphan sweep hands to one `DELETE ... IN (...)`.
 *
 * SQLite's compiled-in variable ceiling is ~32k and every id is one variable, so
 * a fleet with more orphans than that would fail the whole delete rather than
 * some of it. 500 is far below the ceiling and still one statement per 500
 * sessions.
 */
export const SWEEP_CHUNK_SIZE = 500;

/**
 * Record that the fleet has reported a session gone, so the sweep can reclaim
 * whatever it left queued.
 *
 * Keyed on ORPHANING — the session no longer exists as far as any runtime is
 * concerned — and deliberately NOT on in-memory eviction. An evicted session is
 * still perfectly real: it comes back the moment somebody opens it, and its
 * queue must come back with it.
 *
 * @param sessionId - The session the fleet reported removed
 */
export function noteSessionOrphaned(sessionId: string): void {
  orphanedSessions.add(primaryOf(sessionId));
}

/**
 * Delete the queued messages of every session that has gone away, and report
 * how many rows went.
 *
 * Called on the existing health-check cadence rather than on its own timer. A
 * session that has come back to life since it was reported gone is spared: the
 * report is a signal, not a verdict, and dropping somebody's queued words
 * because a watcher blinked is the one outcome worth guarding against.
 *
 * @param opts.isLive - Answers "is this session alive after all?"; defaults to
 *   asking the projector registry
 */
export function sweepOrphanedMessageQueues(opts?: {
  isLive?: (sessionId: string) => boolean;
}): number {
  if (orphanedSessions.size === 0) return 0;
  const isLive = opts?.isLive ?? ((id: string) => projectorFor(id) !== undefined);
  const candidates = [...orphanedSessions];
  orphanedSessions.clear();
  const doomed = candidates.filter((id) => !isLive(id) && !inFlight.has(id));
  const store = getMessageQueueStore();
  const staged = getStagedContextStore();
  let removed = 0;
  for (let i = 0; i < doomed.length; i += SWEEP_CHUNK_SIZE) {
    const chunk = doomed.slice(i, i + SWEEP_CHUNK_SIZE).map(queueKeyOf);
    // Named before they go, so a sender waiting on one hears it will never run,
    // and so an armed entry cannot fire a row that no longer exists.
    const gone = chunk.flatMap((id) => store?.list(id) ?? []);
    removed += store?.deleteForSessions(chunk) ?? 0;
    for (const row of gone) {
      setQueuedWaitingOn(row.id, undefined);
      if (launching.has(row.id)) {
        sweptWhileLaunching.add(row.id);
        continue;
      }
      const entry = pending.get(row.id);
      pending.delete(row.id);
      emitLifecycle({ phase: 'dropped', messageId: row.id, reason: 'session_gone' });
      if (entry) {
        clearTimeout(entry.timer);
        entry.abandon();
      }
    }
    // Held staged words go with the queue: same reason, same beat. A session
    // nobody can open again will never dispatch, so its hold can only sit there
    // for the life of the install.
    staged?.deleteForSessions(chunk);
    // So does the record of what its turns were sent, and any text only it held
    // (Security, Nov 8). Both ids: the record follows the canonical one.
    deleteTurnContextForSessions([
      ...new Set([...doomed.slice(i, i + SWEEP_CHUNK_SIZE), ...chunk]),
    ]);
  }
  // So does a summary the agent asked for: there is no conversation left to summarize.
  for (const id of doomed) {
    const compaction = pendingCompactions.get(id);
    if (compaction) dropCompaction(id, compaction, 'its session went away');
    forgetContextWarning(id);
    forgetTurnCutoff(id);
    forgetTimersStopped(id);
    forgetBackgroundStopped(id);
  }
  // The rename bookkeeping goes with them. Two entries are added per renamed
  // session and nothing has ever removed one, so a long-lived server accumulates
  // a pair for every session it ever started — small, but unbounded, and the
  // sweep is the one place that already knows a session is gone for good.
  for (const id of doomed) forgetSessionAliases(id);
  if (removed > 0) {
    logger.info('[MessageDispatcher] swept queued messages of vanished sessions', {
      sessions: doomed.length,
      rows: removed,
    });
  }
  return removed;
}

/**
 * Resume every chat holding a message another chat queued that nothing in this
 * process will run, and report how many were resumed.
 *
 * Rows survive a restart; the entries that run them do not. Until this ran at
 * boot and on the health-check cadence, only a NEWER message to the same chat
 * re-armed them, so an idle chat's messages sat for days while their senders
 * read "queued" (DOR-3287). Only rows another chat or a mini app sent: nobody
 * is watching those to notice, while a person's own leftover rows are in their
 * composer. A mini app's rows are adopted only by a resume that asks for them
 * (`orFromApps`, DOR-5232).
 *
 * A person's words that were waiting for a free agent program are the
 * exception: they were only waiting their place in line, so every row of that
 * chat is resumed, in the order they were sent. Words a pause held for the
 * person's own Send stay where they are, and so do words sent over a day ago.
 *
 * A chat the launch gate holds (spec `turns-survive-restarts` §7.5) is still
 * resumed: its rows are parked, and the adoption that parks them asks the gate
 * before it pumps, so nothing launches until the gate clears and wakes it.
 *
 * One at a time, so a boot with many such chats does not resolve every runtime
 * at once, and one chat that cannot be resumed never stops the rest. The log
 * line names each chat it resumed by the first 8 characters of its id, so a
 * person reading the log can tell which ones ran (DOR-4329).
 *
 * @param opts.resume - Re-arms one chat's queue (resolves its runtime and adopts its rows);
 *   `everyRow` when a person's rows are resumed too
 * @param opts.waitReasonOf - What the turn of a row waits for, as its run says
 * @returns How many chats were resumed
 */
export async function rearmChatQueues(opts: {
  resume: (sessionId: string, everyRow: boolean) => void | Promise<void>;
  waitReasonOf?: WaitReasonOf;
}): Promise<number> {
  const store = getMessageQueueStore();
  if (!store) return 0;
  const resumedChats: string[] = [];
  for (const sessionId of store.listSessionIds()) {
    const stranded = store
      .list(sessionId)
      .filter((row) => !pending.has(row.id) && !launching.has(row.id));
    const nobodyWatches = (row: { enqueuedBy: string }): boolean =>
      isChatClientId(row.enqueuedBy) || isExtensionClientId(row.enqueuedBy);
    // Typed words go ahead of other chats' messages, so theirs is the row that waits.
    // Only the first typed row asks for a program, so an old one there speaks for newer ones.
    const typed = stranded.filter((row) => !nobodyWatches(row));
    const everyRow =
      typed.some((row) => opts.waitReasonOf?.(row.id) === 'machine_full') &&
      typed.some((row) => !sentOverADayAgo(row) && opts.waitReasonOf?.(row.id) !== 'paused');
    if (!everyRow && !stranded.some(nobodyWatches)) continue;
    try {
      await opts.resume(sessionId, everyRow);
      resumedChats.push(sessionId.slice(0, 8));
    } catch (err) {
      logger.warn('[MessageDispatcher] could not resume a chat’s queued messages', {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (resumedChats.length > 0) {
    logger.info('[MessageDispatcher] resumed chats whose queued messages nothing was running', {
      sessions: resumedChats.length,
      chats: resumedChats,
    });
  }
  return resumedChats.length;
}

/**
 * A session's queue as every client sees it — the head first, restored
 * drafts included and flagged (spec `turns-survive-restarts` §4.6).
 *
 * @param sessionId - The session to read
 */
export function listQueuedMessages(sessionId: string): QueuedMessage[] {
  const remote = remoteQueueFor(sessionId);
  if (remote) return remote.list(sessionId);
  return (getMessageQueueStore()?.listShown(queueKeyOf(sessionId)) ?? []).map(toQueuedMessage);
}

/**
 * Disarm the pending dispatch of a message somebody took off the queue.
 *
 * The dispatcher owns the pending set, so removing a row without telling it
 * would leave the message armed: it would fire anyway one turn boundary later,
 * which is the worst possible reading of a Remove. Called by
 * {@link cancelQueuedMessage}, which owns the row half of the same act.
 *
 * @param messageId - The server-minted message id
 * @returns True when a dispatch was armed and is now cancelled
 */
export function cancelPendingDispatch(messageId: string): boolean {
  // A launch already under way is NOT dropped here: its turn may still start,
  // and if it does not, `returnToQueue` finds no row and reports the drop and
  // settles the caller itself. Saying "removed" now could be followed by the
  // same message's `started`.
  if (launching.has(messageId)) return false;
  // Reported whether or not an entry was armed: a row adopted by nobody yet
  // (after a restart) is removed just as surely, and its sender is owed the
  // same answer.
  emitLifecycle({ phase: 'dropped', messageId, reason: 'removed' });
  const entry = pending.get(messageId);
  if (!entry) return false;
  clearTimeout(entry.timer);
  pending.delete(messageId);
  forgetSlotWait(messageId);
  entry.abandon();
  return true;
}
