/**
 * The copy of spec `one-wake-and-watchers` §8.4, word for word.
 */
import { describe, expect, it } from 'vitest';
import type { EndedWatch } from '@dorkos/shared/wake-schemas';
import { endedWatchLine, queuedWakeLine, waitingWakesLine, wakeFromLine } from '../wake-copy';

const ended = (endedBy: EndedWatch['endedBy']): EndedWatch => ({
  id: 'w1',
  appName: 'PR Watcher',
  label: 'PR #123 in acme/site',
  endedBy,
  endedAt: '2026-12-01T09:00:00.000Z',
});

describe('wake copy', () => {
  it('says each end the way §8.4 does', () => {
    expect(endedWatchLine(ended('deadline'))).toBe(
      'Stopped waiting on PR #123 in acme/site. It reached its time limit.'
    );
    expect(endedWatchLine(ended('person'))).toBe('You stopped waiting on PR #123 in acme/site.');
    expect(endedWatchLine(ended('app'))).toBe('PR Watcher stopped watching PR #123 in acme/site.');
    expect(endedWatchLine(ended('app_removed'))).toBe(
      'Stopped waiting on PR #123 in acme/site. PR Watcher was removed.'
    );
  });

  it('names a wake and a queued wake by its app', () => {
    expect(wakeFromLine('PR Watcher')).toBe('Wake from PR Watcher');
    expect(queuedWakeLine('PR Watcher')).toBe('Wake from PR Watcher, waiting for this turn to end');
  });

  it('counts waiting wakes, and says nothing for none', () => {
    expect(waitingWakesLine(0)).toBeNull();
    expect(waitingWakesLine(1)).toBe('1 wake waiting to run');
    expect(waitingWakesLine(3, 'paused')).toBe('3 wakes waiting to run · the agent is paused');
  });
});
