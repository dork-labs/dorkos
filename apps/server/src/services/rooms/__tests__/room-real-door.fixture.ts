import { localTodoStarts } from '../../../startup/computers/todo-starts.js';
/**
 * The production room runner over the REAL turn port, as startup wires it
 * (T10a, DOR-5221): the run record and its outbox, the space face's
 * `handOverTurn`, admission, the computer face with the room launch, the
 * `room-files` preparer and the room's door seat, over the real dispatcher.
 * Only the runtime is faked (`FakeAgentRuntime`), with a scenario a test sets.
 *
 * @module services/rooms/tests/room-real-door-fixture
 */
import { afterEach, beforeEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agents, sessionMetadata, type Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { StreamEvent } from '@dorkos/shared/types';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import { initBoundary } from '../../../lib/boundary.js';
import { registerClaudeCodeFacts } from '../../../startup/register-claude-code-facts.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../core/agent-identity/__tests__/agent-home-fixture.js';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { resolveTurnRuntimeType } from '../../runtimes/shared/resolve-agent-runtime-type.js';
import { resetMessageDispatcher } from '../../session/message-dispatcher.js';
import { MessageQueueStore, setMessageQueueStore } from '../../session/message-queue-store.js';
import { createComputerTurnPort } from '../../session/turn-port/computer-turn-port.js';
import { isAgentLaunchCapFull } from '../../session/turn-port/index.js';
import { setTurnPreparer } from '../../session/turn-port/preparers.js';
import {
  getRunRecord,
  setRoomSlotSeat,
  handOverTurn,
  installRunRecord,
  recoverRuns,
  turnPort,
  uninstallRunRecord,
  type RunRecord,
} from '../../runs/index.js';
import { setRoomTurnDoor } from '../turn-door/door.js';
import { runRoomFilesStep } from '../turn-door/room-files.js';
import { RoomTurnAnswers } from '../turn-answers/turn-answers.js';
import { AuthorRegistry } from '../author-registry.js';
import { RoomStore } from '../room-store.js';
import { NotificationStore } from '../../notifications/notification-store.js';
import {
  NotificationService,
  setNotificationService,
} from '../../notifications/notification-service.js';
import { roomSessionPlace } from '../repo/room-turn-place.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../reseat/required-launch-store.js';

// What startup registers (DOR-4928): unregistered, the place rule refuses every folder.
registerClaudeCodeFacts();

/** Where the agents live: real folders, registered as homes. */
export const REAL_ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'room-real-door-')));
export const ANA = { id: '01KRDXXANA0000000000000000', home: join(REAL_ROOT, 'ana') } as const;
export const BO = { id: '01KRDXXB000000000000000000', home: join(REAL_ROOT, 'bo') } as const;
mkdirSync(ANA.home);
mkdirSync(BO.home);

/** What one turn of the fake runtime does, given its words. */
export type RealTurnScript = (content: string) => AsyncGenerator<StreamEvent>;

/** The wired world a test drives. */
export interface RealDoor {
  db: Db;
  place: ReturnType<typeof roomSessionPlace>;
  runtime: FakeAgentRuntime;
  record: RunRecord;
  /** What the next turns do; replaced per test. */
  script: RealTurnScript;
  /** Every start the room handed the port, as it handed it. */
  inputs: StartTurnInput[];
  /** Mark a chat as bound to a runtime, as a turn that ran on it would have. */
  bindChat(sessionId: string, runtime: string, agentPath: string): void;
  /**
   * The process dies and the next boots on the same database: the dead one's
   * frames hear nothing more, its dispatcher and record go, every lease runs out,
   * and recovery runs before the new record's worker. `record` is the new one.
   */
  restart(opts?: { continuesCut?: boolean }): void;
}

/**
 * Wire the real turn port for each test, and take it down after.
 *
 * @returns The world, filled in `beforeEach`.
 */
