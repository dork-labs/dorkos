/**
 * The report outbox as the outbox worker hands its rows back (spec `turns-survive-restarts`
 * §6.2, §7.3 step 6, DOR-5217). Startup registers it as the `report_to_parent` owner.
 *
 * - `resume`: a waiting report whose effect this boot now holds is looked at again (its recheck
 *   or retry fell due) or, when this boot never had it, carried out as recovery would.
 * - `interrupted`: a claimed delivery whose boot died ends `interrupted`, never replayed.
 * - `expired`: a waiting report past its deadline ends `declined`.
 *
 * Each end leaves its Inbox notice ready; it goes out once the worker's write has committed.
 *
 * @module services/conversations/chat-messages/report-back/report-lease-owner
 */
import { logError, logger } from '../../../../lib/logger.js';
import type { ReportOutboxStore } from '../../../rooms/handoff/outbox/report-outbox-store.js';
import type { ChatReportBack } from '../chat-report-back.js';

/** The `report_to_parent` owner the worker calls (`runs/effects/handlers/room-outboxes.ts`). */
export interface ReportLeaseOwner {
  resume(rowId: string): 'taken' | 'settled' | 'later';
  interrupted(rowId: string): void;
  expired(rowId: string): void;
}

type Back = Pick<ChatReportBack, 'replaySaved' | 'recheckSaved' | 'flushNotices'>;

/**
 * The report outbox's owner.
 *
 * @param back - This boot's report-back, read at call time: its lifetime is the chat service's.
 * @param journalOf - The report store, read at call time.
 */
export function reportLeaseOwner(
  back: () => Back | undefined,
  journalOf: () => Pick<ReportOutboxStore, 'get' | 'endGone'> | undefined
): ReportLeaseOwner {
  const end = (rowId: string, how: 'interrupted' | 'expired') => {
    journalOf()?.endGone(rowId, how, Date.now());
    setImmediate(() => void back()?.flushNotices()).unref?.();
  };
  return {
    resume(rowId) {
      const current = back();
      const journal = journalOf();
      if (!current || !journal) return 'later';
      const row = journal.get(rowId);
      if (row?.state === 'dispatching' || row?.state === 'running') {
        // A claim is never handed back (§6.2, rule 2); one found here ends as a dead boot's would.
        end(rowId, 'interrupted');
        return 'settled';
      }
      if (row?.state !== 'collecting' && row?.state !== 'deferred' && row?.state !== 'ready')
        return 'settled';
      if (current.recheckSaved(row)) return 'taken';
      void current.replaySaved(row).catch((error: unknown) =>
        logger.warn('[chat report-back] a saved report could not be resumed', {
          reportId: rowId,
          ...logError(error),
        })
      );
      return 'taken';
    },
    interrupted: (rowId) => end(rowId, 'interrupted'),
    expired: (rowId) => end(rowId, 'expired'),
  };
}
