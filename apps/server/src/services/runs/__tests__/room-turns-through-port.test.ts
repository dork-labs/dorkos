/**
 * A room's turn through the turn port (spec `turns-survive-restarts` §3.10
 * T10a, DOR-5221): the run record, its outbox and the computer face over the
 * real dispatcher, with only the runtime faked.
 *
 * - A room run is handed over now and runs under its run's own lock identity
 *   (T10b-2), reading its turn through `watchSessionEvents`.
 * - A busy chat does not keep it waiting: it is cancelled `refused_busy` and
 *   answered `refused` in the same call, so the room retries on its own. Its
 *   own room's live turn is no exception (T10b-2): the member's slot waits a
 *   re-mention before it gets here (DOR-1230).
 * - A chat held by a turn no run stands behind parks it, with no queue row.
 * - It never counts toward the launch cap, in admission or at the computer face.
 *
 * @module services/runs/tests/room-turns-through-port
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomContextData } from '@dorkos/shared/additional-context';
import type { SessionEvent } from '@dorkos/shared/session-stream';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import { ulid } from 'ulidx';
import { eq, sessionMetadata } from '@dorkos/db';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { ROOMS } from '../../../config/constants.js';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { ceilingForCarryOn } from '../../core/turn-power/carry-on-ceiling.js';
import { setChatTurnRecordDb } from '../../core/turn-power/chat-row/chat-turn-record.js';
import type { DispatchSessionMessageOpts } from '../../session/launch/launch-session.js';
import { getMessageQueueStore } from '../../session/message-queue-store.js';
import { clearQueuedMessages } from '../../session/queued-message-edits.js';
import { noteRuntimeTurnClosed, noteRuntimeTurnOpen } from '../../session/message-dispatcher.js';
import { createComputerTurnPort } from '../../session/turn-port/computer-turn-port.js';
import { roomRequestOf } from '../../rooms/__tests__/room-door.fixture.js';
import { isAgentLaunchCapFull } from '../../session/turn-port/index.js';
import { countsTowardCap } from '../admission.js';
import { continueAfterRestartEffect, continuedBuild } from '../recovery/continue-after-restart.js';
import { stopChatTurn } from '../intents/stop-chat-turn.js';
import { getRunRecord, installRunRecord, type RunRecord } from '../index.js';
import { TurnStartRefusedError } from '../turn-port.js';
import {
  AGENT,
  answered,
  chat,
  fillMachine,
  inner,
  releases,
  settle,
  spinOff,
  db,
  useHandOverNow,
} from './hand-over-now.fixture.js';

useHandOverNow();

const ROOM_ID = 'room-backend';
const AUTHOR_ID = 'author-ana';
const CONTEXT = { room: { id: ROOM_ID, kind: 'channel', name: 'Backend' } } as RoomContextData;

let rooms: RunRecord;

beforeEach(() => {
  // The record over a computer face that launches room turns, as startup wires it.
  const computer = createComputerTurnPort({
    meshCore: () => ({
      getProjectPath: (id: string) => (id === AGENT.id ? AGENT.home : undefined),
      listWithPaths: () =>
        [{ id: AGENT.id, name: 'relay-scout', projectPath: AGENT.home }] as never,
    }),
    roomSessionPlace: () => undefined,
    roomLaunch: { runtimes: runtimeRegistry, runtimeTypeOf: async () => inner.type },
  });
  installRunRecord(db, {
    epoch: '01BOOTEPOCHROOMTURNS000000',
    computer: () => computer,
    agentHome: () => (id) => (id === AGENT.id ? AGENT.home : undefined),
    admission: { admission: { pausedAgent: () => undefined, machineFull: isAgentLaunchCapFull } },
    recovery: { ceilingOf: ceilingForCarryOn },
  });
  rooms = getRunRecord()!;
});

/** A room's turn for the agent in a chat, as the room runner starts it. */
function roomTurn(sessionId: string, content: string): StartTurnInput {
  return {
    sessionId,
    cwd: AGENT.home,
    content,
    origin: { kind: 'room', externalAuthor: false },
    tier: 'owner',
    endIfBusy: true,
    room: {
      roomId: ROOM_ID,
      authorId: AUTHOR_ID,
      turnId: ulid(),
      agentPath: AGENT.home,
      bound: true,
      aheadOfMain: null,
      context: JSON.stringify(CONTEXT),
    },
  };
}

