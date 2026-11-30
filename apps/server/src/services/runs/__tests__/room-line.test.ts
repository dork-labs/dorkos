/**
 * A room trigger's waiting run on the space face (T10b, spec
 * turns-survive-restarts §3.10): one waiting run for each room and member, the
 * entries it holds, its pick, its place in the agent's line, and its move to a
 * new seat. Over the real record and outbox on a test database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { createRunRecord, type RoomHold, type RunRecord } from '../index.js';
import type { RoomSlotHolder, RoomSlotSeat } from '../room-admission.js';
import { StartPayloadSchema } from '../effects/start-payload.js';

const ANA = '/agents/ana';

let record: RunRecord;
let clock: number;

beforeEach(() => {
  clock = Date.parse('2026-11-29T10:00:00.000Z');
  record = createRunRecord(createTestDb(), {
    epoch: '01BXXR00MRUN0000000000000A',
    now: () => clock,
  });
});

/** A hold for one room and member, with its first entry. */
function holdOf(roomId: string, entryId = `${roomId}-e1`, agentPath = ANA): RoomHold {
  return {
    roomId,
    authorId: 'ana',
    agentPath,
    displayName: 'Ana',
    firstEntryId: entryId,
    firstAt: clock,
    triggers: [
      { entryId, reason: 'mention', depth: 0, engaged: null, duringTurn: false, at: clock },
    ],
    parked: false,
  };
}

function save(roomId: string, opts: { availableAt?: number; agentPath?: string } = {}) {
  return record.line.save({
    sessionId: crypto.randomUUID(),
    hold: holdOf(roomId, `${roomId}-e1`, opts.agentPath),
    notAfter: clock + 60 * 60_000,
    availableAt: opts.availableAt ?? clock,
  });
}

function trigger(entryId: string) {
  return { entryId, reason: 'mention', depth: 0, engaged: null, duringTurn: false, at: clock };
}

describe('a room trigger is one waiting run for each room and member', () => {
  it('two entries make one waiting run, the second joined to the first', () => {
    const run = save('room-a');
    expect(record.line.openFor('room-a', 'ana')?.run.id).toBe(run.id);
    expect(record.line.addTrigger(run.id, trigger('room-a-e2'), { keep: 20, dueAt: clock })).toBe(
      true
    );
    const hold = record.line.holdOf(run.id)!;
    expect(hold.triggers.map((t) => t.entryId)).toEqual(['room-a-e1', 'room-a-e2']);
    // The first entry's id stays the run's, for the held indicator.
    expect(hold.firstEntryId).toBe('room-a-e1');
    expect(record.store.waitingPlaced()).toHaveLength(1);
  });

  it('is saved with no words: its source names the room and the member', () => {
    const run = save('room-a');
    expect(run).toMatchObject({
      status: 'queued',
      sourceRef: 'room-trigger:room-a:ana',
      origin: { kind: 'room' },
      agentPlace: 1,
    });
    const start = StartPayloadSchema.parse(record.effects.openStartOf(run.id)?.payload);
    expect(start.roomTrigger?.roomId).toBe('room-a');
  });

  it('an entry after the pick opens no second entry on it: it is refused, to open a new run', () => {
    const run = save('room-a');
    expect(record.line.pick(run.id, 'room-a-e1')).toBe('room-a-e1');
    expect(record.line.addTrigger(run.id, trigger('room-a-e2'), { keep: 20, dueAt: clock })).toBe(
      false
    );
    expect(record.line.openFor('room-a', 'ana')).toBeUndefined();
    expect(record.line.holdOf(run.id)!.triggers).toHaveLength(1);
  });

  it('a repeated pick reads the first one', () => {
    const run = save('room-a');
    record.line.addTrigger(run.id, trigger('room-a-e2'), { keep: 20, dueAt: clock });
    expect(record.line.pick(run.id, 'room-a-e2')).toBe('room-a-e2');
    expect(record.line.pick(run.id, 'room-a-e1')).toBe('room-a-e2');
  });

  it('moves when it falls due with the entry it joins, in the same write', () => {
    const run = save('room-a', { availableAt: clock + 500 });
    record.line.addTrigger(run.id, trigger('room-a-e2'), { keep: 20, dueAt: clock + 20_000 });
    expect(record.effects.openStartOf(run.id)?.availableAt).toBe(clock + 20_000);
  });

  it('keeps the newest `rooms.collectMaxEntries` entries; an older one drops off', () => {
    const run = save('room-a');
    record.line.addTrigger(run.id, trigger('room-a-e2'), { keep: 2, dueAt: clock });
    record.line.addTrigger(run.id, trigger('room-a-e3'), { keep: 2, dueAt: clock });
    expect(record.line.holdOf(run.id)!.triggers.map((t) => t.entryId)).toEqual([
      'room-a-e2',
      'room-a-e3',
    ]);
  });

  it('once it has waited on a slot, an entry joins it without moving when it falls due', () => {
    const run = save('room-a', { availableAt: clock + 500 });
    record.line.addTrigger(run.id, trigger('room-a-e2'), { keep: 20, parked: true });
    expect(record.line.holdOf(run.id)!.parked).toBe(true);
    record.line.addTrigger(run.id, trigger('room-a-e3'), { keep: 20, dueAt: clock + 20_000 });
    expect(record.effects.openStartOf(run.id)?.availableAt).toBe(clock + 500);
  });
});

