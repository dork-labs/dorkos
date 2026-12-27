/**
 * A spin-off's report still reaches its room seat after the seat's own report turn moved it to a
 * new chat on another account (DOR-5677).
 *
 * A report is a turn in the seat like any other, so admission may carry it on in a new chat when
 * the account is out (DOR-5190). The seat then sits on that chat, and every other spin-off the old
 * chat started has to find it there.
 *
 * Driven through the real room service and seat mover; only the turn runner stands in.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chatLinks, type Db } from '@dorkos/db';
import type { RoomWithRoster } from '@dorkos/shared/room-schemas';
import { resetFreshnessForTests } from '../messages/room-freshness.js';
import type { RoomService } from '../room-service.js';
import type { RoomStore } from '../room-store.js';
import type { RoomTurnRequest } from '../room-turn-port.js';
import type { RoomSeatMover } from '../reseat/seat-mover.js';
import { reportSeatScope } from '../handoff/outbox/report-seat-scope.js';
import { mover } from '../reseat/__tests__/seat-mover.fixture.js';
import { agentLookupFor, createRoomHarness, type ScriptedTurnRunner } from './room-test-harness.js';
import { scriptedRunner } from './room-test-runners.js';
import { postAs, viewerOf } from './room-viewers.js';

const agents = agentLookupFor({
  '/agents/bo': { name: 'bo', displayName: 'Bo', responseMode: 'mention-only' },
});

const NEW_CHAT = 'chat-on-the-fresh-account';

describe('a seat whose report turn moved it to another account (DOR-5677)', () => {
  let service: RoomService;
  let store: RoomStore;
  let room: RoomWithRoster;
  let bo: string;
  let oldSeat: string;
  let runner: ScriptedTurnRunner;
  /** Set while the seat's account is out: the next turn goes on in {@link NEW_CHAT}. */
  let accountOut: boolean;
  let db: Db;
  let seatMover: RoomSeatMover;
  let human: string;
  /** Run inside the moving turn, before the new chat has it. */
  let beforeMove: () => void;
  /** Run inside the moving turn, in the new chat, before it hands back. */
  let duringMove: () => void;
  /** Set while the moving turn answers past the room's wait. */
  let late: boolean;
  /** Set while the moving turn fails in the new chat, its account having let it start. */
  let failed: boolean;
  /** Whether each turn was told its words are somebody else's, in order. */
  let untrusted: (true | undefined)[];

  const reportTurns = () =>
    runner.turns.filter((turn) => turn.prompt.includes('BEGIN SPIN-OFF REPORT'));

  async function settle(): Promise<void> {
    for (let i = 0; i < 4; i += 1) {
      await service.triggersIdle();
      await service.handoffs.reports.idle();
    }
  }

  /** Hand in a report from a spin-off the old seat started before anything moved. */
  function report(
    from: string,
    text: string,
    startedAt: number,
    fromAgentPath = '/agents/bo'
  ): boolean {
    return service.handoffs.reports.deliver(oldSeat, {
      fromSessionId: from,
      fromAgentPath,
      fromTitle: null,
      text,
      startedAt,
    });
  }

  /** The link an automatic account move from the old seat to {@link NEW_CHAT} leaves. */
  function linkMove(at: number): void {
    db.insert(chatLinks)
      .values({
        toSessionId: NEW_CHAT,
        fromSessionId: oldSeat,
        why: 'account_out',
        fromRuntime: 'claude-code',
        toRuntime: 'claude-code',
        createdAt: new Date(at).toISOString(),
      })
      .run();
  }

  beforeEach(async () => {
    resetFreshnessForTests();
    accountOut = false;
    late = false;
    failed = false;
    untrusted = [];
    beforeMove = () => {};
    duringMove = () => {};
    const base = scriptedRunner(() => null);
    runner = {
      ...base,
      async run(request: RoomTurnRequest) {
        untrusted.push(request.untrustedText);
        const result = await base.run(request);
        if (!accountOut) return result;
        accountOut = false;
        const continued = {
          fromChat: result.sessionId,
          toChat: NEW_CHAT,
          from: { id: 'spent', label: 'spent-label' },
          to: { id: 'fresh', label: 'fresh-label' },
          why: 'out' as const,
        };
        beforeMove();
        request.onSessionBound(NEW_CHAT, continued);
        duringMove();
        return {
          ...result,
          ...(late ? { text: null, late: Promise.resolve({ text: null, waitedMs: 1 }) } : {}),
          ...(failed ? { text: null, unanswered: 'failed' as const } : {}),
          sessionId: NEW_CHAT,
          continued,
        };
      },
    };
    const harness = createRoomHarness({
      agents,
      runner,
      seatMover: () => seatMover,
      roomHasOutsiders: () => true,
    });
    ({ service, store, db, human } = harness);
    seatMover = mover({
      recordSeatMove: (from, roomId, authorId) =>
        store.sessionLedger.recordSeatMove(from, roomId, authorId),
    }).m;
    room = service.createRoom(
      { kind: 'channel', title: 'team', members: [], agentPaths: ['/agents/bo'] },
      harness.viewer
    );
    bo = harness.authors.resolveAgent('/agents/bo', 'Bo').id;
    postAs(service, room.id, { authorId: harness.human, text: '@bo morning' });
    await settle();
    oldSeat = store.getRoomSession(room.id, bo)!;
  });

  afterEach(settle);

  it('takes the next spin-off’s report once, in the new chat', async () => {
    const startedAt = Date.now();
    accountOut = true;
    expect(report('spin-off-1', 'first is done', startedAt)).toBe(true);
    await settle();
    expect(store.getRoomSession(room.id, bo)).toBe(NEW_CHAT);

    expect(report('spin-off-2', 'second is done', startedAt)).toBe(true);
    await settle();

    const second = reportTurns().filter((turn) => turn.prompt.includes('second is done'));
    expect(second.map((turn) => turn.sessionId)).toEqual([NEW_CHAT]);
  });

  it.each(['is stopped', 'answers late', 'fails'])(
    'records the move when the report turn %s',
    async (how) => {
      accountOut = true;
      late = how === 'answers late';
      failed = how === 'fails';
      if (how === 'is stopped')
        duringMove = () => void service.haltRoom(room.id, viewerOf(service, human));
      report('spin-off-1', 'first is done', Date.now());
      await settle();
      expect(store.sessionLedger.seatMovedFrom(oldSeat)).toMatchObject({ authorId: bo });
    }
  );

  it('says so at the room’s top level, names no account to outsiders, and lets the newest post move the seat again', async () => {
    const [root] = store.listEntries(room.id, { limit: 1 });
    const reply = postAs(service, room.id, {
      authorId: human,
      text: 'in a thread',
      replyTo: root!.id,
    });
    await settle();
    const notices = () =>
      store.listEntries(room.id, { limit: 50 }).filter((entry) => entry.kind === 'notice');
    const before = new Set(notices().map((entry) => entry.id));
    accountOut = true;
    report('spin-off-1', 'first is done', Date.now());
    await settle();

    const moved = notices().filter((entry) => !before.has(entry.id));
    expect(moved).toHaveLength(1);
    expect(moved[0]!.threadRootEntryId).toBeNull();
    expect(JSON.stringify(moved[0]!.body)).not.toMatch(/spent|fresh/);
    expect(seatMover.mayMoveFor({ roomId: room.id, authorId: bo }, reply.id)).toBe(true);
  });

  it('holds the seat for what the new chat starts while the moving turn still runs', async () => {
    let scope: unknown;
    accountOut = true;
    duringMove = () => {
      scope = reportSeatScope(db, NEW_CHAT, Date.now());
    };
    report('spin-off-1', 'first is done', Date.now());
    await settle();
    expect(scope).toMatchObject({ roomId: room.id, authorId: bo });
  });

  it.each([
    ['left', false],
    ['left and came back', true],
  ])('moves and records nothing for an agent that %s first', async (_how, back) => {
    accountOut = true;
    beforeMove = () => {
      service.removeMember(room.id, viewerOf(service, human), bo);
      if (!back) return;
      service.addMember(room.id, viewerOf(service, human), { agentPath: '/agents/bo' });
      store.bindRoomSession(room.id, bo, 'its-new-seat', new Date().toISOString());
    };
    report('spin-off-1', 'first is done', Date.now());
    await settle();
    expect(store.getRoomSession(room.id, bo)).toBe(back ? 'its-new-seat' : null);
    expect(store.sessionLedger.seatMovedFrom(oldSeat)).toBeUndefined();
  });

  it('forgets a move once the seat is back on its old chat', async () => {
    const { sessionLedger } = store;
    sessionLedger.recordSeatMove(oldSeat, room.id, bo);
    const undoneAt = sessionLedger.seatMovedFrom(oldSeat)!.movedAt;
    store.rebindRoomSession(room.id, bo, 'never-ran');
    store.rebindRoomSession(room.id, bo, oldSeat);

    // The seat runs on, starts a spin-off, and only then leaves for good.
    store.rebindRoomSession(room.id, bo, NEW_CHAT);
    linkMove(undoneAt + 10);
    expect(report('spin-off-1', 'first is done', undoneAt + 5)).toBe(true);
    await settle();
    expect(reportTurns().map((turn) => turn.sessionId)).toEqual([NEW_CHAT]);
  });

  describe('when only the chat’s account link says where the seat went', () => {
    let leftAt: number;

    beforeEach(() => {
      leftAt = Date.now();
      store.rebindRoomSession(room.id, bo, NEW_CHAT);
      linkMove(leftAt);
    });

    it('takes a report from a spin-off of that seat’s time, and no other', async () => {
      expect(report('later', 'started after the move', leftAt + 1)).toBe(false);
      expect(report('other', 'another agent’s', leftAt, '/agents/cy')).toBe(false);
      expect(report('spin-off-1', 'first is done', leftAt)).toBe(true);
      await settle();
      expect(reportTurns().map((turn) => turn.sessionId)).toEqual([NEW_CHAT]);
      // The turn reads a report the way it reads a hand-off.
      expect(untrusted.at(-1)).toBe(true);
    });

    it('holds no seat for anything but a report', () => {
      const { reports } = service.handoffs;
      expect(reports.seatOf(oldSeat)).toEqual({ roomId: room.id, authorId: bo });
      expect(reports.holdsSeat(oldSeat)).toBe(false);
      expect(reports.seatAsOf(oldSeat, leftAt)).toBeNull();
    });
  });
});
