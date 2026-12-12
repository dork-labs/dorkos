/**
 * A helper's DorkOS tool calls after its turn ended (spec
 * `computer-side-starts-alone` §5.1; proofs D7 and D7b, C11-3), end to end on
 * Claude Code's glue: the hook names the helper, the reach names the run, the
 * port decides at the run the space side recorded, and the record counts it.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatLinks, roomSessions, sessionMetadata } from '@dorkos/db';
import { runReference } from '@dorkos/shared/turn-port';
import { SESSIONS } from '../../../config/constants.js';
import { resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import {
  clearTestHomes,
  registerEveryFolderAsHome,
} from '../../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import { RoomStore } from '../../../services/rooms/room-store.js';
import { recordStopRequest, uninstallRunRecord } from '../../../services/runs/index.js';
import { createRunTurnLevels } from '../../../services/runs/turn-levels/run-turn-levels.js';
import { forgetLiveRuns } from '../../../services/session/turn-port/live-runs.js';
import { setBackgroundCalls } from '../background-call-reads.js';
import { BACKGROUND_TOOL_ACTION } from '../background-calls.js';
import {
  AGENT,
  CHAT,
  HELPER,
  codeOf,
  endRun,
  levelOf,
  makeWorld,
  runningRun,
  turn,
  warmServer,
  type Call,
  type World,
} from './background-port.fixture.js';

const T0 = Date.parse('2026-12-11T12:00:00.000Z');
const ROOM = 'room-made-up-1';

let world: World;
let call: Call;

/** A run whose turn started HELPER and then ended; the helper is still out. */
async function endedRunWithHelper(): Promise<string> {
  const runId = runningRun(world);
  await turn(runId, { helpers: [HELPER] });
  endRun(world, runId);
  return runId;
}

/** Make the chat an agent's seat in a room, as a room's first turn leaves it. */
function seatInRoom(): RoomStore {
  const rooms = new RoomStore(world.db);
  const at = new Date().toISOString();
  rooms.createRoom(
    { id: ROOM, kind: 'channel', slug: 'made-up', title: 'Made up', topic: null, createdAt: at },
    [{ authorId: AGENT, responseMode: 'always', joinedAt: at }]
  );
  world.db
    .insert(roomSessions)
    .values({ roomId: ROOM, authorId: AGENT, sessionId: CHAT, createdAt: at })
    .run();
  world.db
    .insert(sessionMetadata)
    .values({ sessionId: CHAT, launchOrigin: 'room', createdAt: at })
    .run();
  return rooms;
}

beforeEach(async () => {
  registerEveryFolderAsHome();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  world = makeWorld();
  call = await warmServer(world);
});

afterEach(() => {
  clearTestHomes();
  vi.useRealTimers();
  setBackgroundCalls(undefined);
  uninstallRunRecord();
  resetAuditTrail();
  forgetLiveRuns();
});

describe('D7b: a registered helper of an ended run, inside the deadline', () => {
  it('runs, recorded as that run’s background work, and counted on the run', async () => {
    const runId = await endedRunWithHelper();
    vi.setSystemTime(T0 + 60_000);
    const answer = await call(HELPER);
    expect(answer.isError).toBeFalsy();
    expect(world.ran.map((r) => r.tool)).toEqual(['probe_read']);
    const record = world.audit.find((event) => event.action === BACKGROUND_TOOL_ACTION);
    expect(record).toMatchObject({
      source: { turnId: runId },
      links: { causedBy: `helper:${HELPER}`, refs: [runReference(runId)] },
      reason: expect.stringMatching(/Started by interactive.*marks: none/),
    });
    expect(createRunTurnLevels(world.db, world.store).of(runId)).toMatchObject({
      backgroundCalls: 1,
      backgroundElapsedMs: 60_000,
    });
  });

  it.each([
    ['the run ended at Full, the chat still Full', 'bypassPermissions', 'bypassPermissions', true],
    [
      'the run ended below Full, the chat raised to Full since',
      'default',
      'bypassPermissions',
      false,
    ],
    ['the run ended at Full, the chat lowered since', 'bypassPermissions', 'default', false],
  ])(
    'is decided at the stricter of the frozen level and the chat now: %s',
    async (_c, ended, now, full) => {
      world.frozen = { level: levelOf(ended), marks: {} };
      await endedRunWithHelper();
      world.session.permissionMode = now;
      expect((await call(HELPER)).isError).toBeFalsy();
      expect(world.ran[0]?.facts?.chosenFull).toBe(full);
    }
  );
});

