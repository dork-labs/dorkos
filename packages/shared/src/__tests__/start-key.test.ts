/**
 * The start key's length (spec `one-wake-and-watchers` §5.2): a watcher's key,
 * `wake:watcher:<registrationId>/<eventId>` with the longest event id (128),
 * runs to 163 characters after its kind, so the turn port takes up to 167 and
 * no more.
 */
import { describe, expect, it } from 'vitest';
import { StartTurnInputSchema } from '../turn-port.js';

const INPUT = {
  sessionId: 'chat-demo-1',
  content: 'Hello',
  origin: { kind: 'watcher-wake' },
  tier: 'owner',
} as const;

/** A start under `wake:<rest>`, where `rest` is `length` characters long. */
const keyed = (length: number) =>
  StartTurnInputSchema.safeParse({ ...INPUT, startKey: `wake:${'k'.repeat(length)}` }).success;

describe('a start key', () => {
  it('takes a watcher’s longest key, 163 characters after its kind', () => {
    const registrationId = '01M9MYN4HNXQBEM422R20G6CJH';
    const startKey = `wake:watcher:${registrationId}/${'e'.repeat(128)}`;
    expect(startKey.length - 'wake:'.length).toBe(163);
    expect(StartTurnInputSchema.safeParse({ ...INPUT, startKey }).success).toBe(true);
  });

  it('refuses one past 167 characters after its kind', () => {
    expect(keyed(167)).toBe(true);
    expect(keyed(168)).toBe(false);
  });
});