/** Hand a room turn over, watching its events from before the hand-over, as the runner does. */
async function handRoomTurn(sessionId: string, content: string) {
  const runId = ulid();
  const heard: SessionEvent[] = [];
  let ended = false;
  rooms.port.watchSessionEvents(
    runId,
    (event) => heard.push(event),
    () => {
      ended = true;
    }
  );
  const answer = await rooms.handOver(roomTurn(sessionId, content), { runId });
  return { runId, answer, heard, isEnded: () => ended };
}

/** A limit a turn ran under. */
const EDITS: TurnPermissionCeiling = { asks: 'when-risky', reach: 'edit' };

/**
 * A room's turn a restart cut, whose chat's row says it was held, carried on: the room builds the
 * turn again from its posts. Answers the options the runtime was sent.
 */
async function carriedOnInRoom(limit: string | null, built: Partial<StartTurnInput> = {}) {
  const sessionId = chat();
  db.update(sessionMetadata)
    .set({ lastTurnHeld: true, lastTurnLimit: limit })
    .where(eq(sessionMetadata.sessionId, sessionId))
    .run();
  setChatTurnRecordDb(db);
  const at = Date.now();
  const entryId = 'entry-1';
  try {
    rooms.line.registerSource({
      read: () => undefined,
      build: async () => ({
        kind: 'turn',
        input: { ...roomTurn(sessionId, '@ana is the build green?'), ...built },
      }),
      continuationRef: (id) => `room-trigger:${id}`,
    });
    const dead = rooms.line.save({
      sessionId,
      hold: {
        roomId: ROOM_ID,
        authorId: AUTHOR_ID,
        agentPath: AGENT.home,
        displayName: 'Ana',
        firstEntryId: entryId,
        firstAt: at,
        triggers: [{ entryId, reason: 'mention', depth: 0, engaged: null, duringTurn: false, at }],
        parked: false,
      },
      notAfter: at + 60_000,
      availableAt: at + 60_000,
    });
    rooms.line.withdraw(dead.id, 'left');
    rooms.effects.insert(continueAfterRestartEffect(rooms.store.get(dead.id)!, Date.now()));
    // One pass makes the continuation, the next lets it go.
    for (const _ of [1, 2]) {
      await rooms.worker.runOnce();
      await settle();
    }
    return inner.sendMessage.mock.calls.at(-1)?.[2];
  } finally {
    setChatTurnRecordDb(undefined);
  }
}

describe('a room’s turn a restart cut', () => {
  it('is built again under the limit it had, and stays marked', async () => {
    // Purpose: the rebuilt turn keeps the cut turn's limit and mark.
    expect(await carriedOnInRoom(JSON.stringify(EDITS))).toMatchObject({
      permissionCeiling: EDITS,
      carriedMarks: { outsider: true },
      continues: true,
    });
  });

  it('is held as a continuation when its limit is not known', async () => {
    // A teammate's marked post among those it answers makes it no stranger's.
    for (const built of [{}, { carriedMarks: { outsider: true as const } }]) {
      expect(await carriedOnInRoom(null, built)).toMatchObject({
        permissionCeiling: 'runtime-default',
        continuationHold: true,
        carriedMarks: { outsider: true },
      });
    }
  });

  it('is the only one joined with a saved limit: any other is left as its room built it', () => {
    const built = { tier: 'owner' as const };
    expect(continuedBuild({ tier: 'owner', permissionCeiling: EDITS }, built)).toBe(built);
  });

  it('is a stranger’s own turn when a stranger wrote the posts it answers', async () => {
    // Purpose: fails if carrying on hides that the turn reads a stranger's words anew.
    const sent = await carriedOnInRoom(null, {
      permissionCeiling: 'runtime-default',
      origin: { kind: 'room', externalAuthor: true },
    });
    expect(sent).toMatchObject({ permissionCeiling: 'runtime-default' });
    expect(sent).not.toHaveProperty('continuationHold');
  });

  it('keeps who wrote the posts it answers', async () => {
    expect(await carriedOnInRoom(null, { wordsFrom: 'outside' })).toHaveProperty(
      'wordsFrom',
      'outside'
    );
    expect((await carriedOnInRoom(null))?.wordsFrom).toBeUndefined();
  });
});

