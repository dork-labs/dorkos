/** The words of a "background work stopped" line (DOR-3844). */
import { describe, expect, it } from 'vitest';
import type { ChatStopNotice } from '@dorkos/shared/chat-messages';
import { backgroundStopWords } from '../background-stop-words';

const notice = (over: Partial<ChatStopNotice>): ChatStopNotice => ({
  id: 'background-end-1',
  at: '2026-11-30T21:00:00.000Z',
  background: 'ended',
  ...over,
});

describe('backgroundStopWords', () => {
  it.each([
    ['ceiling', 2, 'DorkOS stopped 2 background jobs after four hours.'],
    ['reclaim', 1, 'DorkOS stopped 1 background job to make room for another chat.'],
    ['pause', 3, 'DorkOS stopped 3 background jobs when the agent was paused.'],
    ['credits', 2, 'DorkOS stopped 2 background jobs when this computer was unlinked.'],
  ] as const)('names why DorkOS stopped it (%s)', (ending, jobs, line) => {
    expect(backgroundStopWords(notice({ ending, jobs }))).toEqual({ line });
  });

  it('never says "stopped" when some may still run', () => {
    const words = backgroundStopWords(
      notice({ background: 'may-remain', ending: 'credits', jobs: 2 })
    );
    expect(words).toEqual({
      line: 'DorkOS asked 2 background jobs to stop when this computer was unlinked.',
      mayRemain: 'Some may still be running.',
    });
    expect(words.line).not.toMatch(/stopped/);
  });

  it('keeps a person’s Stop all line as it was', () => {
    expect(backgroundStopWords(notice({}))).toEqual({ line: 'Background work stopped' });
    expect(backgroundStopWords(notice({ background: 'may-remain' }))).toEqual({
      line: 'Asked to stop background work.',
      mayRemain: 'Some may still be running.',
    });
  });
});