describe('D7: refused, nothing runs, the refusal logged', () => {
  it.each<[string, (runId: string) => void | Promise<void>, string?]>([
    ['after a restart: no live run and no marker', () => forgetLiveRuns()],
    ['an unregistered helper (the run names no such item)', () => {}, 'agent-helper-made-up-2'],
    ['a main-thread call naming the ended run', () => {}, ''],
    [
      'a person’s stop, asked after the run ended',
      () => void recordStopRequest(CHAT, { via: 'stop' }),
    ],
    // The pause service's answer, read at the call; the written request is the stop's path.
    ['the agent paused after the run ended', () => void (world.paused = true)],
    ['the agent’s level lowered below the run’s', () => void (world.agentLevel = levelOf('plan'))],
    [
      'the deadline passed',
      () => vi.setSystemTime(T0 + SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS + 1),
    ],
    [
      'the chat moved to a new chat',
      () => {
        const at = new Date().toISOString();
        world.db
          .insert(chatLinks)
          .values({
            toSessionId: 'chat-made-up-next',
            fromSessionId: CHAT,
            fromRuntime: 'claude-code',
            toRuntime: 'codex',
            why: 'person',
            seed: null,
            createdAt: at,
            createdBy: null,
          } as never)
          .run();
      },
    ],
  ])('%s', async (_case, after, helper = HELPER) => {
    const runId = await endedRunWithHelper();
    await after(runId);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const answer = await call(helper === '' ? undefined : helper);
    warn.mockRestore();
    expect(codeOf(answer)).toBe('not_your_run');
    expect(world.ran).toEqual([]);
    expect(world.audit.some((event) => event.action === BACKGROUND_TOOL_ACTION)).toBe(false);
  });

  it('a run with no registered background work: its helper-less end leaves nothing to call from', async () => {
    const runId = runningRun(world);
    await turn(runId);
    endRun(world, runId);
    expect(codeOf(await call(HELPER))).toBe('not_your_run');
    expect(world.ran).toEqual([]);
  });

  it('an older run’s helper, once a newer run starts: refused during it and after it ends', async () => {
    await endedRunWithHelper();
    const newer = runningRun(world);
    let during: string | undefined;
    await turn(newer, { during: async () => void (during = codeOf(await call(HELPER))) });
    endRun(world, newer);
    expect(during).toBe('not_your_run');
    expect(codeOf(await call(HELPER))).toBe('not_your_run');
    expect(world.ran).toEqual([]);
  });

  it('the agent removed from the room mid-run: its helper’s next call is refused', async () => {
    const rooms = seatInRoom();
    const runId = runningRun(world);
    const answers: (string | undefined)[] = [];
    await turn(runId, {
      helpers: [HELPER],
      during: async () => {
        answers.push(codeOf(await call(HELPER)));
        rooms.removeMember(ROOM, AGENT);
        answers.push(codeOf(await call(HELPER)));
      },
    });
    expect(answers).toEqual([undefined, 'not_your_run']);
    expect(world.ran.map((r) => r.tool)).toEqual(['probe_read']);
  });

  it('the room archived after the run ended: refused', async () => {
    seatInRoom();
    await endedRunWithHelper();
    new RoomStore(world.db).updateRoom(ROOM, { archived: true });
    expect(codeOf(await call(HELPER))).toBe('not_your_run');
  });
});