describe('the agent’s line across its rooms', () => {
  it('places each new waiting run after the others, and moves one to the front', () => {
    const a = save('room-a');
    const b = save('room-b');
    const c = save('room-c');
    expect([a, b, c].map((run) => record.store.get(run.id)!.agentPlace)).toEqual([1, 2, 3]);
    expect(record.line.answerHereFirst(c.id)).toBe(true);
    expect(record.line.waiting().map((w) => w.hold.roomId)).toEqual(['room-c', 'room-a', 'room-b']);
    // The front one stays where it is.
    expect(record.line.answerHereFirst(c.id)).toBe(true);
    expect(record.store.get(c.id)!.agentPlace).toBe(0);
  });
});

describe('a re-seat moves a waiting run to the member’s new chat', () => {
  it('moves the run and its waiting start in one write, with a new chat_seq', () => {
    const run = save('room-a');
    const seat = crypto.randomUUID();
    const already = record.port.start({
      sessionId: seat,
      content: 'hello',
      origin: { kind: 'session-relay' },
      tier: 'owner',
    });
    expect(record.line.moveToChat(run.id, seat)).toBe(true);
    const moved = record.store.get(run.id)!;
    expect(moved.sessionId).toBe(seat);
    expect(moved.chatSeq).toBe(record.store.get(already.runId)!.chatSeq + 1);
    expect(record.effects.openStartOf(run.id)?.sessionId).toBe(seat);
  });

  it('refuses a run that is not waiting, or not a room’s', () => {
    const run = save('room-a');
    record.starts.cancel(run.id, 'halted');
    expect(record.line.moveToChat(run.id, crypto.randomUUID())).toBe(false);
    const other = record.port.start({
      sessionId: crypto.randomUUID(),
      content: 'hello',
      origin: { kind: 'session-relay' },
      tier: 'owner',
    });
    const before = record.store.get(other.runId)!.sessionId;
    expect(record.line.moveToChat(other.runId, crypto.randomUUID())).toBe(false);
    expect(record.store.get(other.runId)!.sessionId).toBe(before);
  });
});

describe('the slots rebuilt at boot', () => {
  it('takes one for every live room run, and none for a waiting one', () => {
    const taken: Array<RoomSlotHolder & { runId: string }> = [];
    const seat = {
      holds: () => false,
      rebuild: (holders: ReadonlyArray<RoomSlotHolder & { runId: string }>) =>
        taken.push(...holders),
    } as unknown as RoomSlotSeat;
    record = createRunRecord(createTestDb(), {
      epoch: '01BXXR00MRUN0000000000000B',
      now: () => clock,
      roomSlots: () => seat,
    });
    const live = save('room-a');
    const waiting = save('room-b');
    record.store.move(record.store.get(live.id)!, 'starting', record.store.lease());
    // Started, so its start_turn is done: the rebuild reads the saved start anyway.
    record.store.move(record.store.get(live.id)!, 'started', { startedAt: record.store.stamp() });
    expect(record.effects.openStartOf(live.id)).toBeUndefined();
    record.rebuildRoomSlots();
    expect(taken).toEqual([{ runId: live.id, roomId: 'room-a', authorId: 'ana', agentPath: ANA }]);
    expect(taken.map((h) => h.runId)).not.toContain(waiting.id);
  });
});

describe('the nudge when a window closes', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tells the worker at each window, a later one too, not only the earliest', () => {
    vi.useFakeTimers();
    const start = clock;
    const announce = vi.spyOn(record.effects, 'announceWork');
    record.line.nudgeAt(start + 100);
    record.line.nudgeAt(start + 300);
    clock = start + 100;
    vi.advanceTimersByTime(100);
    expect(announce).toHaveBeenCalledTimes(1);
    clock = start + 300;
    vi.advanceTimersByTime(200);
    expect(announce).toHaveBeenCalledTimes(2);
  });
});
