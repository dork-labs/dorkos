/**
 * Rooms whose agent is placed on other computers, for the seat's moves: the real room service,
 * run record, placements, bindings and chat rows. The other computers are one hand-written face
 * that records each turn it is sent and ends it.
 */
import { agents as agentsTable, auditEvents, eq, sessionMetadata, type Db } from '@dorkos/db';
import type { RuntimeCapabilities } from '@dorkos/shared/agent-runtime';
import type { RoomEntry, RoomWithRoster } from '@dorkos/shared/room-schemas';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { REMOTE_COMPUTER_MIN_FEATURES } from '@dorkos/shared/wire/features';
import { createTestDb } from '@dorkos/test-utils/db';
import { setChatTurnRecordDb } from '../../../../services/core/turn-power/chat-row/chat-turn-record.js';
import { setContinuationHoldDb } from '../../../../services/core/turn-power/continuation-hold.js';
import type { RemoteComputerFace } from '../../../../services/core/hub-relay/remote-face/remote-face.js';
import {
  scriptedRunner,
  viewerOf,
} from '../../../../services/rooms/__tests__/room-test-harness.js';
import {
  createHarnessRecord,
  testTurnLine,
  type HarnessRecord,
} from '../../../../services/rooms/__tests__/room-test-record.js';
import { createRoomSubsystem, type RoomSubsystem } from '../../../../services/rooms/index.js';
import type { RoomService } from '../../../../services/rooms/room-service.js';
import { createSessionRoomTurnRunner } from '../../../../services/rooms/room-turn-runner.js';
import {
  setRoomSeatPlaces,
  type RoomSeatPlaces,
} from '../../../../services/rooms/reseat/seat-places.js';
import type {
  OpenedRoom,
  PostedEntry,
} from '../../../../services/rooms/service/room-service-deps.js';
import {
  createRunFactsSink,
  type RoomSlotSeat,
  type TurnRun,
} from '../../../../services/runs/index.js';
import type { RemoteStartDeps } from '../../../../services/runs/effects/handlers/start-remote.js';
import { RemoteLeases } from '../../../../services/runs/remote-runs/remote-lease.js';
import {
  MoveStore,
  PlacementSync,
  installSpaceComputerStore,
} from '../../../../services/space-computers/index.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../services/runtimes/claude-code/runtime-constants.js';
import { CODEX_CAPABILITIES } from '../../../../services/runtimes/codex/runtime-constants.js';
import { OPENCODE_CAPABILITIES } from '../../../../services/runtimes/opencode/runtime-constants.js';
import { runStartSources } from '../../remote-hand-over.js';
import { createRoomSeatPlaces } from '../room-seat-places.js';

export const ANA = { id: '01KJXYKJYW4N8QGQ5W4GB6YA01', name: 'ana', home: '/agents/ana' };

/** The runtimes this home knows, by type. */
export const RUNTIMES: Record<string, RuntimeCapabilities> = {
  'claude-code': CLAUDE_CODE_CAPABILITIES,
  codex: CODEX_CAPABILITIES,
  opencode: OPENCODE_CAPABILITIES,
};

/** A runtime's first mode at a stop. */
export const modeAt = (runtime: string, stop: string): string =>
  RUNTIMES[runtime]!.permissionModes.values.find((mode) => mode.stop === stop)!.id;

/** One turn another computer was sent, and the run it is as the home saved it. */
interface SentTurn {
  request: TurnStartRequest;
  run: TurnRun;
}

type ChatRow = typeof sessionMetadata.$inferSelect;
type AuditRow = typeof auditEvents.$inferSelect;

/** What a test changes as it goes. */
interface Dials {
  /** The agent's own runtime. */
  runtime: string;
  /** The agent's own level, as a stop; a throw when it can't be read. */
  stop: () => string;
  /** Whether the agent list is loaded. */
  loaded: boolean;
  /** Called each time the agent's level is read for a move. */
  onRead: () => Promise<void>;
  /** Called once as the next turn is about to leave for another computer. */
  onLeaving: (() => void) | undefined;
  /** Called as another computer is sent a turn, before that turn ends. */
  onSent: () => Promise<void>;
  /** How a turn on another computer ends. */
  ending: 'completed' | 'failed';
  /** Whether the other computers are connected. */
  present: boolean;
}

/** One boot of the rooms: the room service's own parts over the record, and what a test does there. */
interface BootedRooms extends RoomSubsystem, HarnessRecord {
  places: RoomSeatPlaces;
  viewer: ReturnType<typeof viewerOf>;
  /** The agent, as the rooms' author. */
  ana: string;
  channel(title?: string): OpenedRoom;
  say(room: RoomWithRoster, text?: string): PostedEntry;
  /** The agent's chat in the room. */
  seat(room: RoomWithRoster): string;
  runOf(room: RoomWithRoster): TurnRun;
  /** The room's lines about the agent. */
  lines(room: RoomWithRoster): RoomEntry['body']['notice'][];
}

