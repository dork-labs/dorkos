/**
 * What the room runner decides before a room turn starts, for the same-room reply rule (spec
 * `fewer-asks` §8.2.1): whether every outside word the turn was shown is its room's own. The
 * agent's own earlier reply, written by this same seat chat, carries the chat's mark but is not a
 * second source: without that, every reply after the first (and the first after a restart) asked.
 * The same post from another chat of the agent still is one.
 */
import { describe, expect, it } from 'vitest';
import type { RoomContextData } from '@dorkos/shared/additional-context';
import type { RoomEntry } from '@dorkos/shared/room-schemas';
import { noteEntryMarks } from '../../core/turn-power/turn-levels.js';
import { shownWordsAllFromRoom } from '../limits/context-entries.js';

const ROOM = 'room-community';
const BO = 'author-bo';
const SEAT = 'bo-seat';

/** A post in the room, by its author and the chat that wrote it. */
function post(id: string, authorId: string, sessionId: string | null): RoomEntry {
  return { id, authorId, sessionId } as RoomEntry;
}

/** Ask the runner's question about a turn shown these posts as the agent's own recent ones. */
function verdict(entries: RoomEntry[], self: { authorId: string; sessionId?: string }): boolean {
  const store = {
    listEntriesByIds: (_roomId: string, ids: string[]) => entries.filter((e) => ids.includes(e.id)),
  };
  const context = { pending: [], ownRecent: entries.map((e) => ({ id: e.id })) };
  return shownWordsAllFromRoom({ store }, ROOM, [], context as unknown as RoomContextData, self);
}

describe('the words a room turn was shown (fewer asks §8.2.1)', () => {
  it('counts the agent’s own reply from this seat chat as the room’s own', () => {
    noteEntryMarks('reply-1', { outsider: true }, ROOM);
    expect(verdict([post('reply-1', BO, SEAT)], { authorId: BO, sessionId: SEAT })).toBe(true);
  });

  it('counts the agent’s marked post from another chat as a second source', () => {
    noteEntryMarks('reply-2', { outsider: true }, ROOM);
    const shown = [post('reply-2', BO, 'bo-other-chat')];
    expect(verdict(shown, { authorId: BO, sessionId: SEAT })).toBe(false);
    expect(verdict(shown, { authorId: BO })).toBe(false);
  });

  it('counts another author’s marked post, whatever chat wrote it', () => {
    noteEntryMarks('relay-1', { outsider: true }, ROOM);
    expect(verdict([post('relay-1', 'author-ana', SEAT)], { authorId: BO, sessionId: SEAT })).toBe(
      false
    );
  });
});
