/**
 * The words of a chat's "background work stopped" line (DOR-3844): a person's
 * "Stop all background work", or DorkOS ending it itself, with why. Never
 * "stopped" when some of it may still be running.
 *
 * @module features/chat/ui/messaging/background-stop-words
 */
import type { ChatStopNotice } from '@dorkos/shared/chat-messages';

/** Why DorkOS ended it, as the end of the line. */
const WHY: Record<NonNullable<ChatStopNotice['ending']>, string> = {
  ceiling: 'after four hours',
  reclaim: 'to make room for another chat',
  pause: 'when the agent was paused',
  credits: 'when this computer was unlinked',
};

/** The line, and a second short block when some work may still run. */
export interface BackgroundStopWords {
  line: string;
  mayRemain?: string;
}

const MAY_REMAIN = 'Some may still be running.';

/** "2 background jobs", "1 background job", or "background work" without a count. */
function jobsOf(jobs: number | undefined): string {
  if (jobs === undefined) return 'background work';
  return jobs === 1 ? '1 background job' : `${jobs} background jobs`;
}

/**
 * The words for one background stop.
 *
 * @param notice - A stop with `background` set.
 */
export function backgroundStopWords(notice: ChatStopNotice): BackgroundStopWords {
  const ended = notice.background === 'ended';
  if (notice.ending === undefined) {
    return ended
      ? { line: 'Background work stopped' }
      : { line: 'Asked to stop background work.', mayRemain: MAY_REMAIN };
  }
  const what = jobsOf(notice.jobs);
  const why = WHY[notice.ending];
  return ended
    ? { line: `DorkOS stopped ${what} ${why}.` }
    : { line: `DorkOS asked ${what} to stop ${why}.`, mayRemain: MAY_REMAIN };
}