/** A home with one agent and two other computers, and what a test changes and reads there. */
interface MovedRoomsHome {
  db: Db;
  dials: Dials;
  /** Each turn another computer was sent, in order. */
  sent: SentTurn[];
  /** Boot the rooms on this database, with the server's own runner when `real`. */
  boot(opts?: { real?: boolean }): BootedRooms;
  garage: string;
  rented: string;
  /** The agent is now on a computer, or on this home. */
  place(hostId: string | null): void;
  /** A move of the agent begins, and is not over. */
  beginMove(fromHostId: string, toHostId: string): void;
  row(sessionId: string): ChatRow | undefined;
  change(sessionId: string, set: Partial<typeof sessionMetadata.$inferInsert>): void;
  /** A chat's runtime, as its first turn on this home saves it. */
  ranHere(sessionId: string): void;
  moves(): AuditRow[];
  hostOf(sessionId: string): string | undefined;
  close(): void;
}

/** The rooms' turns as the server starts them: the production runner over the real record. */
function realTurns(db: Db, remote: RemoteStartDeps) {
  let slots: RoomSlotSeat | undefined;
  const own = createHarnessRecord(db, { roomSlots: () => slots, remote });
  const { record } = own;
  return {
    turns: createSessionRoomTurnRunner({}, () => ({
      handOver: (input, opts) => record.handOver(input, opts),
      watchSessionEvents: (runId, hear, ended) =>
        record.port.watchSessionEvents(runId, hear, ended),
      stopTurn: (runId) => record.port.stopTurn(runId),
      withdraw: (runId, why) => record.port.withdraw(runId, why),
      waitsOnPerson: (runId) => record.port.waitsOnPerson(runId),
    })),
    connect(service: RoomService) {
      slots = service.connectTurnLine(record.line).slots;
      record.rebuildRoomSlots();
      record.worker.start();
      return own;
    },
  };
}

