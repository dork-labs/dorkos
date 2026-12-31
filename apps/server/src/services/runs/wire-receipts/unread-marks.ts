/**
 * What the home does with an outside mark it did not write (spec
 * `space-computer-contract` §5.7; step W20): one it cannot read, one that names
 * no run it may name, one too old or ahead of its clock. The mark is still true, and the computer
 * keeps sending it, and starts that chat's turns marked, until it is answered.
 * So the home marks what it may be about instead, and takes it.
 *
 * - **It names a run or a chat of that computer's:** that chat is marked, and
 *   its run.
 * - **It names neither:** every chat bound to that computer is marked.
 *
 * Each chat is marked on its own. One whose row cannot keep the mark keeps it on
 * its last run instead, so it holds back neither the others nor what the computer
 * sends next. A chat none of whose runs can have reached a computer read nothing
 * there, and is passed over.
 *
 * It only ever adds, and only to that computer's own chats.
 *
 * @module services/runs/wire-receipts/unread-marks
 */
import { mayRaiseOutsideMark } from '@dorkos/shared/computer-records';
import { logger } from '../../../lib/logger.js';
import type { RunStore } from '../run-store.js';
import { addOutsiderMark, markLastRun, MarkNotKeptError } from '../turn-levels/run-marks.js';
import { isOwnedByHost } from './remote-owner.js';

/** The home's chats, for a mark whose record it did not write. */
export interface UnreadMarkPorts {
  /** Every chat bound to a computer, by its record's id. */
  chatsOn(hostId: string): string[];
  /** Keep the outside mark on a chat; throws when it cannot. */
  keep(sessionId: string): void;
}

/** A short text field of a body nobody could read. */
function textOf(body: unknown, field: 'runId' | 'chatId'): string | undefined {
  const value = (body as Record<string, unknown>)[field];
  return typeof value === 'string' && value.length <= 64 ? value : undefined;
}

/**
 * Settle a record the home did not write: nothing unless it may be an outside
 * mark. Call it in the transaction that answers the record as taken.
 *
 * @param store - The run store.
 * @param ports - The computer's chats, and what keeps a mark on one.
 * @param record - The record, as it came.
 * @param hostId - The computer it came on.
 * @returns Whether it was one, now settled.
 * @throws When the store itself fails: the computer sends it again.
 */
export function settleUnreadMark(
  store: RunStore,
  ports: UnreadMarkPorts | undefined,
  record: unknown,
  hostId: string
): boolean {
  if (!mayRaiseOutsideMark(record)) return false;
  if (!ports) throw new Error('Nothing keeps marks on a computer’s chats yet.');
  const runId = textOf(record, 'runId');
  const named = runId === undefined ? undefined : store.get(runId);
  const run = named && isOwnedByHost(named.ownerEpoch, hostId) ? named : undefined;
  const all = run ? [] : ports.chatsOn(hostId);
  const chatId = textOf(record, 'chatId');
  const chats = run
    ? [run.sessionId]
    : chatId !== undefined && all.includes(chatId)
      ? [chatId]
      : all;
  let passedOver = 0;
  for (const chat of chats) {
    try {
      store.transaction(() => {
        const live = store.liveRunOf(chat);
        for (const one of [run, live]) {
          if (one && isOwnedByHost(one.ownerEpoch, hostId)) addOutsiderMark(store, one.id);
        }
        ports.keep(chat);
      });
    } catch (error) {
      if (!(error instanceof MarkNotKeptError)) throw error;
      if (!markLastRun(store, chat)) passedOver += 1;
    }
  }
  logger.warn('[runs] an outside mark was not written, so what it may be about is marked', {
    hostId,
    chats: chats.length,
    passedOver,
    named: run !== undefined || chats !== all,
  });
  return true;
}