export function useRealRoomTurnDoor(): RealDoor {
  const world = {
    script: async function* () {
      yield { type: 'done', data: {} } as StreamEvent;
    },
  } as unknown as RealDoor;
  beforeEach(async () => {
    await initBoundary(REAL_ROOT);
    world.db = createTestDb();
    // A run whose turn finished owes its person "finished", and settles once it is told (C13-3).
    setNotificationService(new NotificationService(new NotificationStore(world.db)));
    world.inputs = [];
    const now = new Date().toISOString();
    for (const [agent, name] of [
      [ANA, 'ana'],
      [BO, 'bo'],
    ] as const) {
      world.db
        .insert(agents)
        .values({
          id: agent.id,
          name,
          runtime: 'claude-code',
          projectPath: agent.home,
          registeredAt: now,
          updatedAt: now,
        })
        .run();
    }
    registerTestHomes([ANA.home, BO.home]);
    setMessageQueueStore(new MessageQueueStore(world.db));
    world.runtime = new FakeAgentRuntime('room-door-demo').withScenarios(
      Array.from({ length: 16 }, () => (content: string) => world.script(content))
    );
    world.runtime.getInternalSessionId.mockReturnValue(undefined);
    runtimeRegistry.setDb(world.db);
    runtimeRegistry.register(world.runtime);
    runtimeRegistry.setDefault(world.runtime.type);
    const store = new RoomStore(world.db);
    world.place = roomSessionPlace({
      bindings: store.sessionLedger,
      authors: new AuthorRegistry(world.db),
      seatBirth: store.roomSeatBirth.bind(store),
      worktrees: () => null,
    });
    const computer = createComputerTurnPort({
      todoLaunch: localTodoStarts(world.db)?.todoLaunch,
      meshCore: () => ({
        getProjectPath: (id: string) => [ANA, BO].find((agent) => agent.id === id)?.home,
        listWithPaths: () =>
          [
            { id: ANA.id, name: 'ana', projectPath: ANA.home },
            { id: BO.id, name: 'bo', projectPath: BO.home },
          ] as never,
      }),
      roomSessionPlace: () => world.place,
      roomLaunch: {
        runtimes: runtimeRegistry,
        runtimeTypeOf: resolveTurnRuntimeType,
        pendingSeatBirth: (id) => world.place.pendingSeatBirth?.(id),
      },
    });
    const install = (epoch: string, now?: () => number, continuesCut = false): void => {
      installRunRecord(world.db, {
        epoch,
        ...(now ? { now } : {}),
        ...(continuesCut
          ? {
              recovery: {
                capabilitiesOf: () => ({
                  continuesInterruptedTurn: true,
                  wakesForLostBackgroundWork: false,
                }),
                chainAnswered: (chainId: string) => new RoomTurnAnswers(world.db).answered(chainId),
              },
            }
          : {}),
        computer: () => computer,
        agentHome: () => (id) => [ANA, BO].find((agent) => agent.id === id)?.home,
        admission: {
          admission: { pausedAgent: () => undefined, machineFull: isAgentLaunchCapFull },
        },
      });
      world.record = getRunRecord()!;
    };
    install('01BXXTEPXCHREAD0XXR0000000');
    const listening = new Set<() => void>();
    world.restart = (opts = {}) => {
      for (const off of listening) off();
      listening.clear();
      resetMessageDispatcher();
      uninstallRunRecord();
      const later = Date.now() + 60 * 60_000;
      install('01BXXTEPXCHREAD0XXR0000001', () => later, opts.continuesCut === true);
      recoverRuns({});
    };
    setTurnPreparer('room-files', (preparation, sessionId) =>
      runRoomFilesStep(preparation, sessionId)
    );
    // Exactly as startup's `core-stores.ts` registers it.
    setRoomTurnDoor({
      handOver: (input, opts) => {
        world.inputs.push(input);
        return handOverTurn(input, opts) ?? Promise.reject(new Error('no run record'));
      },
      watchSessionEvents: (runId, hear, ended) => {
        const off = turnPort()?.watchSessionEvents(runId, hear, ended) ?? (() => undefined);
        listening.add(off);
        return off;
      },
      stopTurn: (runId) => turnPort()?.stopTurn(runId) ?? Promise.resolve(undefined),
      withdraw: (runId, why) => turnPort()?.withdraw(runId, why) ?? false,
      waitsOnPerson: (runId) => turnPort()?.waitsOnPerson(runId) ?? false,
    });
    world.bindChat = (sessionId, runtime, agentPath) => {
      world.db
        .insert(sessionMetadata)
        .values({ sessionId, runtime, agentPath, createdAt: new Date().toISOString() })
        .run();
    };
  });
  afterEach(async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    setRoomTurnDoor(undefined);
    setTurnPreparer('room-files', undefined);
    resetMessageDispatcher();
    uninstallRunRecord();
    setRoomSlotSeat(undefined);
    setMessageQueueStore(undefined);
    setNotificationService(null);
    clearTestHomes();
  });
  return world;
}
