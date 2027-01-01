/**
 * A rename another computer reports in a chat with no run it knows (step W20 S4a), as the receiver
 * treats it: **it is answered as taken only once its new id is tied to that computer.** Until then
 * the computer keeps it, starts the new id's turns marked, and sends it again. So one the home could
 * not read, write or place yet is never let go, however old it is.
 *
 * @module services/runs/wire-receipts/renames
 */
import type { RecordsPutCall, RunFactCall } from '@dorkos/shared/wire/records';
import { SendAgainLaterError } from '../remote-runs/remote-facts.js';
import type { UnreadMarkPorts } from './unread-marks.js';

/**
 * A rename that is not taken yet: the computer sends it again, and waits longer each time, unless
 * `askAgainSoon` says the answer is on its way.
 */
export class RenameWaitsError extends SendAgainLaterError {
  /**
   * Refuse nothing: the rename only waits.
   *
   * @param why - Why, for the log only.
   * @param markOld - Marks the old chat instead. It runs once all this report began is undone.
   * @param askAgainSoon - Whether only a lookup that ends by itself is waited for.
   */
  constructor(
    readonly why: string,
    readonly markOld?: () => void,
    readonly askAgainSoon = false
  ) {
    super('That chat’s new id can not be taken yet. Send it again later.');
    this.name = 'RenameWaitsError';
  }
}

/**
 * Whether a report is such a rename, by its kind alone: one nobody can read is one still.
 *
 * @param report - The report, as the frame carried it.
 */
export function isRunlessRename(report: RecordsPutCall | RunFactCall): boolean {
  if (report.op !== 'records.put') return false;
  const record = report.record as { kind?: unknown } | null;
  return typeof record === 'object' && record?.kind === 'runless_rename';
}

/**
 * What a rename the home could not write comes to: its old chat is marked, when it is that
 * computer's, and the rename waits.
 *
 * @param record - The record, as it came.
 * @param hostId - The computer it came on.
 * @param ports - That computer's chats, and what keeps a mark on one.
 * @param why - Why it was not written.
 */
export function unwrittenRename(
  record: unknown,
  hostId: string,
  ports: UnreadMarkPorts | undefined,
  why: string
): RenameWaitsError {
  const from = (record as { fromChatId?: unknown }).fromChatId;
  if (!ports || typeof from !== 'string' || !ports.chatsOn(hostId).includes(from)) {
    return new RenameWaitsError(why);
  }
  return new RenameWaitsError(why, () => ports.keep(from));
}
