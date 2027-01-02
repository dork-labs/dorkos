/**
 * An agent's first turn in a room is that agent's from the moment it waits
 * (spec `space-computer-contract` §6.1, §9; W18): the room's chat is brand new,
 * so nothing but the waiting run itself says whose it is. Over the real room
 * service, run record, admission and remote hand-over; the other computer is a
 * hand-written face that records what it was sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  agents,
  eq,
  roomSessions,
  sessionBirthAllocations,
  sessionMetadata,
  type Db,
} from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { REMOTE_COMPUTER_MIN_FEATURES } from '@dorkos/shared/wire/features';
import { TurnStartRequestSchema, type TurnStartRequest } from '@dorkos/shared/turn-port';
import { firstStarts } from '../../../startup/computers/moved-chats/first-start.js';
import type { RemoteComputerFace } from '../../core/hub-relay/remote-face/remote-face.js';
import type { RemoteStartDeps } from '../../runs/effects/handlers/start-remote.js';
import { AgentWork } from '../../runs/remote-runs/agent-work.js';
import { ChatComputerBindings } from '../../runs/remote-runs/chat-bindings.js';
import { RemoteChatQueue } from '../../runs/remote-runs/remote-chat-queue.js';
import { RemoteLeases } from '../../runs/remote-runs/remote-lease.js';
import { createRoomSubsystem } from '../index.js';
import { roomSessionPlace } from '../repo/room-turn-place.js';
import { wireDirectChats } from '../direct-chat/index.js';
import { scriptedRunner, settleUntil, viewerOf } from './room-test-harness.js';
import { testTurnLine } from './room-test-record.js';

const ANA = { id: '01KJXYKJYW4N8QGQ5W4GB6YA01', name: 'ana', home: '/agents/ana' };
const BO = { id: '01KJXYKJYW4N8QGQ5W4GB6YA02', name: 'bo', home: '/agents/bo' };
/** An agent still under the name its file gave it, which no start may carry (DOR-5604). */
const CY = { id: 'cy-by-hand', name: 'cy', home: '/agents/cy' };
const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
/** Nothing knows a brand-new room chat's agent yet. */
const agentOfChat = () => undefined;

let db: Db;
let place: ReturnType<typeof roomSessionPlace>;
beforeEach(() => {
  db = createTestDb();
  const now = new Date().toISOString();
  for (const agent of [ANA, BO, CY]) {
    db.insert(agents)
      .values({
        id: agent.id,
        name: agent.name,
        runtime: 'claude-code',
        projectPath: agent.home,
        behaviorJson: JSON.stringify({ responseMode: 'mention-only' }),
        registeredAt: now,
        updatedAt: now,
      })
      .run();
  }
});
afterEach(() => {
  vi.useRealTimers();
  db.$client.close();
});

function metadataFor(sessionId: string) {
  return db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, sessionId)).get();
}

function allocationFor(sessionId: string) {
  return db
    .select()
    .from(sessionBirthAllocations)
    .where(eq(sessionBirthAllocations.sessionId, sessionId))
    .get();
}

