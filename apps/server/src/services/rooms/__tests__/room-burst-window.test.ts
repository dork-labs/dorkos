/**
 * A channel burst becomes one turn, started once the burst goes quiet
 * (DOR-3398, room coordination item 1).
 *
 * Asked of {@link collectDueAt} alone: from T10b the burst is a saved waiting
 * run, and this rule is when the turn port may let its turn go. The window is a
 * clock property, and the dispatcher above it adds nothing to when it closes.
 */
import { describe, expect, it } from 'vitest';
import type { Room } from '@dorkos/shared/room-schemas';
import { collectDueAt, ROOM_BURST_MAX_WAIT_MS, ROOM_BURST_QUIET_MS } from '../room-collect.js';

const DEBOUNCE_MS = 500;
const channel: Pick<Room, 'kind'> = { kind: 'channel' };
const dm: Pick<Room, 'kind'> = { kind: 'dm' };
const windowOf = (quietMs?: number) => ({
  debounceMs: DEBOUNCE_MS,
  maxEntries: 20,
  ...(quietMs !== undefined ? { quietMs } : {}),
});

describe('channel burst window', () => {
  it('names the quiet window and its cap as constants', () => {
    expect(ROOM_BURST_QUIET_MS).toBe(20_000);
    expect(ROOM_BURST_MAX_WAIT_MS).toBe(60_000);
  });

  it('collapses 5 messages in 10s into one turn, 20s after the last', () => {
    // Messages at 0, 2.5, 5, 7.5 and 10 s: the turn goes 20 s after the last.
    const due = collectDueAt(
      channel,
      windowOf(ROOM_BURST_QUIET_MS),
      { first: 0, newest: 10_000 },
      5
    );
    expect(due).toBe(10_000 + ROOM_BURST_QUIET_MS);
  });

  it('never holds a turn back past the cap, however long the chatter lasts', () => {
    // A message every 10 s would slide forever; the cap closes it at 60 s.
    const due = collectDueAt(
      channel,
      windowOf(ROOM_BURST_QUIET_MS),
      { first: 0, newest: 50_000 },
      6
    );
    expect(due).toBe(ROOM_BURST_MAX_WAIT_MS);
  });

  it('leaves a DM on the fixed window', () => {
    expect(collectDueAt(dm, windowOf(ROOM_BURST_QUIET_MS), { first: 0, newest: 400 }, 2)).toBe(
      DEBOUNCE_MS
    );
  });

  it('keeps the fixed window when no quiet window is configured', () => {
    expect(collectDueAt(channel, windowOf(), { first: 0, newest: 0 }, 1)).toBe(DEBOUNCE_MS);
  });

  it('lets a full collection go at once', () => {
    expect(
      collectDueAt(channel, windowOf(ROOM_BURST_QUIET_MS), { first: 0, newest: 3_000 }, 20)
    ).toBe(3_000);
  });
});
