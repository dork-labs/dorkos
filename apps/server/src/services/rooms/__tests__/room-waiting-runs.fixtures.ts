/**
 * The rooms subsystem on the real run record, for the waiting-run proof rows
 * (T10b): `room-waiting-runs.test.ts` and `room-waiting-runs.edges.test.ts`.
 *
 * @module server/services/rooms/__tests__/room-waiting-runs.fixtures
 */
import type { Db } from '@dorkos/db';
import type { RoomWithRoster } from '@dorkos/shared/room-schemas';
import {
  agentLookupFor,
  createRoomHarness,
  type RoomHarness,
  type ScriptedTurnRunner,
} from './room-test-harness.js';

const ANA_PATH = '/agents/ana';
const agents = agentLookupFor({
  [ANA_PATH]: { name: 'ana', displayName: 'Ana', responseMode: 'always' },
});

/** One boot and the handles a row drives it by. */
export interface World {
  h: RoomHarness;
  ana: string;
  rooms: RoomWithRoster[];
  ask(room: RoomWithRoster, text?: string): ReturnType<RoomHarness['service']['post']>;
  runOf(room: RoomWithRoster): ReturnType<RoomHarness['record']['line']['latestFor']>;
}

/**
 * A boot of the rooms subsystem on `db` (fresh when absent), with `count` channels of Ana's.
 *
 * @param runner - The scripted turn.
 * @param opts - The database, the rooms, and the settings a row pins.
 */
export function boot(
  runner: ScriptedTurnRunner,
  opts: {
    db?: Db;
    count?: number;
    rooms?: RoomWithRoster[];
    places?: number;
    debounceMs?: number;
    maxEntries?: number;
    holdCeilingMs?: number;
    runNow?: () => number;
    pausedAgent?: () => { name: string } | undefined;
    continuesCut?: boolean;
    perRoomBudget?: number;
  } = {}
): World {
  const h = createRoomHarness({
    agents,
    runner,
    ...(opts.db ? { db: opts.db } : {}),
    maxConcurrentTurnsPerAgent: opts.places ?? 1,
    collect: { debounceMs: opts.debounceMs ?? 0, maxEntries: opts.maxEntries ?? 20 },
    ...(opts.holdCeilingMs !== undefined ? { holdCeilingMs: opts.holdCeilingMs } : {}),
    ...(opts.runNow ? { runNow: opts.runNow } : {}),
    ...(opts.pausedAgent ? { pausedAgent: opts.pausedAgent } : {}),
    ...(opts.continuesCut ? { continuesCut: true } : {}),
    ...(opts.perRoomBudget !== undefined
      ? { maxAutomaticTurnsPerRoomPerHour: opts.perRoomBudget }
      : {}),
  });
  const ana = h.authors.resolveAgent(ANA_PATH, 'ana').id;
  const rooms =
    opts.rooms ??
    Array.from({ length: opts.count ?? 2 }, (_, index) =>
      h.service.createRoom(
        { kind: 'channel', title: `Room ${index + 1}`, members: [], agentPaths: [ANA_PATH] },
        h.viewer
      )
    );
  return {
    h,
    ana,
    rooms,
    ask: (room, text = '@ana what is left here?') =>
      h.service.post(room.id, h.viewer, { authorId: h.human, text }),
    runOf: (room) => h.record.line.latestFor(room.id, ana),
  };
}

/**
 * Let the worker and the room settle without advancing any timer.
 *
 * @param n - How many macrotask hops.
 */
export async function hops(n = 50): Promise<void> {
  for (let i = 0; i < n; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}
