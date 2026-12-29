/**
 * The parity table's rows for what moved onto the turn port (T10a, DOR-5221),
 * driven through the PRODUCTION room runner over the real turn port: the run
 * record, the space face's `handOverTurn` (its schema parse, the saved start,
 * admission, `endIfBusy`), the computer face and the room launch, over the real
 * dispatcher. Only the runtime is faked. Each row's lines are the same as the
 * scripted table's (`room-outcome-parity.test.ts`), which holds every case.
 *
 * @module server/services/rooms/tests/room-outcome-parity-port
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '@dorkos/shared/types';
import { initAgentPause, resetAgentPause } from '../../mesh/pause/agent-pause.js';
import { createPauseService } from '../../mesh/pause/__tests__/pause-service.fixtures.js';
import { createSessionRoomTurnRunner } from '../room-turn-runner.js';
import {
  agentLookupFor,
  createRoomHarness,
  roomVoice,
  type RoomHarness,
  type ScriptedTurnRunner,
  viewerOf,
} from './room-test-harness.js';
import { schedulePump } from '../../session/message-dispatcher/pump.js';
import { roomTurnDoor, setRoomTurnDoor } from '../turn-door/door.js';
import { ANA, BO, useRealRoomTurnDoor } from './room-real-door.fixture.js';

const world = useRealRoomTurnDoor();

afterEach(() => {
  vi.useRealTimers();
  resetAgentPause();
});

const done = { type: 'done', data: {} } as StreamEvent;

/**
 * A room with Ana and Bo, answered by the production runner.
 *
 * @param bounds - The runner's wait and ceiling.
 * @param existing - The room, when this is a new process opening it again.
 */
function open(
  bounds = { waitMs: 5_000, ceilingMs: 5_000 },
  existing?: ReturnType<RoomHarness['service']['createRoom']>
) {
  const runner: ScriptedTurnRunner = Object.assign(
    createSessionRoomTurnRunner({ waitMs: () => bounds.waitMs, ceilingMs: () => bounds.ceilingMs }),
    { turns: [], interrupted: [] },
    roomVoice()
  );
  const h = createRoomHarness({
    db: world.db,
    agents: agentLookupFor({
      [ANA.home]: { id: ANA.id, name: 'ana', displayName: 'Ana' },
      [BO.home]: { id: BO.id, name: 'bo', displayName: 'Bo' },
    }),
    runner,
    record: world.record,
  });
  const room =
    existing ??
    h.service.createRoom(
      { kind: 'channel', title: 'Backend', members: [], agentPaths: [ANA.home, BO.home] },
      h.viewer
    );
  const ana = h.authors.resolveAgent(ANA.home, 'ana').id;
  const lines = () =>
    h.service
      .listEntries(room.id, h.viewer, { limit: 200 })
      .filter((entry) => entry.kind === 'notice' && entry.body.subjectAuthorId === ana)
      .map((entry) => {
        return entry.body.notice ?? 'unknown';
      });
  const ask = () =>
    h.service.post(room.id, h.viewer, { authorId: h.human, text: '@ana is the build green?' });
  return { h, room, ana, lines, ask };
}