/** Another computer, ready, that Ana is placed on and Bo is not. */
function anasComputer() {
  const sent: TurnStartRequest[] = [];
  const bindings = new ChatComputerBindings(db);
  const snapshot = (sessionId: string) => ({
    metadata: metadataFor(sessionId),
    allocation: allocationFor(sessionId),
    binding: bindings.get(sessionId),
  });
  const atDispatch: ReturnType<typeof snapshot>[] = [];
  const face = {
    start: async (start: { request: TurnStartRequest }) => {
      atDispatch.push(snapshot(start.request.sessionId));
      sent.push(start.request);
      return { kind: 'answered', answer: { accepted: true } };
    },
    release: () => undefined,
  } as unknown as RemoteComputerFace;
  const remote: RemoteStartDeps = {
    placementOf: (agentId) =>
      agentId === ANA.id ? { computerId: 'c1', hostId: HOST, moving: false } : null,
    bindingOf: (sessionId) => bindings.get(sessionId),
    boundHere: () => false,
    computerOfHost: () => 'c1',
    agentOfChat,
    bindings,
    ...firstStarts(db, {
      roomPlace: () => place,
      agents: () => ({ getProjectPath: (id) => (id === ANA.id ? ANA.home : undefined) }),
      taskRunOf: () => undefined,
    }),
    refusalOf: () => null,
    runtimeTypeOf: () => 'test-mode',
    homeOnComputer: () => '/computer/agents/ana',
    stateOf: () => ({
      present: true,
      agreed: [...REMOTE_COMPUTER_MIN_FEATURES],
      bootId: '01KJXYKJYW4N8QGQ5W4GB6YB01',
      outboxFull: false,
    }),
    faceFor: () => face,
    startOf: (_run, request) => ({
      request,
      promptFacts: { tasksEnabled: false, relayEnabled: false, memoryBenched: false },
      blocks: async () => ({ unmarkedTurnClause: '' }),
      copy: {
        computerId: 'c1',
        agentId: ANA.id,
        runId: request.runId,
        sessionId: request.sessionId,
        phase: 'turn',
      },
    }),
    leases: new RemoteLeases(),
    leaseNamed: () => true,
    noteNoLease: () => undefined,
    queue: new RemoteChatQueue(db),
    stopRun: async () => undefined,
    untoldAnswers: { spendUnused: () => false, record: () => {} },
    sendLateStop: async () => {},
  };
  return { remote, sent, bindings, atDispatch };
}

/** The real room service with a new channel of both agents, and what a person says in it. */
function newRoom(remote?: RemoteStartDeps) {
  const line = testTurnLine(
    db,
    scriptedRunner(() => null),
    remote
  );
  const { service, authors, store } = createRoomSubsystem({ db, turns: line.turns });
  place = roomSessionPlace({
    bindings: store.sessionLedger,
    authors,
    seatBirth: store.roomSeatBirth.bind(store),
    worktrees: () => null,
  });
  const { record, computer } = line.connect(service);
  const person = authors.localHuman().id;
  const viewer = viewerOf(service, person);
  const room = service.createRoom(
    { kind: 'channel', title: 'Launch', members: [], agentPaths: [ANA.home, BO.home, CY.home] },
    viewer
  );
  const say = (text: string) => service.post(room.id, viewer, { authorId: person, text });
  const runOf = (agent: typeof ANA) =>
    record.line.latestFor(room.id, authors.resolveAgent(agent.home, agent.name).id);
  return { record, computer, say, runOf, service, authors, store };
}

