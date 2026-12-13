/**
 * A run's chat ending ends every DorkOS tool call it makes, and a stop asked
 * after the run ended reaches only its background work (spec
 * `computer-side-starts-alone` §5.1, condition 3; C11-3, review M1, S1, S2).
 * The real room store writes the seat's end, the real run record keeps the
 * stop, and the calls go through Claude Code's glue to the tools port.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../../lib/logger.js';
import {
  clearTestHomes,
  registerEveryFolderAsHome,
} from '../../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import { resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import { recordStopRequest, uninstallRunRecord } from '../../../services/runs/index.js';
import { forgetLiveRuns } from '../../../services/session/turn-port/live-runs.js';
import { setBackgroundCalls } from '../background-call-reads.js';
import {
  AGENT,
  CHAT,
  HELPER,
  codeOf,
  endRun,
  makeWorld,
  refusalsIn,
  runningRun,
  seatInRoom,
  turn,
  warmServer,
  type Call,
  type World,
} from './background-port.fixture.js';

const ROOM = 'room-made-up-1';
const ENDED = 'the run’s chat ended';

let world: World;
let call: Call;

beforeEach(async () => {
  registerEveryFolderAsHome();
  world = makeWorld();
  call = await warmServer(world);
});

afterEach(() => {
  clearTestHomes();
  setBackgroundCalls(undefined);
  uninstallRunRecord();
  resetAuditTrail();
  forgetLiveRuns();
  vi.restoreAllMocks();
});

describe('a chat whose room seat ended (its first message typed there, not a room turn)', () => {
  it('the agent removed mid-run: the helper’s next call and the main thread’s are refused', async () => {
    const rooms = seatInRoom(world, ROOM);
    const runId = runningRun(world);
    const answers: (string | undefined)[] = [];
    const warn = vi.spyOn(logger, 'warn');
    await turn(runId, {
      helpers: [HELPER],
      during: async () => {
        answers.push(codeOf(await call(HELPER)), codeOf(await call()));
        rooms.removeMember(ROOM, AGENT);
        answers.push(codeOf(await call(HELPER)), codeOf(await call()));
      },
    });
    expect(answers).toEqual([undefined, undefined, 'not_your_run', 'not_your_run']);
    expect(refusalsIn(warn)).toEqual([ENDED, ENDED]);
    expect(world.ran).toHaveLength(2);
  });

  it.each<[string, (rooms: ReturnType<typeof seatInRoom>) => void]>([
    [
      'the seat moved to another chat (a reseat)',
      (rooms) => void rooms.rebindRoomSession(ROOM, AGENT, 'chat-made-up-reseat'),
    ],
    ['the room archived', (rooms) => void rooms.updateRoom(ROOM, { archived: true })],
  ])('after the run ended, %s: the helper is refused', async (_case, end) => {
    const rooms = seatInRoom(world, ROOM);
    const runId = runningRun(world);
    await turn(runId, { helpers: [HELPER] });
    endRun(world, runId);
    end(rooms);
    const warn = vi.spyOn(logger, 'warn');
    expect(codeOf(await call(HELPER))).toBe('not_your_run');
    expect(refusalsIn(warn)).toEqual([ENDED]);
    expect(world.ran).toEqual([]);
  });
});

describe('a stop asked after the run ended', () => {
  it('refuses its helper, and leaves how the turn reads untouched', async () => {
    const runId = runningRun(world);
    await turn(runId, { helpers: [HELPER] });
    endRun(world, runId);
    const before = world.store.get(runId)!;
    recordStopRequest(CHAT, { via: 'stop' });
    const after = world.store.get(runId)!;
    // Everything its room line reads (its ending, its stop requests, why it was taken back) is as
    // before: the request is only the background work's.
    expect(after.ending).toBe(before.ending);
    expect(after.endingDetail.cancelledBecause).toBe(before.endingDetail.cancelledBecause);
    expect(after.endingDetail.stopRequests).toBeUndefined();
    expect(after.endingDetail.afterEndStops).toHaveLength(1);
    expect(codeOf(await call(HELPER))).toBe('not_your_run');
  });

  it('lands on the run the chat’s marker names, not a later run that ended without a turn here', async () => {
    const runId = runningRun(world);
    await turn(runId, { helpers: [HELPER] });
    endRun(world, runId);
    // Ended in the record, never held here: the marker still names the first run.
    endRun(world, runningRun(world));
    recordStopRequest(CHAT, { via: 'stop' });
    expect(world.store.get(runId)!.endingDetail.afterEndStops).toHaveLength(1);
    expect(codeOf(await call(HELPER))).toBe('not_your_run');
  });

  it('writes nothing on a run that left no background work', async () => {
    const runId = runningRun(world);
    await turn(runId);
    endRun(world, runId);
    recordStopRequest(CHAT, { via: 'pause' });
    expect(world.store.get(runId)!.endingDetail.afterEndStops).toBeUndefined();
  });
});