/** Wait for the room to settle, the turn port's worker included. */
async function idle(_h: ReturnType<typeof open>['h']): Promise<void> {
  // A trigger's run is let go by the worker, so it runs before the room is asked.
  for (let i = 0; i < 5; i++) {
    await world.record.worker.runOnce();
    for (let j = 0; j < 10; j++) await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('the parity table, through the real turn port (T10a)', () => {
  it('the agent posted through the tool: no line', async () => {
    const w = open();
    world.script = async function* () {
      w.h.service.postFromTool(w.room.id, viewerOf(w.h.service, w.ana), {
        authorId: w.ana,
        text: 'green',
      });
      yield done;
    };
    w.ask();
    await idle(w.h);
    expect(world.runtime.sendMessage).toHaveBeenCalled();
    // A trigger's turn is a waiting run the turn port let go (T10b): it never
    // ends because its chat is busy, so it carries no `endIfBusy`.
    const run = world.record.line.latestFor(w.room.id, w.ana);
    expect(run).toMatchObject({ status: 'settled', origin: { kind: 'room' } });
    expect(world.inputs).toEqual([]);
    expect(w.lines()).toEqual([]);
  });

  it('a person asked and the agent said nothing: agent_declined', async () => {
    const w = open();
    world.script = async function* () {
      yield { type: 'text_delta', data: { text: 'thinking' } } as StreamEvent;
      yield done;
    };
    w.ask();
    await idle(w.h);
    expect(w.lines()).toEqual(['agent_declined']);
  });

  it('the turn failed: turn_failed', async () => {
    const w = open();
    world.script = async function* () {
      yield { type: 'error', data: { message: 'upstream unavailable' } } as StreamEvent;
      yield done;
    };
    w.ask();
    await idle(w.h);
    expect(w.lines()).toEqual(['turn_failed']);
  });

  it("the chat's runtime is not running on this server: runtime_gone", async () => {
    const w = open();
    const chat = crypto.randomUUID();
    w.h.store.bindRoomSession(w.room.id, w.ana, chat, new Date().toISOString());
    world.bindChat(chat, 'codex', ANA.home);
    w.ask();
    await idle(w.h);
    expect(world.runtime.sendMessage).not.toHaveBeenCalled();
    expect(w.lines()).toEqual(['runtime_gone']);
  });

  it('the agent was paused before its turn: agent_paused', async () => {
    const w = open();
    const pauses = createPauseService({ db: world.db });
    initAgentPause(pauses);
    await pauses.pause(ANA.id, { accountId: 'install:inst-1', kind: 'person', name: 'Dana' });
    w.ask();
    await idle(w.h);
    expect(world.runtime.sendMessage).not.toHaveBeenCalled();
    expect(w.lines()).toEqual(['agent_paused']);
  });

  it('the chat was busy with another caller’s run, then the agent answered: no line, it waited (T10b)', async () => {
    const w = open();
    const chat = crypto.randomUUID();
    w.h.store.bindRoomSession(w.room.id, w.ana, chat, new Date().toISOString());
    world.bindChat(chat, world.runtime.type, ANA.home);
    let release!: () => void;
    world.script = async function* () {
      yield { type: 'text_delta', data: { text: 'tidying' } } as StreamEvent;
      await new Promise<void>((resolve) => (release = resolve));
      yield done;
    };
    // Another caller's run holds the room's chat: a spin-off's first message.
    expect(
      await world.record.handOver({
        sessionId: chat,
        agentId: ANA.id,
        cwd: ANA.home,
        content: 'From Bo: tidy the tests',
        origin: { kind: 'agent-launch' },
        tier: 'owner',
        launcher: { kind: 'agent', agentPath: ANA.home },
        runtime: world.runtime.type,
        askedByRef: `dork:chat:${crypto.randomUUID()}`,
      })
    ).toMatchObject({ kind: 'handed' });
    await idle(w.h);
    w.ask();
    await idle(w.h);
    // It waits its turn: no line, no retry, and the run is still owed.
    expect(w.lines()).toEqual([]);
    expect(world.record.line.latestFor(w.room.id, w.ana)).toMatchObject({
      status: 'queued',
      waitReason: 'chat_busy',
    });
    world.script = async function* () {
      w.h.service.postFromTool(w.room.id, viewerOf(w.h.service, w.ana), {
        authorId: w.ana,
        text: 'green',
      });
      yield done;
    };
    release();
    await idle(w.h);
    expect(world.runtime.sendMessage).toHaveBeenCalledTimes(2);
    expect(w.lines()).toEqual([]);
  });

  it('a re-mention while its own last turn runs goes back in line and is answered next: no line (DOR-1230, T10b-2)', async () => {
    const w = open();
    let release!: () => void;
    // The first turn answers, and its stream is still open.
    world.script = async function* () {
      w.h.service.postFromTool(w.room.id, viewerOf(w.h.service, w.ana), {
        authorId: w.ana,
        text: 'green',
      });
      yield done;
      await new Promise<void>((resolve) => (release = resolve));
    };
    w.ask();
    await idle(w.h);
    world.script = async function* () {
      w.h.service.postFromTool(w.room.id, viewerOf(w.h.service, w.ana), {
        authorId: w.ana,
        text: 'shipped',
      });
      yield done;
    };
    w.h.service.post(w.room.id, w.h.viewer, { authorId: w.h.human, text: '@ana and the deploy?' });
    await idle(w.h);
    expect(world.runtime.sendMessage).toHaveBeenCalledTimes(1);
    release();
    await idle(w.h);
    expect(world.runtime.sendMessage).toHaveBeenCalledTimes(2);
    expect(w.lines()).toEqual([]);
  });

  it('a turn parked behind a report that never comes is given up at the ceiling: one line, never started', async () => {
    const w = open({ waitMs: 50, ceilingMs: 150 });
    world.runtime.isSegmentPending.mockReturnValue(true);
    w.ask();
    await idle(w.h);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await idle(w.h);
    expect(w.lines()).toEqual(['turn_failed']);
    const run = world.record.line.latestFor(w.room.id, w.ana)!;
    expect(run.endingDetail.cancelledBecause).toBe('expired');
    // The report's gate clears later: the turn the room gave up on never starts.
    world.runtime.isSegmentPending.mockReturnValue(false);
    schedulePump(w.h.store.getRoomSession(w.room.id, w.ana)!);
    await idle(w.h);
    expect(world.runtime.sendMessage).not.toHaveBeenCalled();
    expect(w.lines()).toEqual(['turn_failed']);
  });

  it('a line its frame wrote, then a restart before the take-back: still one line, never started', async () => {
    const door = roomTurnDoor()!;
    // The process dies after the frame's line and before it takes its run back.
    setRoomTurnDoor({ ...door, withdraw: () => false });
    const w = open({ waitMs: 50, ceilingMs: 150 });
    world.runtime.isSegmentPending.mockReturnValue(true);
    w.ask();
    await idle(w.h);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await idle(w.h);
    expect(w.lines()).toEqual(['turn_failed']);
    setRoomTurnDoor(door);
    world.restart();
    world.runtime.isSegmentPending.mockReturnValue(false);
    const next = open(undefined, w.room);
    for (let i = 0; i < 4; i++) {
      await idle(next.h);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    const run = world.record.line.latestFor(w.room.id, w.ana)!;
    expect(run).toMatchObject({ status: 'cancelled' });
    expect(run.endingDetail.cancelledBecause).toBe('line_written');
    expect(world.runtime.sendMessage).not.toHaveBeenCalled();
    expect(next.lines()).toEqual(['turn_failed']);
  });

  it('a turn parked in memory across a restart is built again from the room once', async () => {
    const w = open();
    world.runtime.isSegmentPending.mockReturnValue(true);
    w.ask();
    await idle(w.h);
    world.restart();
    world.runtime.isSegmentPending.mockReturnValue(false);
    const next = open(undefined, w.room);
    world.script = async function* () {
      next.h.service.postFromTool(w.room.id, viewerOf(next.h.service, w.ana), {
        authorId: w.ana,
        text: 'green',
      });
      yield done;
    };
    for (let i = 0; i < 4; i++) {
      await idle(next.h);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    expect(world.runtime.sendMessage).toHaveBeenCalledTimes(1);
    const answers = next.h.service
      .listEntries(w.room.id, w.h.viewer, { limit: 200 })
      .filter((entry) => entry.authorId === w.ana && entry.kind === 'post');
    expect(answers).toHaveLength(1);
    expect(next.lines()).toEqual([]);
  });

  it('a launch that throws ends the turn with one line, and never loops', async () => {
    const w = open();
    world.runtime.acquireLock.mockImplementation(() => {
      throw new Error('the lock broke');
    });
    w.ask();
    for (let i = 0; i < 3; i++) {
      await idle(w.h);
      await new Promise((resolve) => setTimeout(resolve, 1_200));
    }
    expect(world.runtime.acquireLock).toHaveBeenCalledTimes(1);
    const run = world.record.line.latestFor(w.room.id, w.ana)!;
    expect(run.status).toBe('cancelled');
    expect(run.endingDetail.cancelledBecause).toBe('start_failed');
    expect(w.lines()).toEqual(['turn_failed']);
  }, 10_000);

  /** Ana's turn is cut mid-way by a restart that carries cut turns on; the next boot's room. */
  async function cutByRestart() {
    const w = open();
    world.script = async function* () {
      yield { type: 'text_delta', data: { text: 'working' } } as StreamEvent;
      await new Promise<never>(() => undefined);
    };
    w.ask();
    await idle(w.h);
    world.restart({ continuesCut: true });
    return { w, next: open(undefined, w.room) };
  }

  /** Let the next boot recover, carry on and settle. */
  async function settleAfterRestart(next: ReturnType<typeof open>): Promise<void> {
    for (let i = 0; i < 4; i++) {
      await idle(next.h);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }

  it('a cut turn carried on through the real port answers, and the room adds no line', async () => {
    const { w, next } = await cutByRestart();
    world.script = async function* () {
      next.h.service.postFromTool(w.room.id, viewerOf(next.h.service, w.ana), {
        authorId: w.ana,
        text: 'green',
      });
      yield done;
    };
    await settleAfterRestart(next);
    expect(world.runtime.sendMessage).toHaveBeenCalledTimes(2);
    const chain = world.record.store.runsInChain(
      world.record.line.latestFor(w.room.id, w.ana)!.chainId
    );
    expect(chain.map((run) => run.attempt)).toEqual([1, 2]);
    expect(next.lines()).toEqual([]);
  });

  it('a reply posted, then a restart before the run’s end is saved: one answer, no second turn, no line', async () => {
    // The packaged Community proof that turned #4833 red, through the real port.
    const w = open();
    world.script = async function* () {
      w.h.service.postFromTool(w.room.id, viewerOf(w.h.service, w.ana), {
        authorId: w.ana,
        text: 'Green.',
      });
      yield { type: 'text_delta', data: { text: 'posted' } } as StreamEvent;
      await new Promise<never>(() => undefined);
    };
    w.ask();
    await idle(w.h);
    world.restart({ continuesCut: true });
    const next = open(undefined, w.room);
    await settleAfterRestart(next);
    expect(world.runtime.sendMessage).toHaveBeenCalledTimes(1);
    const chain = world.record.store.runsInChain(
      world.record.line.latestFor(w.room.id, w.ana)!.chainId
    );
    expect(chain.map((run) => run.endingDetail.restart)).toEqual(['quiet']);
    const answers = next.h.service
      .listEntries(w.room.id, viewerOf(next.h.service, w.h.human), { limit: 100 })
      .filter((entry) => entry.kind === 'post' && entry.authorId === w.ana);
    expect(answers.map((entry) => entry.body.text)).toEqual(['Green.']);
    expect(next.lines()).toEqual([]);
  });

  it('a carry-on whose launch fails gets exactly one line, and no second try', async () => {
    const { w, next } = await cutByRestart();
    world.runtime.acquireLock.mockImplementation(() => {
      throw new Error('the lock broke');
    });
    await settleAfterRestart(next);
    const chain = world.record.store.runsInChain(
      world.record.line.latestFor(w.room.id, w.ana)!.chainId
    );
    expect(chain).toHaveLength(2);
    expect(next.lines()).toEqual(['turn_failed']);
  }, 10_000);

  it('a moved seat’s seed past the port’s cap is cut, saying so, and its turn still runs', async () => {
    const w = open();
    const entry = w.h.service.post(w.room.id, w.h.viewer, {
      authorId: w.h.human,
      text: '@bo hello',
    });
    await idle(w.h);
    world.runtime.sendMessage.mockClear();
    world.script = async function* () {
      yield done;
    };
    // A limit re-seat's seed: a summary at the seed cap, then DorkOS's own
    // closing instruction (`reseat/seat-mover.ts`), which must survive the cut.
    const instruction =
      'Your previous session stopped while answering the latest message here, because its ' +
      'account ran out of usage. It already posted in the room for that message. Do not ' +
      'answer it again; only finish what is left, if anything.';
    const seed = `${'s'.repeat(10_000)}\n\n${instruction}`;
    const result = await createSessionRoomTurnRunner({ waitMs: () => 5_000 }).run({
      room: w.h.store.getRoom(w.room.id)!,
      authorId: w.ana,
      agentPath: ANA.home,
      cwd: ANA.home,
      additionalDirectories: [],
      worktree: null,
      sessionId: null,
      seedContext: seed,
      entry,
      externalAuthor: false,
      prompt: 'carry on from the summary',
      roomContext: { room: { id: w.room.id, kind: 'channel', name: 'Backend' } } as never,
      attachmentProjection: [],
      onWaiting: () => undefined,
      onActivity: () => undefined,
      onSessionBound: () => undefined,
    });
    expect(result.unanswered).toBeUndefined();
    const sent = JSON.stringify(world.runtime.sendMessage.mock.calls.at(-1));
    expect(sent).toContain('truncated: this background was longer than DorkOS carries.');
    expect(sent).toContain('Do not answer it again; only finish what is left, if anything.');

    // And a seat-message batch past the cap on one message: cut, saying so.
    world.runtime.sendMessage.mockClear();
    const words = await createSessionRoomTurnRunner({ waitMs: () => 5_000 }).run({
      room: w.h.store.getRoom(w.room.id)!,
      authorId: w.ana,
      agentPath: ANA.home,
      cwd: ANA.home,
      additionalDirectories: [],
      worktree: null,
      sessionId: null,
      entry,
      externalAuthor: false,
      prompt: 'w'.repeat(200_500),
      roomContext: { room: { id: w.room.id, kind: 'channel', name: 'Backend' } } as never,
      attachmentProjection: [],
      onWaiting: () => undefined,
      onActivity: () => undefined,
      onSessionBound: () => undefined,
    });
    expect(words.unanswered).toBeUndefined();
    const content = world.runtime.sendMessage.mock.calls.at(-1)?.[1] as string;
    expect(content.length).toBeLessThanOrEqual(200_000);
    expect(content).toMatch(/this message was longer than DorkOS carries\.\]$/);
  });
});
