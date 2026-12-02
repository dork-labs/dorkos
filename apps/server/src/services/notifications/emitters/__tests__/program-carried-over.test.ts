/**
 * The words of the owner's carried-over programs notice (DOR-5313): both its
 * rows stay true, and it never leaves the app.
 */
import { describe, expect, it } from 'vitest';
import { notificationEntry, resolvePerKind } from '../../notification-registry.js';

describe('the carried-over programs notice', () => {
  it('words the carried-over programs notice so both rows stay true (DOR-5313)', () => {
    const entry = notificationEntry('program.carried_over');
    const raised = { since: '2026-11-29T00:00:00Z', names: ['Nightly report'], total: 1 };
    const cleared = { ...raised, clearedAt: '2026-11-30T00:00:00.000Z' };
    const many = { ...raised, names: ['A', 'B‮x', 'C'], total: 5 };
    expect(entry.title(raised)).toBe('Nightly report kept access to all chats');
    expect(entry.title(many)).toBe('A, B?x, C and 2 more kept access to all chats');
    expect(entry.title(cleared)).toBe('Every program from before the update is set');
    // The spec's line, word for word (§8.5), and Review only while it stands.
    expect(entry.body?.(raised)).toBe(
      'These programs run at the lowest level and reach all chats. Change them in Settings.'
    );
    expect(entry.actions?.(raised)).toEqual([{ id: 'open', label: 'Review', style: 'primary' }]);
    expect(entry.actions?.(cleared)).toEqual([]);
    expect(entry.dedupeKey(raised)).toBe(entry.dedupeKey(cleared));
    expect(resolvePerKind(entry.relay, raised)).toBe('never');
  });
});
