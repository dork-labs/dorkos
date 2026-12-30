import { useCallback, useEffect, useState } from 'react';
import { CountPill, formatPillCount } from '@dork-labs/ui';
import { request } from '../api.js';

/** How often a moderator's page looks for new flags while it stays open. */
const REFRESH_MS = 60_000;

const CHANGED_EVENT = 'dorkos:space-reports-changed';

/** Tell every count on the page to read the queue again, after a report was resolved. */
export function announceReportsChanged(): void {
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

/**
 * Run `read` on open, on a timer, when the tab comes back, and when a report here is resolved, so
 * every place that shows reports is as fresh as the count. A hidden tab never reads.
 *
 * @param enabled - False for anyone who may not read the queue, who then never asks.
 * @param read - Reads the reports and keeps what it needs; it handles its own failure.
 */
export function useReportsRefresh(enabled: boolean, read: () => Promise<void>): void {
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => {
      if (document.visibilityState !== 'hidden') void read();
    };
    const first = setTimeout(refresh, 0);
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener(CHANGED_EVENT, refresh);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener(CHANGED_EVENT, refresh);
    };
  }, [enabled, read]);
}

/**
 * How many flags of messages and people wait for this moderator, kept fresh by
 * {@link useReportsRefresh}. A failed read keeps the last count; the queue itself is
 * where a failure is shown.
 *
 * @param enabled - False for anyone who may not read the queue, who then never asks.
 * @returns The open reports this person can resolve, up to one page of each kind.
 */
export function useOpenReportCount(enabled: boolean): number {
  const [count, setCount] = useState(0);
  const read = useCallback(async () => {
    try {
      const [messages, people] = await Promise.all(
        ['/api/v1/reports?status=open', '/api/v1/member-reports?status=open'].map((path) =>
          request<{ reports: unknown[] }>(path)
        )
      );
      setCount(messages!.reports.length + people!.reports.length);
    } catch {
      // Keep the last count.
    }
  }, []);
  useReportsRefresh(enabled, read);
  return enabled ? count : 0;
}

/** What a count reads as: exact up to the cap, then `99+`. */
export function openReportLabel(count: number): string {
  return formatPillCount(count);
}

/**
 * A count of flagged messages and people beside what opens them: the shared neutral `CountPill`,
 * the same chip the app draws. On a selected tab it takes that tab's own text color. Nothing when
 * there are none.
 */
export function OpenReportBadge({ count, selected }: { count: number; selected?: boolean }) {
  return (
    <CountPill
      count={count}
      tone="neutral"
      label={`${openReportLabel(count)} flagged`}
      className={selected ? 'ml-1 bg-current/20 text-inherit' : 'ml-1'}
    />
  );
}

/** The count of what is flagged, for a place only moderators see, reading it for itself. */
export function OpenReportCount({ selected }: { selected?: boolean }) {
  return <OpenReportBadge count={useOpenReportCount(true)} selected={selected} />;
}
