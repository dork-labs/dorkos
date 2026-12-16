/**
 * The accounts an automatic move left and went on (DOR-5190), for a chat's
 * "Continued from" and "Continued on" lines. The run record keeps them: the
 * run an account move carried into its new chat says which chat it left, the
 * two accounts and why (`endingDetail.continuedFrom`).
 *
 * @module services/runs/account-move-of
 */
import type { ChatLinkAccounts } from '@dorkos/shared/chat-links';
import { logger } from '../../lib/logger.js';
import { getRunRecord } from './index.js';
import type { RunStore } from './run-store.js';

/** A name kept from the move, or `null`: one that reads as an email never leaves here. */
function shownLabel(label: string | null): string | null {
  return label && !label.includes('@') ? label : null;
}

/**
 * The accounts the move from `fromChatId` into `chatId` left and went on, read
 * from the chat's runs: the run the move carried there names them, and the
 * chat it left.
 *
 * @param store - The run record.
 * @param chatId - The chat an account move made.
 * @param fromChatId - The chat the move left, as the link names it.
 * @returns The accounts by registry id, their names then, and why, or
 *   `undefined` when no run says.
 * @internal Exported for testing.
 */
export function accountMoveIn(
  store: Pick<RunStore, 'listForChat'>,
  chatId: string,
  fromChatId: string
): ChatLinkAccounts | undefined {
  // A chat's runs are few; the store has no narrower read, and run-store.ts is at its size cap.
  for (const run of store.listForChat(chatId)) {
    const moved = run.endingDetail.continuedFrom;
    if (moved?.chat !== fromChatId) continue;
    return {
      from: moved.from.id,
      to: moved.to.id,
      fromLabel: shownLabel(moved.from.label),
      toLabel: shownLabel(moved.to.label),
      reason: moved.why,
    };
  }
  return undefined;
}

/**
 * {@link accountMoveIn} over the installed run record. `undefined` before
 * startup wired it, and when it cannot be read: the line then names no account.
 *
 * @param chatId - The chat an account move made.
 * @param fromChatId - The chat the move left.
 */
export function accountMoveInto(chatId: string, fromChatId: string): ChatLinkAccounts | undefined {
  const record = getRunRecord();
  if (!record) return undefined;
  try {
    return accountMoveIn(record.store, chatId, fromChatId);
  } catch (err) {
    logger.warn('[runs] could not read the accounts a chat moved between', {
      chatId,
      error: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}
