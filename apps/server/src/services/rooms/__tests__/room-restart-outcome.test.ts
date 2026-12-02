/**
 * A room turn's after-turn line from saved facts (T10b-2, spec
 * turns-survive-restarts §3.10, §6.2): K7 for a room's line, and the line for a
 * turn a restart cut and nothing carried on.
 *
 * A "kill" here is a boot that stops its worker and is dropped with its frame
 * still open; the next boot runs on the same database.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoomWithRoster } from '@dorkos/shared/room-schemas';
import { RUN_LEASE_MS } from '../../runs/index.js';
import { RUNS } from '../../../config/constants.js';
import { gatedRunner, outcomeRunner, settleUntil, viewerOf } from './room-test-harness.js';
import { boot, hops, type World } from './room-waiting-runs.fixtures.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** The room's lines about Ana: notice code and text. */
function linesAboutAna(w: World, room: RoomWithRoster): Array<{ notice?: string; text: string }> {
  return w.h.service
    .listEntries(room.id, w.h.viewer, { limit: 100 })
    .filter((entry) => entry.kind === 'notice' && entry.body.subjectAuthorId === w.ana)
    .map((entry) => ({ notice: entry.body.notice, text: entry.body.text }));
}

/**
 * Ana is mid-turn on a person's question, in a boot that then dies. `ending`
 * ends the turn first (its frame never writes the line); `posted` has her post
 * an answer through the tool before that.
 */
async function dieMidTurn(opts: {
  ending?: 'completed' | 'failed';
  posted?: boolean;
  /** How much longer the server stays down, past the lease. */
  downMs?: number;
  /** Read the new boot before recovery runs. */
  beforeRecovery?: (after: World) => void;
}) {
  let skew = 0;
  const clock = (): number => Date.now() + skew;
  const runner = gatedRunner();
  const before = boot(runner, { count: 1, runNow: clock });
  const room = before.rooms[0]!;
  before.ask(room, '@ana is the build green?');
  await settleUntil(() => runner.holdsFor(before.ana) === 1, 'Ana mid-turn');
  if (opts.posted) {
    before.h.service.postFromTool(room.id, viewerOf(before.h.service, before.ana), {
      authorId: before.ana,
      text: 'Green.',
    });
  }
  const run = before.runOf(room)!;
  if (opts.ending) before.h.computer!.end(run.id, opts.ending);
  await hops();
  // The process dies with the frame open: its worker stops and nothing else runs.
  before.h.record.worker.stop();
  const next = (): World => boot(gatedRunner(), { db: before.h.db, rooms: [room], runNow: clock });
  const after = next();
  skew += RUN_LEASE_MS + 1_000 + (opts.downMs ?? 0);
  opts.beforeRecovery?.(after);
  await after.h.record.worker.runOnce();
  await after.h.record.worker.runOnce();
  await hops();
  return { room, after, next, run, second: after };
}

describe('K7: a turn that ended before its frame wrote its line', () => {
  it('gets one agent_declined on the next boot, and none on the one after', async () => {
    const { room, after, next } = await dieMidTurn({ ending: 'completed' });
    expect(linesAboutAna(after, room).map((line) => line.notice)).toEqual(['agent_declined']);
    after.h.record.worker.stop();
    const third = next();
    await third.h.record.worker.runOnce();
    await hops();
    expect(linesAboutAna(third, room)).toHaveLength(1);
  });

  it('still gets its one line when the computer was off past the line’s day, then forgets', async () => {
    const { room, after, run } = await dieMidTurn({
      ending: 'completed',
      downMs: RUNS.ROOM_OUTCOME_TTL_MS,
    });
    expect(linesAboutAna(after, room).map((line) => line.notice)).toEqual(['agent_declined']);
    expect(after.h.record.effects.listForRun(run.id).map((effect) => effect.state)).toContain(
      'expired'
    );
    // One that had answered keeps no line, and its saved answers go with the day.
    const answered = await dieMidTurn({
      ending: 'completed',
      posted: true,
      downMs: RUNS.ROOM_OUTCOME_TTL_MS,
    });
    expect(linesAboutAna(answered.after, answered.room)).toEqual([]);
    expect(answered.after.h.store.turnAnswers.chains()).not.toContain(answered.run.chainId);
  });

  it('gets no line when it had posted its answer', async () => {
    const { room, after } = await dieMidTurn({ ending: 'completed', posted: true });
    expect(linesAboutAna(after, room)).toEqual([]);
  });

  it('gets turn_failed when it broke', async () => {
    const { room, after } = await dieMidTurn({ ending: 'failed' });
    expect(linesAboutAna(after, room).map((line) => line.notice)).toEqual(['turn_failed']);
  });
});