/** A home with one agent and two other computers. */
export function movedRoomsHome(db: Db = createTestDb()): MovedRoomsHome {
  const now = new Date().toISOString();
  db.insert(agentsTable)
    .values({
      id: ANA.id,
      name: ANA.name,
      runtime: 'claude-code',
      projectPath: ANA.home,
      behaviorJson: JSON.stringify({ responseMode: 'mention-only' }),
      registeredAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .run();
  setContinuationHoldDb(db);
  setChatTurnRecordDb(db);
  const dials: Dials = {
    runtime: 'claude-code',
    stop: () => 'autonomy',
    loaded: true,
    onRead: async () => undefined,
    onLeaving: undefined,
    onSent: async () => undefined,
    ending: 'completed',
    present: true,
  };
  const list = {
    get: (id: string) => (id === ANA.id ? { runtime: dials.runtime } : undefined),
    getProjectPath: (id: string) => (id === ANA.id ? ANA.home : undefined),
  };
  const agents = () => (dials.loaded ? list : undefined);
  const real = runStartSources(db, {
    get meshCore() {
      return agents();
    },
  } as never).remote!;
  const computers = installSpaceComputerStore(db);
  const link = (name: string) =>
    computers.createLinked({
      channelComputerId: `box-${name}`,
      name,
      kind: 'added',
      cloudComputerId: null,
      linkedBy: null,
      made: 'linked',
    }).id;
  const sent: SentTurn[] = [];
  let finish: (runId: string, sessionId: string) => void = () => undefined;
  let runById: (runId: string) => TurnRun = () => {
    throw new Error('no room yet');
  };
  const face = {
    start: async ({ request }: { request: TurnStartRequest }) => {
      sent.push({ request, run: runById(request.runId) });
      void dials.onSent().then(() => setTimeout(() => finish(request.runId, request.sessionId), 0));
      return { kind: 'answered', answer: { accepted: true } };
    },
    release: () => undefined,
  } as unknown as RemoteComputerFace;
  const remote: RemoteStartDeps = {
    ...real,
    leases: new RemoteLeases(),
    refusalOf: () => null,
    runtimeTypeOf: () => dials.runtime,
    homeOnComputer: () => '/computer/agents/ana',
    stateOf: () => {
      const leaving = dials.onLeaving;
      dials.onLeaving = undefined;
      leaving?.();
      return {
        present: dials.present,
        agreed: [...REMOTE_COMPUTER_MIN_FEATURES],
        bootId: '01KJXYKJYW4N8QGQ5W4GB6YB01',
        outboxFull: false,
      };
    },
    leaseNamed: () => true,
    faceFor: () => face,
    startOf: (run, request, computerId) => ({
      request,
      promptFacts: { tasksEnabled: false, relayEnabled: false, memoryBenched: false },
      blocks: async () => ({ unmarkedTurnClause: '' }),
      copy: {
        computerId,
        agentId: ANA.id,
        runId: run.id,
        sessionId: request.sessionId,
        phase: 'turn',
      },
    }),
  };

  /** One boot of the rooms on this database, with the server's own runner when `real`. */
  const boot = ({ real = false }: { real?: boolean } = {}): BootedRooms => {
    const line = real
      ? realTurns(db, remote)
      : testTurnLine(
          db,
          scriptedRunner(() => null),
          remote
        );
    const rooms = createRoomSubsystem({ db, turns: line.turns });
    const { service, authors, store } = rooms;
    const places = createRoomSeatPlaces({
      db,
      store,
      agents,
      capabilitiesOf: (type) => RUNTIMES[type],
      readLevel: async ({ capabilities }) => {
        await dials.onRead();
        const stop = dials.stop() as never;
        return { stop, mode: modeAt(capabilities!.type, stop) };
      },
    });
    setRoomSeatPlaces(places);
    const { record, computer } = line.connect(service);
    runById = (runId) => record.store.get(runId)!;
    finish = (runId, sessionId) => {
      // The test is over.
      if (!db.$client.open) return;
      const facts = createRunFactsSink(record.store, record.notices, record.starts);
      facts.report({
        kind: 'started',
        runId,
        sessionId,
        openedBy: 'caller',
        runtime: dials.runtime,
        runtimeTurnRef: sent.length,
      });
      facts.report({ kind: 'delivered', runId });
      facts.report({ kind: 'ended', runId, ending: dials.ending });
    };
    const person = authors.localHuman().id;
    const viewer = viewerOf(service, person);
    const ana = authors.resolveAgent(ANA.home, ANA.name).id;
    return {
      ...rooms,
      record,
      computer,
      places,
      viewer,
      ana,
      channel: (title = 'Launch') =>
        service.createRoom({ kind: 'channel', title, members: [], agentPaths: [ANA.home] }, viewer),
      say: (room: RoomWithRoster, text = '@ana what is left here?') =>
        service.post(room.id, viewer, { authorId: person, text }),
      seat: (room: RoomWithRoster) => store.getRoomSession(room.id, ana)!,
      runOf: (room: RoomWithRoster) => record.line.latestFor(room.id, ana)!,
      /** The room's lines about the agent. */
      lines: (room: RoomWithRoster) =>
        service
          .listEntries(room.id, viewer, { limit: 100 })
          .filter((entry) => entry.kind === 'notice' && entry.body.subjectAuthorId === ana)
          .map((entry) => entry.body.notice),
    };
  };

  return {
    db,
    dials,
    sent,
    boot,
    garage: link('garage'),
    rented: link('rented'),
    /** The agent is now on a computer, or on this home. */
    place: (hostId: string | null) =>
      hostId === null
        ? new PlacementSync(db).unplace(ANA.id)
        : new PlacementSync(db).place(ANA.id, hostId, new Date().toISOString()),
    /** A move of the agent begins, and is not over. */
    beginMove: (fromHostId: string, toHostId: string) =>
      new MoveStore(db).begin({ agentId: ANA.id, fromHostId, toHostId, askedBy: 'acct_made_up' }),
    row: (sessionId: string): ChatRow | undefined =>
      db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, sessionId)).get(),
    change: (sessionId: string, set: Partial<typeof sessionMetadata.$inferInsert>) =>
      db.update(sessionMetadata).set(set).where(eq(sessionMetadata.sessionId, sessionId)).run(),
    /** A chat's runtime, as its first turn on this home saves it. */
    ranHere: (sessionId: string) =>
      db
        .insert(sessionMetadata)
        .values({ sessionId, runtime: 'claude-code', createdAt: now })
        .onConflictDoNothing()
        .run(),
    moves: (): AuditRow[] =>
      db.select().from(auditEvents).where(eq(auditEvents.action, 'rooms.seat_moved')).all(),
    hostOf: (sessionId: string) => real.bindingOf(sessionId)?.hostId,
    close: () => {
      setRoomSeatPlaces(null);
      setContinuationHoldDb(undefined);
      setChatTurnRecordDb(undefined);
      db.$client.close();
    },
  };
}

/** Let the worker and the rooms settle without moving a clock. */
export async function hops(n = 60): Promise<void> {
  for (let i = 0; i < n; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}