describe('a room’s turn through the turn port', () => {
  it('is handed over now, runs under its run’s own identity, and is read through its events', async () => {
    const sessionId = chat();
    const turn = await handRoomTurn(sessionId, '@ana is the build green?');
    expect(turn.answer).toMatchObject({ kind: 'handed', runId: turn.runId });
    // The room context holds the room's words, so it is never saved with the run.
    const saved = rooms.effects.listForRun(turn.runId).find((e) => e.kind === 'start_turn');
    expect(saved?.payload).toMatchObject({ room: { roomId: ROOM_ID, authorId: AUTHOR_ID } });
    expect((saved?.payload as { room?: object }).room).not.toHaveProperty('context');
    await settle();
    expect(answered).toEqual(['@ana is the build green?']);
    // The port's own, never the room's shared one (T10b-2).
    const holders = inner.acquireLock.mock.calls.map((call) => call[1]);
    expect(holders).toContain(`turn-port:${turn.runId}`);
    expect(holders).not.toContain(ROOMS.CLIENT_ID);
    releases.splice(0).forEach((release) => release());
    await settle();
    expect(turn.heard.map((event) => event.type)).toContain('text_delta');
    expect(turn.heard.at(-1)?.type).toBe('turn_end');
    expect(turn.isEnded()).toBe(true);
    expect(rooms.store.get(turn.runId)).toMatchObject({ status: 'ended', ending: 'completed' });
  });

  it('stays handed when passing it to the worker fails after the computer took it', async () => {
    const sessionId = chat();
    const runId = ulid();
    const read = rooms.effects.openStartOf.bind(rooms.effects);
    // The first read builds the request; the second, after the computer face
    // took the run, is the hand-on to the worker.
    let reads = 0;
    const reopen = vi.spyOn(rooms.effects, 'openStartOf').mockImplementation((id) => {
      reads += 1;
      if (reads > 1) throw new Error('SQLITE_BUSY: database is locked');
      return read(id);
    });
    const answer = await rooms.handOver(roomTurn(sessionId, '@ana is the build green?'), { runId });
    reopen.mockRestore();
    expect(answer).toMatchObject({ kind: 'handed', runId });
    await settle();
    expect(answered).toEqual(['@ana is the build green?']);
  });

  it('ends at once, refused, when another caller’s run holds the chat', async () => {
    const sessionId = chat();
    expect(await rooms.handOver(spinOff(sessionId, 'From Scout: tidy the tests'))).toMatchObject({
      kind: 'handed',
    });
    await settle();
    const turn = await handRoomTurn(sessionId, '@ana is the build green?');
    expect(turn.answer).toMatchObject({ kind: 'refused', reason: 'chat_busy' });
    expect(rooms.store.get(turn.runId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'refused_busy' },
    });
    // Nothing left to hand it over later: the room retries on its own.
    expect(rooms.effects.openStartOf(turn.runId)).toBeUndefined();
    expect(answered).toEqual(['From Scout: tidy the tests']);
  });

  it('is refused `chat_busy` by its own room’s live turn, like any other (T10b-2)', async () => {
    const sessionId = chat();
    const first = await handRoomTurn(sessionId, '@ana is the build green?');
    expect(first.answer).toMatchObject({ kind: 'handed' });
    await settle();
    const again = await handRoomTurn(sessionId, '@ana and the styles?');
    expect(again.answer).toMatchObject({ kind: 'refused', reason: 'chat_busy' });
    expect(rooms.store.get(again.runId)?.status).toBe('cancelled');
    releases.splice(0).forEach((release) => release());
    await settle();
    expect(answered).toEqual(['@ana is the build green?']);
  });

  it('waits rowless behind a turn no run stands behind, and runs when it ends (T10b-2)', async () => {
    const sessionId = chat();
    // The agent reporting a helper's work holds the chat, with no run behind it.
    noteRuntimeTurnOpen(sessionId);
    const turn = await handRoomTurn(sessionId, '@ana is the build green?');
    expect(turn.answer).toMatchObject({ kind: 'handed' });
    await settle();
    expect(answered).toEqual([]);
    // Its words stay at the room: no queue row, so no composer shows them.
    expect(getMessageQueueStore()?.list(sessionId)).toEqual([]);
    noteRuntimeTurnClosed(sessionId);
    await settle();
    expect(answered).toEqual(['@ana is the build green?']);
  });

  it('a stop saved while its launch was starting calls no runtime at all (DOR-5562)', async () => {
    const sessionId = chat();
    const lock = inner.acquireLock.getMockImplementation();
    let stopped = '';
    // Stop lands after the launch began (the run is `starting`) and before the runtime is called.
    inner.acquireLock.mockImplementationOnce((...args) => {
      stopped = rooms.store.liveRunOf(sessionId)?.id ?? '';
      void rooms.port.stop(stopped);
      return lock ? lock(...args) : true;
    });
    const { runId } = await handRoomTurn(sessionId, '@ana is the build green?');
    await settle();
    expect(stopped).toBe(runId);
    expect(answered).toEqual([]);
    const run = rooms.store.get(runId);
    expect(run).toMatchObject({ status: 'cancelled' });
    expect(run?.endingDetail.cancelledBecause).toBe('stopped');
    expect(run?.endingDetail.stopRequests?.[0]?.via).toBe('stop');
  });

  it('a Stop on its chat before its words go out sends nothing, and answers that it stopped', async () => {
    const sessionId = chat();
    const lock = inner.acquireLock.getMockImplementation();
    inner.interruptQuery.mockResolvedValue({ outcome: 'not-running', runtime: inner.type });
    let receipt: Promise<{ outcome: string }> | undefined;
    inner.acquireLock.mockImplementationOnce((...args) => {
      clearQueuedMessages(sessionId);
      receipt = stopChatTurn(sessionId, { via: 'stop' }, inner);
      return lock ? lock(...args) : true;
    });
    await handRoomTurn(sessionId, '@ana is the build green?');
    await settle();
    expect(answered).toEqual([]);
    expect(await receipt).toMatchObject({ outcome: 'acked' });
  });

  it('never waits for the launch cap: a full machine still hands it over', async () => {
    fillMachine();
    const turn = await handRoomTurn(chat(), '@ana is the build green?');
    expect(turn.answer).toMatchObject({ kind: 'handed' });
    expect(countsTowardCap({ kind: 'room', externalAuthor: false })).toBe(false);
    expect(countsTowardCap({ kind: 'room', externalAuthor: true })).toBe(false);
  });

  it('never counts toward the launch cap at the computer face either', async () => {
    const launched: DispatchSessionMessageOpts[] = [];
    const face = createComputerTurnPort({
      meshCore: () => undefined,
      roomSessionPlace: () => undefined,
      dispatch: async (opts) => {
        launched.push(opts);
        return {
          accepted: true,
          queued: false,
          queuePosition: 0,
          outcome: { requested: 'auto', applied: 'turn' },
        } as never;
      },
    });
    // A room's run that reaches the launch path itself (no room block), as a
    // continuation would: told not to take a launch slot.
    await face.handOver!({
      ...roomRequestOf({ ...roomTurn(chat(), 'carry on'), room: undefined }, ulid()),
    });
    expect(launched[0]?.countsTowardLaunchCap).toBe(false);
  });

  it('is the only origin whose words may end their run when the chat is busy', () => {
    const sessionId = chat();
    expect(() =>
      rooms.port.start({ ...spinOff(sessionId, 'tidy'), endIfBusy: true } as StartTurnInput)
    ).toThrow(TurnStartRefusedError);
  });

  // W9: a command intent whose caller will not wait (the route, for a chat busy
  // with anything but its window's own turn) ends too; the room's answer is unchanged.
  it('a /compact that will not wait ends at once, refused, exactly as a room’s turn does', async () => {
    const sessionId = chat();
    await rooms.handOver(spinOff(sessionId, 'From Scout: tidy the tests'));
    await settle();
    const turn = await handRoomTurn(sessionId, '@ana is the build green?');
    const compact = await rooms.handOver({
      sessionId,
      cwd: AGENT.home,
      commandIntent: { id: 'compact' },
      origin: { kind: 'interactive' },
      tier: 'owner',
      endIfBusy: true,
    });

    for (const answer of [turn.answer, compact]) {
      expect(answer).toMatchObject({ kind: 'refused', reason: 'chat_busy' });
      expect(rooms.store.get(answer.runId)).toMatchObject({
        status: 'cancelled',
        endingDetail: { cancelledBecause: 'refused_busy' },
      });
      // Nothing left to hand it over later: its asker hears now and may try again.
      expect(rooms.effects.openStartOf(answer.runId)).toBeUndefined();
    }
    expect(inner.executeCommandIntent).not.toHaveBeenCalled();
  });
});