describe('a turn DorkOS restarted under, carried on by nothing', () => {
  it('says DorkOS restarted, points at no chat, and never says it ran into a problem', async () => {
    const { room, after } = await dieMidTurn({});
    const lines = linesAboutAna(after, room);
    expect(lines).toEqual([
      {
        notice: 'turn_failed',
        text: 'DorkOS restarted while Ana was working here, so Ana couldn’t finish answering.',
      },
    ]);
  });

  it('past the age bound still writes its line once, starts and notifies nothing, and counts as unread', async () => {
    const summaryOf = (w: World) =>
      w.h.service.listRooms(w.h.viewer).find((r) => r.id === w.rooms[0]!.id)!;
    let before = { unread: 0, mentions: 0 };
    const { room, after, run } = await dieMidTurn({
      downMs: RUNS.RESTART_AGE_BOUND_MS,
      beforeRecovery: (w) => {
        const s = summaryOf(w);
        before = { unread: s.unreadCount ?? 0, mentions: s.mentionCount ?? 0 };
      },
    });
    const summary = () => summaryOf(after);
    expect(linesAboutAna(after, room).map((line) => line.notice)).toEqual(['turn_failed']);
    expect(after.h.record.store.runsInChain(run.chainId)).toHaveLength(1);
    const kinds = after.h.record.effects.listForRun(run.id).map((effect) => effect.kind);
    expect(kinds).not.toContain('notify_person');
    expect(kinds).not.toContain('continue_after_restart');
    // Unread like any line, and no mention of anyone.
    expect(summary().unreadCount).toBe(before.unread + 1);
    expect(summary().mentionCount ?? 0).toBe(before.mentions);
  });

  it('says nothing when the cut attempt had already answered', async () => {
    const { room, after } = await dieMidTurn({ posted: true });
    expect(linesAboutAna(after, room)).toEqual([]);
  });
});

describe('a frame that is still open', () => {
  it('keeps the outbox from writing the line: the frame writes it', async () => {
    const runner = gatedRunner();
    const w = boot(runner, { count: 1 });
    const room = w.rooms[0]!;
    w.ask(room, '@ana is the build green?');
    await settleUntil(() => runner.holdsFor(w.ana) === 1, 'Ana mid-turn');
    // The record says the turn ended; this process still has its frame open.
    w.h.computer!.end(w.runOf(room)!.id, 'failed');
    await w.h.record.worker.runOnce();
    await hops();
    expect(linesAboutAna(w, room)).toEqual([]);
    // It answered (the scripted turn posts), which only the frame saw end: no line at all.
    runner.releaseAll();
    await w.h.service.triggersIdle();
    expect(linesAboutAna(w, room)).toEqual([]);
  });
});

describe('a frame that finishes before its run is recorded ended (production’s order)', () => {
  it('writes its line at turn_end, and the run’s end adds nothing', async () => {
    const w = boot(
      outcomeRunner(() => ({ text: null })),
      { count: 1 }
    );
    w.h.computer!.deferEnds = 'held';
    const room = w.rooms[0]!;
    w.ask(room, '@ana is the build green?');
    await settleUntil(() => linesAboutAna(w, room).length === 1, 'the frame’s line');
    expect(w.runOf(room)!.status).not.toBe('ended');
    w.h.computer!.flushEnds();
    await w.h.record.worker.runOnce();
    await hops();
    expect(linesAboutAna(w, room).map((line) => line.notice)).toEqual(['agent_declined']);
  });

  it('leaves a line it could not write to the outbox, which writes it', async () => {
    const w = boot(
      outcomeRunner(() => ({ text: null })),
      { count: 1 }
    );
    w.h.computer!.deferEnds = 'held';
    const room = w.rooms[0]!;
    const write = w.h.service.postNotice.bind(w.h.service);
    vi.spyOn(w.h.service, 'postNotice').mockImplementationOnce(() => {
      throw new Error('database is locked');
    });
    w.ask(room, '@ana is the build green?');
    await w.h.service.triggersIdle();
    expect(linesAboutAna(w, room)).toEqual([]);
    vi.mocked(w.h.service.postNotice).mockImplementation(write);
    w.h.computer!.flushEnds();
    await w.h.record.worker.runOnce();
    await hops();
    expect(linesAboutAna(w, room).map((line) => line.notice)).toEqual(['agent_declined']);
  });

  // Held twice: the `settled` row the frame's line wrote, and the unique index on
  // (room_id, source_key). The one-key row below is this guard's red proof.
  it('a crash after the frame wrote its line adds no second one on the next boot', async () => {
    let skew = 0;
    const clock = (): number => Date.now() + skew;
    const before = boot(
      outcomeRunner(() => ({ text: null })),
      { count: 1, runNow: clock }
    );
    before.h.computer!.deferEnds = 'held';
    const room = before.rooms[0]!;
    before.ask(room, '@ana is the build green?');
    await settleUntil(() => linesAboutAna(before, room).length === 1, 'the frame’s line');
    // The process dies before its run is recorded ended.
    before.h.record.worker.stop();
    const after = boot(gatedRunner(), { db: before.h.db, rooms: [room], runNow: clock });
    skew += RUN_LEASE_MS + 1_000;
    await after.h.record.worker.runOnce();
    await after.h.record.worker.runOnce();
    await hops();
    expect(linesAboutAna(after, room).map((line) => line.notice)).toEqual(['agent_declined']);
  });
});

describe('the one key a turn’s line is written under', () => {
  it('writes one line for two writers: the second write returns the first', () => {
    const w = boot(gatedRunner(), { count: 1 });
    const room = w.rooms[0]!;
    const body = {
      text: 'Ana stopped before finishing an answer here.',
      notice: 'turn_failed' as const,
    };
    const first = w.h.service.postNotice(room.id, body, undefined, undefined, 'room-outcome:c1');
    const second = w.h.service.postNotice(room.id, body, undefined, undefined, 'room-outcome:c1');
    expect(second.id).toBe(first.id);
    const notices = w.h.service.listEntries(room.id, w.h.viewer, { limit: 50 });
    expect(notices.filter((entry) => entry.kind === 'notice')).toHaveLength(1);
  });
});