describe('an agent’s first turn in a room', () => {
  it.each(['person', 'to-do'] as const)(
    'checks a Direct seat for a %s at the home writer after placement',
    (sender) => {
      const { remote } = anasComputer();
      const { record, store, authors, service } = newRoom(remote);
      record.worker.stop();
      const chats = wireDirectChats({ store, authors, rooms: service, turns: record.port });
      const { sessionId } = chats.ensureForAgent(ANA.home, 'Ana');
      const seat = place.pendingSeatBirth!(sessionId)!;
      const request: TurnStartRequest = {
        runId: '01KJXYKJYW4N8QGQ5W4GB6YA05',
        sessionId,
        ...(sender === 'to-do' ? { agentId: ANA.id } : {}),
        attempt: 1,
        tier: 'owner',
        wireOrigin: 'chat',
        content: 'Review the notes.',
        ...(sender === 'person'
          ? ({
              origin: { kind: 'interactive' },
              chatBox: {
                window: 'window-northwind',
                personSource: { roomSeat: { ...seat, delivery: 'person-http' } },
              },
            } as const)
          : ({
              origin: { kind: 'chat-message' },
              unattended: true,
              permissionCeiling: 'runtime-default',
              askedByRef: 'dork:todo:01KJXYKJYW4N8QGQ5W4GB6YA06',
            } as const)),
      };
      const agent = remote.agentOfStart(request, ANA.id);
      if (typeof agent === 'string') throw new Error('Missing agent');
      const save = (input: TurnStartRequest) =>
        db.transaction(() =>
          remote.saveFirstStart({ request: input, agent, runtime: 'remote:fixture:test-mode' })
        );
      const before = allocationFor(sessionId);
      expect(before?.internalSource?.kind).toBe('room-seat');
      expect(() => save({ ...request, attempt: 2 })).toThrow();
      expect(metadataFor(sessionId)).toBeUndefined();
      expect(allocationFor(sessionId)).toEqual(before);
      expect(save(request)).toBe(true);
      expect(metadataFor(sessionId)).toMatchObject({
        modelLaunchState: 'pending-v1',
        permissionMode: null,
        agentPath: ANA.home,
        launchOrigin: request.origin.kind,
      });
      expect(allocationFor(sessionId)).toBeUndefined();
    }
  );

  it('goes to the computer its agent is placed on, and never to this one', async () => {
    const { remote, sent, atDispatch } = anasComputer();
    const { computer, say, runOf } = newRoom(remote);
    say('@ana what is left here?');
    await settleUntil(() => sent.length + computer.requests.length === 1, 'the turn to be sent');
    expect(computer.requests).toHaveLength(0);
    expect(sent[0]).toMatchObject({ agentId: ANA.id, cwd: '/computer/agents/ana' });
    const { sessionId } = runOf(ANA)!;
    expect(atDispatch[0].binding).toMatchObject({
      hostId: HOST,
      agentId: ANA.id,
      runtimeType: 'test-mode',
    });
    expect(atDispatch[0].allocation).toBeUndefined();
    expect(atDispatch[0].metadata).toMatchObject({
      sessionId,
      runtime: `remote:${HOST.slice('dork:host:'.length)}:test-mode`,
      agentPath: ANA.home,
      permissionMode: null,
      modelLaunchState: 'pending-v1',
      launchOrigin: 'room',
    });
  });

  it('keeps an earlier model and permission choice on a pending seat', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { remote, atDispatch } = anasComputer();
    const { record, say, runOf } = newRoom(remote);
    record.worker.stop();
    say('@ana what is left here?');
    const { sessionId } = runOf(ANA)!;
    const settings = {
      model: 'fixture/one',
      permissionMode: 'plan',
      permissionModeByPerson: true,
      modelLaunchState: 'pending-v1',
    } as const;
    db.insert(sessionMetadata)
      .values({ sessionId, createdAt: new Date().toISOString(), ...settings })
      .run();
    vi.setSystemTime(Date.now() + 2_000);
    await record.worker.runOnce();
    expect(atDispatch).toHaveLength(1);
    expect(atDispatch[0].metadata).toMatchObject({
      ...settings,
      agentPath: ANA.home,
      launchOrigin: 'room',
    });
    expect(atDispatch[0].allocation).toBeUndefined();
  });

  it.each(['before build', 'after build', 'legacy'] as const)(
    'rechecks a seat without a reservation (%s)',
    async (mode) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { remote, sent, bindings } = anasComputer();
      // The computer's path is read after the turn is built and before the binding transaction.
      let onLookup: (() => void) | undefined;
      const { record, computer, say, runOf, store } = newRoom({
        ...remote,
        homeOnComputer(...args) {
          onLookup?.();
          onLookup = undefined;
          return remote.homeOnComputer(...args);
        },
      });
      record.worker.stop();
      say('@ana what is left here?');
      const { sessionId } = runOf(ANA)!;
      const seat = place.pendingSeatBirth!(sessionId)!;
      const move = () => store.rebindRoomSession(seat.roomId, seat.authorId, 'replacement-session');
      if (mode === 'before build') move();
      else if (mode === 'after build') onLookup = move;
      else {
        // Older seats can still be current, but were never reserved as fresh.
        db.delete(sessionBirthAllocations)
          .where(eq(sessionBirthAllocations.sessionId, sessionId))
          .run();
      }
      vi.setSystemTime(Date.now() + 2_000);
      await record.worker.runOnce();
      expect(computer.requests).toHaveLength(0);
      expect(allocationFor(sessionId)).toBeUndefined();
      const current = mode === 'legacy' ? sessionId : 'replacement-session';
      expect(store.getRoomSession(seat.roomId, seat.authorId)).toBe(current);
      if (mode !== 'legacy') {
        expect(bindings.get(sessionId)).toBeUndefined();
        expect(metadataFor(sessionId)).toBeUndefined();
      }
      if (mode === 'after build') {
        expect(sent).toHaveLength(0);
        expect(metadataFor(current)).toBeUndefined();
      } else {
        expect(sent.map((r) => r.sessionId)).toEqual([current]);
        expect(metadataFor(current)).toMatchObject({
          modelLaunchState: null,
          permissionMode: null,
        });
      }
    }
  );

  it('keeps the reservation and sends nothing when the seat generation changed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { remote, sent, bindings } = anasComputer();
    const { record, computer, say, runOf } = newRoom(remote);
    record.worker.stop();
    say('@ana what is left here?');
    const { sessionId } = runOf(ANA)!;
    const before = allocationFor(sessionId);
    expect(before?.internalSource?.kind).toBe('room-seat');
    expect(
      db
        .update(roomSessions)
        .set({ createdAt: '2024-01-01T00:00:00.000Z' })
        .where(eq(roomSessions.sessionId, sessionId))
        .run().changes
    ).toBe(1);
    vi.setSystemTime(Date.now() + 2_000);
    await record.worker.runOnce();
    expect(sent).toHaveLength(0);
    expect(computer.requests).toHaveLength(0);
    expect(bindings.get(sessionId)).toBeUndefined();
    expect(metadataFor(sessionId)).toBeUndefined();
    expect(allocationFor(sessionId)).toEqual(before);
    expect(runOf(ANA)?.status).toBe('queued');
  });

  it('keeps a reserved seat when a forwarding runtime already owns the chat without a binding', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { remote, sent, bindings } = anasComputer();
    const { computer, record, say, runOf } = newRoom(remote);
    record.worker.stop();
    say('@ana what is left here?');
    const { id, sessionId } = runOf(ANA)!;
    const seat = allocationFor(sessionId);
    expect(seat?.internalSource).toMatchObject({ kind: 'room-seat', boundSessionId: sessionId });
    // Local runtimes stay here. A forwarding row without a binding reaches the first-start writer.
    db.insert(sessionMetadata)
      .values({
        sessionId,
        runtime: 'remote:01KJXYKJYW4N8QGQ5W4GB6YH02:claude-code',
        agentPath: ANA.home,
        launchOrigin: 'outside-sender',
        createdAt: new Date().toISOString(),
      })
      .run();
    const original = metadataFor(sessionId);
    vi.setSystemTime(Date.now() + 2_000);
    await record.worker.runOnce();
    expect(sent).toHaveLength(0);
    expect(computer.requests).toHaveLength(0);
    expect(runOf(ANA)?.status).toBe('queued');
    expect(
      record.effects.listForRun(id).find((effect) => effect.kind === 'start_turn')
    ).toMatchObject({
      state: 'pending',
      outcome: {
        error: expect.stringContaining('Session birth write refused: metadata'),
        failures: 1,
      },
    });
    expect(bindings.get(sessionId)).toBeUndefined();
    expect(metadataFor(sessionId)).toEqual(original);
    expect(allocationFor(sessionId)).toEqual(seat);
  });

  it.each([
    {
      step: 'reservation deletion',
      trigger: `BEFORE DELETE ON session_birth_allocations BEGIN SELECT RAISE(IGNORE); END`,
      error: 'Session birth write refused: write',
    },
    {
      step: 'ignored computer binding',
      trigger: `BEFORE INSERT ON chat_computer_bindings BEGIN SELECT RAISE(IGNORE); END`,
      error: 'Could not bind the chat to its computer',
    },
    {
      step: 'computer binding',
      // Fail only after both the forwarding write and the reservation deletion took place.
      trigger: `AFTER INSERT ON chat_computer_bindings
        WHEN EXISTS (SELECT 1 FROM session_metadata WHERE session_id = NEW.session_id AND runtime LIKE 'remote:%')
         AND NOT EXISTS (SELECT 1 FROM session_birth_allocations WHERE session_id = NEW.session_id)
        BEGIN SELECT RAISE(ABORT, 'fixture refused forwarding'); END`,
      error: 'fixture refused forwarding',
    },
  ])('keeps the seat queued and unbound when $step fails', async ({ trigger, error }) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { remote, sent, bindings } = anasComputer();
    const { computer, record, say, runOf } = newRoom(remote);
    record.worker.stop();
    db.$client.exec(`CREATE TEMP TRIGGER refuse_forwarding ${trigger}`);
    say('@ana what is left here?');
    const { id, sessionId } = runOf(ANA)!;
    const before = allocationFor(sessionId);
    expect(before?.internalSource).toMatchObject({ kind: 'room-seat', boundSessionId: sessionId });
    // Advance past room admission, then past the worker's retry delay after the failure.
    vi.setSystemTime(Date.now() + 2_000);
    await record.worker.runOnce();
    const start = record.effects.listForRun(id).find((e) => e.kind === 'start_turn');
    expect(start).toMatchObject({
      state: 'pending',
      outcome: { error: expect.stringContaining(error), failures: 1 },
    });
    expect(sent).toHaveLength(0);
    expect(computer.requests).toHaveLength(0);
    expect(runOf(ANA)?.status).toBe('queued');
    expect(bindings.get(sessionId)).toBeUndefined();
    expect(metadataFor(sessionId)).toBeUndefined();
    expect(allocationFor(sessionId)).toEqual(before);
    db.$client.exec('DROP TRIGGER refuse_forwarding');
    vi.setSystemTime(Date.now() + 5_000);
    await record.worker.runOnce();
    expect(sent.map((request) => request.sessionId)).toEqual([sessionId]);
    expect(computer.requests).toHaveLength(0);
    expect(bindings.get(sessionId)).toMatchObject({ hostId: HOST, agentId: ANA.id });
    expect(allocationFor(sessionId)).toBeUndefined();
  });

  it('stays here for an agent placed on no other computer', async () => {
    const { remote, sent, bindings } = anasComputer();
    const { computer, say, runOf } = newRoom(remote);
    say('@bo what is left here?');
    await settleUntil(() => sent.length + computer.requests.length === 1, 'the turn to start');
    expect(sent).toHaveLength(0);
    expect(bindings.get(runOf(BO)!.sessionId)).toBeUndefined();
  });

  it('starts here, naming no agent, for one whose id no start may carry', async () => {
    const { computer, say } = newRoom();
    say('@cy what is left here?');
    await settleUntil(() => computer.requests.length === 1, 'the turn to start');
    expect(TurnStartRequestSchema.parse(computer.requests[0]).agentId).toBeUndefined();
  });

  it('holds up a move of its agent, and of no other agent, once this computer has it', () => {
    const { record, say, runOf } = newRoom();
    // Nothing lets it go, so it stays the waiting run it was saved as.
    record.worker.stop();
    say('@ana what is left here?');
    const held = new Set<string>();
    const work = new AgentWork({
      liveRuns: () => record.store.liveRuns(),
      waitingRuns: () => record.store.waitingRuns(),
      agentOfChat,
      rowExists: () => false,
      holds: (runId) => held.has(runId),
      backgroundChats: () => [],
    });
    const run = runOf(ANA)!;
    expect(run.status).toBe('queued');
    held.add(run.id);
    expect([work.worksHere(ANA.id), work.worksHere(BO.id)]).toEqual([true, false]);
  });
});
