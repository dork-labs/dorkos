import { describe, expect, it } from 'vitest';
import { mergedSender, senderCounts } from '../merged-holds.js';

describe('who a chat’s row says wrote on its connection', () => {
  it('counts a value this version does not know', () => {
    expect(senderCounts('from-a-newer-version')).toBe('always');
    expect(mergedSender('from-a-newer-version' as never, 'vouched')).toBe('carried');
  });

  it('keeps carried words when two rows are joined', () => {
    expect(mergedSender('carried', 'stranger')).toBe('carried');
    expect(mergedSender(null, 'carried')).toBe('carried');
  });
});
