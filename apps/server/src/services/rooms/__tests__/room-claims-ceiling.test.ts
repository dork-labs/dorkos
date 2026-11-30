/**
 * The second ceiling as a count (DOR-2104): how many turns one agent may run in
 * its own directory at once, asked of the room's slots directly (T10b).
 *
 * The dispatcher's behaviour around it — holds, release, a limit moved while
 * turns are live — is covered end to end in `room-hold-elsewhere.test.ts`. This
 * pins the arithmetic that file cannot isolate: the boundary, the room ceiling
 * that no limit relaxes, and what a nonsense limit does.
 */
import { describe, it, expect } from 'vitest';
import { RoomSlots } from '../limits/room-slots.js';

const ANA = '/agents/ana';

/** Slots with one turn per room, in the order given (oldest first). */
function slotsIn(limit: number, ...rooms: Array<{ roomId: string; agentPath?: string }>) {
  let now = 0;
  const slots = new RoomSlots({ places: () => limit, freed: () => {}, now: () => (now += 1) });
  rooms.forEach(({ roomId, agentPath = ANA }, index) =>
    slots.take(`run-${index}`, { roomId, authorId: 'ana', agentPath })
  );
  return slots;
}

describe('RoomSlots — how many conversations one agent may work in at once', () => {
  it('at a limit of one, any turn in another room is in the way (the old behaviour)', () => {
    const busy = slotsIn(1, { roomId: 'a' }).busyWith('b', 'ana', ANA);
    expect(busy).toMatchObject({ where: 'elsewhere', blocking: { roomId: 'a' } });
  });

  it('at a limit of three, frees the agent until the third turn and holds at it', () => {
    expect(slotsIn(3, { roomId: 'a' }).busyWith('z', 'ana', ANA)).toBeNull();
    expect(slotsIn(3, { roomId: 'a' }, { roomId: 'b' }).busyWith('z', 'ana', ANA)).toBeNull();
    const busy = slotsIn(3, { roomId: 'a' }, { roomId: 'b' }, { roomId: 'c' }).busyWith(
      'z',
      'ana',
      ANA
    );
    // The oldest turn is the one named, because it has run longest.
    expect(busy).toMatchObject({ where: 'elsewhere', blocking: { roomId: 'a' } });
  });

  it('holds while the count is ABOVE the limit — a limit lowered under live turns', () => {
    const live = slotsIn(1, { roomId: 'a' }, { roomId: 'b' }, { roomId: 'c' });
    expect(live.busyWith('z', 'ana', ANA)?.where).toBe('elsewhere');
    expect(live.placesLeft(ANA, 'run-new')).toBe(-2);
  });

  it('never lets a second turn start in the same room, whatever the limit', () => {
    const slots = slotsIn(8, { roomId: 'a' });
    expect(slots.busyWith('a', 'ana', ANA)).toMatchObject({
      where: 'here',
      blocking: { roomId: 'a' },
    });
    expect(slots.holdTaken('a', 'ana', 'run-new')).toBe(true);
    // A slot is its run's own: taking it twice is one slot, and it is never in its own way.
    expect(slots.holdTaken('a', 'ana', 'run-0')).toBe(false);
    slots.take('run-0', { roomId: 'a', authorId: 'ana', agentPath: ANA });
    expect(slots.heldBy(ANA)).toBe(1);
  });

  it('counts only turns in this agent’s own directory', () => {
    expect(
      slotsIn(1, { roomId: 'a', agentPath: '/agents/bo' }).busyWith('b', 'ana', ANA)
    ).toBeNull();
  });

  it('reads a limit below one as one, so a bad value can only tighten the ceiling', () => {
    for (const limit of [0, -2, 0.5, Number.NaN]) {
      // One turn elsewhere is in the way…
      expect(slotsIn(limit, { roomId: 'a' }).busyWith('b', 'ana', ANA)?.where).toBe('elsewhere');
      // …and no turn at all is not: a bad value must not wedge the agent shut.
      expect(slotsIn(limit).busyWith('b', 'ana', ANA)).toBeNull();
    }
  });

  it('frees a slot once, and says whose it was', () => {
    const freed: string[] = [];
    const slots = new RoomSlots({ places: () => 1, freed: (holder) => freed.push(holder.roomId) });
    slots.take('run-0', { roomId: 'a', authorId: 'ana', agentPath: ANA });
    slots.release('run-0');
    slots.release('run-0');
    expect(freed).toEqual(['a']);
  });
});
