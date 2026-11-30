/**
 * The Inbox line when a mini app stopped on its own (DOR-4785): restarted, or
 * left off after stopping too often. Moved out of `notification-registry.test.ts`,
 * which holds the rows every kind shares.
 */
import { describe, it, expect } from 'vitest';
import {
  notificationEntry,
  resolvePerKind,
  type NotificationPayloads,
} from '../notification-registry.js';

describe('an extension that stopped on its own (DOR-4785)', () => {
  const entry = notificationEntry('extension.stopped');
  const restarting: NotificationPayloads['extension.stopped'] = {
    extensionId: 'people',
    name: 'People',
    reason: 'server_unresponsive',
    state: 'restarting',
    stoppedAt: '2026-11-19T10:00:00.000Z',
  };
  const off = {
    ...restarting,
    state: 'off' as const,
    stoppedAt: '2026-11-19T10:05:00.000Z',
    stops: 3,
    windowMinutes: 10,
  };
  const reasons = ['server_unresponsive', 'server_crashed', 'server_out_of_memory'] as const;
  const words = (text: string | undefined) => (text ?? '').split(/\s+/).filter(Boolean).length;

  it('says DorkOS restarted it, by name and reason, quietly and with nothing to press', () => {
    expect(reasons.map((reason) => entry.title({ ...restarting, reason }))).toEqual([
      'The People app stopped responding. DorkOS is restarting it.',
      'The People app stopped unexpectedly. DorkOS is restarting it.',
      'The People app ran out of memory. DorkOS is restarting it.',
    ]);
    expect(entry.body?.(restarting)).toBeUndefined();
    expect(resolvePerKind(entry.tier, restarting)).toBe('quiet');
    expect(entry.actions?.(restarting)).toEqual([]);
  });

  it('calls it an app, so a name like People never reads as humans, and never says "app app"', () => {
    expect(entry.title({ ...off, name: 'Notes' })).toBe('The Notes app is off');
    expect(entry.title({ ...off, name: 'Budget App' })).toBe('The Budget App is off');
    expect(entry.title({ ...restarting, name: 'Budget App' })).toBe(
      'The Budget App stopped responding. DorkOS is restarting it.'
    );
  });

  it('says it is off once DorkOS gave up, how often it stopped, and offers Restart', () => {
    expect(entry.title(off)).toBe('The People app is off');
    expect(reasons.map((reason) => entry.body?.({ ...off, reason }))).toEqual([
      'It stopped 3 times in 10 minutes, so DorkOS left it off.',
      'It stopped 3 times in 10 minutes, so DorkOS left it off.',
      'It stopped 3 times in 10 minutes, so DorkOS left it off.',
    ]);
    expect(resolvePerKind(entry.tier, off)).toBe('notable');
    expect(entry.actions?.(off)).toEqual([
      { id: 'restart-extension', label: 'Restart', style: 'primary' },
    ]);
  });

  it('keeps every block within 15 words', () => {
    for (const reason of reasons) {
      for (const p of [
        { ...restarting, reason },
        { ...off, reason },
      ]) {
        expect(words(entry.title(p))).toBeLessThanOrEqual(15);
        expect(words(entry.body?.(p))).toBeLessThanOrEqual(15);
      }
    }
  });

  it('never leaves the app', () => {
    expect(resolvePerKind(entry.relay, restarting)).toBe('never');
    expect(resolvePerKind(entry.relay, off)).toBe('never');
    expect(entry.storage).toBe('event');
  });

  it('files both rows under the app, one restart row per app, and one off row per give-up', () => {
    expect(entry.locate(restarting).subjectId).toBe('extension:people');
    expect(entry.locate(off).subjectId).toBe('extension:people');
    // Every later restart of the same app inside the window is the same row.
    expect(entry.dedupeKey({ ...restarting, stoppedAt: '2026-11-19T10:01:00.000Z' })).toBe(
      entry.dedupeKey(restarting)
    );
    expect(entry.dedupeKey(off)).not.toBe(entry.dedupeKey(restarting));
    expect(entry.dedupeKey({ ...off, stoppedAt: '2026-11-19T11:00:00.000Z' })).not.toBe(
      entry.dedupeKey(off)
    );
    expect(entry.dedupeKey({ ...restarting, extensionId: 'flow' })).not.toBe(
      entry.dedupeKey(restarting)
    );
  });
});
