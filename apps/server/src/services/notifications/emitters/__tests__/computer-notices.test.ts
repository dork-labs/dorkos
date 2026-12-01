/**
 * The "another copy" notice's words (spec `space-computer-contract` §4.4, W7),
 * pinned: it names the harmless causes first, so it does not alarm, and still
 * says what to do when there was no such cause.
 */
import { describe, expect, it } from 'vitest';
import { notificationEntry } from '../../notification-registry.js';

describe('the another-copy notice', () => {
  it('names the computer, then the harmless causes, then what to do otherwise', () => {
    const entry = notificationEntry('computer.duplicate');
    const payload = { hostId: 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YM9J', name: 'Build box' };
    expect(entry.title(payload)).toBe('Another copy of Build box tried to connect');
    expect(entry.body?.(payload)).toBe(
      'If you just upgraded it or changed networks, ignore this. If not, link it again.'
    );
  });
});
