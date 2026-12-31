/**
 * An agent's first turn in a room is that agent's from the moment it waits
 * (spec `space-computer-contract` §6.1, §9; W18): the room's chat is brand new,
 * so nothing but the waiting run itself says whose it is. Over the real room
 * service, run record, admission and remote hand-over; the other computer is a
 * hand-written face that records what it was sent.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agents, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { REMOTE_COMPUTER_MIN_FEATURES } from '@dorkos/shared/wire/features';
import { TurnStartRequestSchema, type TurnStartRequest } from '@dorkos/shared/turn-port';
import type { RemoteComputerFace } from '../../core/hub-relay/remote-face/remote-face.js';
import type { RemoteStartDeps } from '../../runs/effects/handlers/start-remote.js';
import { AgentWork } from '../../runs/remote-runs/agent-work.js';
import { ChatComputerBindings } from '../../runs/remote-runs/chat-bindings.js';
import { RemoteChatQueue } from '../../runs/remote-runs/remote-chat-queue.js';
import { RemoteLeases } from '../../runs/remote-runs/remote-lease.js';
import { createRoomSubsystem } from '../index.js';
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
afterEach(() => db.$client.close());

/** Another computer, ready, that Ana is placed on and Bo is not. */
function anasComputer() {
  const sent: TurnStartRequest[] = [];
  const bindings = new ChatComputerBindings(db);
  const face = {
    start: async (start: { request: TurnStartRequest }) => {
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
    agentOfStart: (_request: unknown, agentId: string) => ({ agentId, path: '/a', onChat: true }),
    saveFirstStart: () => true,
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
  return { remote, sent, bindings };
}

/** The real room service with a new channel of both agents, and what a person says in it. */
function newRoom(remote?: RemoteStartDeps) {
  const line = testTurnLine(
    db,
    scriptedRunner(() => null),
    remote
  );
  const { service, authors } = createRoomSubsystem({ db, turns: line.turns });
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
  return { record, computer, say, runOf };
}

describe('an agent’s first turn in a room', () => {
  it('goes to the computer its agent is placed on, and never to this one', async () => {
    const { remote, sent, bindings } = anasComputer();
    const { computer, say, runOf } = newRoom(remote);
    say('@ana what is left here?');
    await settleUntil(() => sent.length + computer.requests.length === 1, 'the turn to be sent');
    expect(computer.requests).toHaveLength(0);
    expect(sent[0]).toMatchObject({ agentId: ANA.id, cwd: '/computer/agents/ana' });
    expect(bindings.get(runOf(ANA)!.sessionId)).toMatchObject({ hostId: HOST, agentId: ANA.id });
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
