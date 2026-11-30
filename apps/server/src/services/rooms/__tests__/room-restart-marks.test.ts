/**
 * After a restart, what the room shows for a message still owed an answer
 * comes back (T10b-2, spec turns-survive-restarts §3.10): the 👀 on the
 * person's message and the held indicator, for a trigger waiting behind
 * another room's turn across the restart. Boot clears every recent agent 👀
 * first (`clearStaleReceipts`), so the marks are exactly the owed ones.
 */
import { describe, expect, it } from 'vitest';
import { ROOM_RECEIPT_EMOJI, type RoomEvent } from '@dorkos/shared/room-schemas';
import { clearStaleReceipts } from '../receipts/turn-receipts.js';
import { gatedRunner, settleUntil } from './room-test-harness.js';
import { boot, hops } from './room-waiting-runs.fixtures.js';

describe('a trigger waiting across a restart', () => {
  it('gets its 👀 and its held indicator back on the next boot', async () => {
    const runner = gatedRunner();
    const before = boot(runner, { count: 2 });
    const [a, b] = before.rooms as [(typeof before.rooms)[0], (typeof before.rooms)[0]];
    before.ask(a, '@ana is the build green?');
    await settleUntil(() => runner.holdsFor(before.ana) === 1, 'Ana mid-turn in A');
    const asked = before.ask(b, '@ana and the docs?');
    await hops();
    const eyes = () =>
      before.h.service
        .reactionsFor(b.id, asked.id)
        .filter((reaction) => reaction.emoji === ROOM_RECEIPT_EMOJI)
        .flatMap((reaction) => reaction.authorIds ?? []);
    expect(eyes()).toEqual([before.ana]);
    // The process dies; the next one sweeps the 👀 a restart left, then boots.
    before.h.record.worker.stop();
    clearStaleReceipts(before.h.reactions);
    expect(eyes()).toEqual([]);
    const after = boot(gatedRunner(), { db: before.h.db, rooms: [a, b] });
    expect(eyes()).toEqual([after.ana]);
    // The held indicator names the room in the way; restoring again repeats it, once.
    const published: Array<{ roomId: string; event: RoomEvent }> = [];
    const deliver = after.h.service.stream.publish.bind(after.h.service.stream);
    after.h.service.stream.publish = (roomId, event) => {
      published.push({ roomId, event });
      deliver(roomId, event);
    };
    after.h.record.rebuildRoomSlots();
    const held = published
      .map(({ roomId, event }) => (roomId === b.id && event.type === 'signal' ? event : null))
      .filter((event) => event !== null && event.authorId === after.ana);
    expect(held.at(-1)).toMatchObject({ state: 'held', heldBehind: { roomId: a.id } });
    expect(eyes()).toEqual([after.ana]);
  });
});
