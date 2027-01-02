/**
 * The `start_turn` handler's hand-over to another computer (spec
 * `space-computer-contract` §5.2, §6.4, §6.5; W15), on a real run record: the
 * computer waits, `starting` owned by the computer's boot, and what each
 * answer does. No answer never cancels a run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { REMOTE_COMPUTER_MIN_FEATURES } from '@dorkos/shared/wire/features';
import type {
  RemoteComputerFace,
  RemoteStartOutcome,
} from '../../../../core/hub-relay/remote-face/remote-face.js';
import { createRunRecord, type RunRecord } from '../../../index.js';
import type { RemoteComputerState } from '../../../remote-runs/remote-admission.js';
import { sendLateStop } from '../../../remote-runs/late-stops.js';
import { RemoteLeases } from '../../../remote-runs/remote-lease.js';
import { applyRemoteStatus } from '../../../remote-runs/status-handler.js';
import { remoteRunOwner } from '../../../wire-receipts/remote-owner.js';
import type { TurnEffect } from '../../effect-store.js';
import { ChatComputerBindings } from '../../../remote-runs/chat-bindings.js';
import { remoteHandTo } from '../start-remote.js';
import type { StartTurnDeps } from '../start-turn.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const READY: RemoteComputerState = {
  present: true,
  agreed: [...REMOTE_COMPUTER_MIN_FEATURES],
  bootId: BOOT,
  outboxFull: false,
};

let record: RunRecord;
let close: () => void;
let bindings: ChatComputerBindings;
/** The chats whose runtime the hand-over recorded, as `session_metadata.runtime` would hold it. */
let runtimes: Map<string, string>;

beforeEach(() => {
  const db = createTestDb();
  close = () => db.$client.close();
  record = createRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true });
  bindings = new ChatComputerBindings(db);
  runtimes = new Map();
});
afterEach(() => {
  vi.restoreAllMocks();
  close();
});

/** A queued run of the placed agent, and the request admission built for it. */
function queuedRun(): TurnStartRequest {
  const run = record.store.create({
    chatKey: `chat-${Math.random()}`,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  return {
    runId: run.id,
    attempt: 1,
    sessionId: run.sessionId,
    agentId: AGENT,
    content: 'Deploy the fix.',
    origin: { kind: 'resume' },
    wireOrigin: 'chat',
    tier: 'owner',
  };
}

/** A queued run of words a person typed, which its start keeps until they are sent. */
function typedRun(): TurnStartRequest {
  const run = record.store.create({
    chatKey: `chat-${Math.random()}`,
    status: 'queued',
    openedBy: 'caller',
    origin: { kind: 'interactive' },
  });
  record.effects.insert({
    kind: 'start_turn',
    key: `start:${run.id}`,
    runId: run.id,
    payload: { content: 'Deploy the fix.' },
    delivery: 'repeatable',
    notAfter: null,
  });
  return requestFor(run.id, run.sessionId);
}

/** A second queued run in a chat that already has one. */
function queuedRunIn(sessionId: string): TurnStartRequest {
  const run = record.store.create({
    chatKey: sessionId,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  return { ...requestFor(run.id, run.sessionId) };
}

/** The request admission built for a run. */
function requestFor(runId: string, sessionId: string): TurnStartRequest {
  return {
    runId,
    attempt: 1,
    sessionId,
    agentId: AGENT,
    content: 'Deploy the fix.',
    origin: { kind: 'resume' },
    wireOrigin: 'chat',
    tier: 'owner',
  };
}

/** A face that answers each start in turn, or throws. */
function faceAnswering(...answers: (RemoteStartOutcome | Error)[]) {
  const sent: string[] = [];
  const requests: TurnStartRequest[] = [];
  const released: string[] = [];
  const face = {
    async start(start: { request: TurnStartRequest }) {
      sent.push(start.request.runId);
      requests.push(start.request);
      const next = answers.shift();
      if (!next) throw new Error('No answer was set up');
      if (next instanceof Error) throw next;
      return next;
    },
    release: (runId: string) => released.push(runId),
  } as unknown as RemoteComputerFace;
  return { face, sent, released, requests };
}

/** The handler's deps with a computer that is in `state` and answers with `face`. */
function depsWith(
  face: RemoteComputerFace,
  state = READY,
  placedOn: string | null = 'c1',
  placedHost = HOST
) {
  const leases = new RemoteLeases(() => 0);
  /** Each computer whose record a refused start counted as a fault. */
  const faults: string[] = [];
  const deps = {
    runs: record.store,
    starts: record.starts,
    remote: {
      placementOf: () =>
        placedOn ? { computerId: placedOn, hostId: placedHost, moving: false } : null,
      bindingOf: (sessionId: string) => bindings.get(sessionId),
      boundHere: (sessionId: string) =>
        runtimes.has(sessionId) && !runtimes.get(sessionId)!.startsWith('remote:'),
      computerOfHost: (hostId: string) => (hostId === HOST ? 'c1' : 'c2'),
      agentOfChat: () => undefined,
      bindings,
      agentOfStart: () => ({ agentId: AGENT, path: '/a', onChat: true }),
      saveFirstStart: ({ request, runtime }: { request: TurnStartRequest; runtime: string }) =>
        !!runtimes.set(request.sessionId, runtimes.get(request.sessionId) ?? runtime),
      refusalOf: () => null,
      runtimeTypeOf: () => 'claude-code',
      homeOnComputer: () => '/computer/agents/agent-1',
      stateOf: () => state,
      faceFor: () => face,
      startOf: (_run: unknown, request: TurnStartRequest) => ({
        request,
        promptFacts: { tasksEnabled: false, relayEnabled: false, memoryBenched: false },
        blocks: async () => ({ unmarkedTurnClause: '' }),
        copy: {
          computerId: 'c1',
          agentId: AGENT,
          runId: request.runId,
          sessionId: 'x',
          phase: 'turn' as const,
        },
      }),
      leases,
      sendLateStop,
      leaseNamed: () => true,
      noteNoLease: (hostId: string) => faults.push(hostId),
    },
  } as unknown as StartTurnDeps;
  return { deps, leases, faults };
}

const EFFECT = { attempts: 0 } as TurnEffect;
const CTX = { now: () => Date.now() + 60_000 } as never; // Past the wait before a resend.
const accepted: RemoteStartOutcome = { kind: 'answered', answer: { accepted: true } };
const refused = (reason: string): RemoteStartOutcome =>
  ({ kind: 'answered', answer: { refused: reason } }) as RemoteStartOutcome;

describe('remoteHandTo', () => {
  it('leaves a run whose agent is placed on no computer to this Mac', async () => {
    const { face, sent } = faceAnswering(accepted);
    const request = queuedRun();
    await expect(
      remoteHandTo(depsWith(face, READY, null).deps, EFFECT, CTX, request)
    ).resolves.toBeNull();
    expect(sent).toEqual([]);
  });

  it('waits, never sends and never cancels, while the computer is away, not ready or busy', async () => {
    const cases: [RemoteComputerState, string][] = [
      [{ ...READY, present: false }, 'computer_away'],
      [{ ...READY, agreed: ['turn.start', 'rules.copy'] }, 'computer_not_ready'],
      [{ ...READY, outboxFull: true }, 'computer_busy'],
    ];
    for (const [state, wait] of cases) {
      const { face, sent } = faceAnswering();
      const request = queuedRun();
      const answer = await remoteHandTo(depsWith(face, state).deps, EFFECT, CTX, request);
      expect(answer).toMatchObject({ kind: 'wait', outcome: { waiting: wait } }); // so its release wakes it
      expect(record.store.get(request.runId)).toMatchObject({ status: 'queued', waitReason: wait });
      expect(sent).toEqual([]);
    }
  });

  it('writes starting, owned by the computer’s boot and leased on the home, before it sends', async () => {
    const { face } = faceAnswering(accepted);
    const { deps, leases } = depsWith(face);
    const request = queuedRun();
    await expect(remoteHandTo(deps, EFFECT, CTX, request)).resolves.toEqual({ kind: 'await' });
    expect(record.store.get(request.runId)).toMatchObject({
      status: 'starting',
      ownerEpoch: remoteRunOwner(HOST, BOOT),
      leaseUntil: null,
    });
    expect(leases.holds(request.runId)).toBe(true);
  });

  it('never cancels a start that got no answer, nor one whose send threw', async () => {
    for (const outcome of [
      { kind: 'no_answer', error: { status: 503, code: 'internal', message: 'gone' } } as const,
      new Error('socket closed'),
    ]) {
      const { face } = faceAnswering(outcome);
      const request = queuedRun();
      await expect(remoteHandTo(depsWith(face).deps, EFFECT, CTX, request)).resolves.toEqual({
        kind: 'await',
      });
      expect(record.store.get(request.runId)?.status).toBe('starting');
    }
  });

  it('sends once more after rules_missing, then waits not ready; not_this_computer waits moving', async () => {
    const twice = faceAnswering(refused('rules_missing'), refused('rules_missing'));
    const first = queuedRun();
    await remoteHandTo(depsWith(twice.face).deps, EFFECT, CTX, first);
    expect(twice.sent).toEqual([first.runId, first.runId]);
    expect(record.store.get(first.runId)).toMatchObject({
      status: 'queued',
      waitReason: 'computer_not_ready',
      ownerEpoch: null,
    });
    expect(twice.released).toEqual([first.runId]);

    const moved = faceAnswering(refused('not_this_computer'));
    const second = queuedRun();
    await remoteHandTo(depsWith(moved.face).deps, EFFECT, CTX, second);
    expect(record.store.get(second.runId)).toMatchObject({
      status: 'queued',
      waitReason: 'moving',
    });
  });

  it('cancels from starting on any other refusal at the door', async () => {
    const { face } = faceAnswering(refused('invalid_agent_path'));
    const request = queuedRun();
    await expect(remoteHandTo(depsWith(face).deps, EFFECT, CTX, request)).resolves.toEqual({
      kind: 'done',
    });
    expect(record.store.get(request.runId)).toMatchObject({
      status: 'cancelled',
      endingDetail: expect.objectContaining({ cancelledBecause: 'invalid_agent_path' }),
    });
  });

  it('is never taken for dead by the home’s own boot recovery, whatever lease was saved', async () => {
    const { face } = faceAnswering(accepted);
    const request = queuedRun();
    await remoteHandTo(depsWith(face).deps, EFFECT, CTX, request);
    const run = record.store.get(request.runId)!;
    // An old saved wall-clock lease long past: still not this home's to end.
    record.store.annotate(run.id, { leaseUntil: 1 });
    expect(record.store.deadLiveRuns().map((dead) => dead.id)).not.toContain(run.id);
  });
});

describe('an answer that comes after the run changed owner (Security S2)', () => {
  const LATER = '01KJXYKJYW4N8QGQ5W4GB6YB02';

  it('writes nothing, and keeps the lease and the sent start, for a cancel or a wait', async () => {
    for (const answer of [refused('invalid_agent_path'), refused('not_this_computer')]) {
      const request = queuedRun();
      const released: string[] = [];
      const face = {
        async start() {
          // While the start is out, the run goes back in line and is sent to the computer's next boot.
          const now = record.store.get(request.runId)!;
          const back = record.store.move(now, 'queued', {
            ownerEpoch: null,
            leaseUntil: null,
            waitReason: null,
          });
          record.store.move(back, 'starting', {
            ownerEpoch: remoteRunOwner(HOST, LATER),
            leaseUntil: null,
          });
          return answer;
        },
        release: (runId: string) => released.push(runId),
      } as unknown as RemoteComputerFace;
      const { deps, leases } = depsWith(face);
      await expect(remoteHandTo(deps, EFFECT, CTX, request)).resolves.toEqual({ kind: 'await' });
      expect(record.store.get(request.runId)).toMatchObject({
        status: 'starting',
        ownerEpoch: remoteRunOwner(HOST, LATER),
      });
      expect(leases.holds(request.runId)).toBe(true);
      expect(released).toEqual([]);
    }
  });

  it('writes nothing for an earlier send once the run was sent again to the same boot', async () => {
    for (const late of [refused('invalid_agent_path'), refused('not_this_computer')]) {
      const request = queuedRun();
      let answerFirst: (outcome: RemoteStartOutcome) => void = () => {};
      const released: string[] = [];
      let sends = 0;
      const face = {
        start: ({ onLeaving }: { onLeaving: () => void }) =>
          (onLeaving(), ++sends) === 1
            ? new Promise<RemoteStartOutcome>((resolve) => (answerFirst = resolve))
            : Promise.resolve(accepted),
        release: (runId: string) => released.push(runId),
      } as unknown as RemoteComputerFace;
      const { deps, leases } = depsWith(face);
      const first = remoteHandTo(deps, EFFECT, CTX, request);
      await vi.waitFor(() => expect(sends).toBe(1));
      // The computer's status holds and owes it nothing: back in line, then sent again to the same boot.
      const status = { bootId: BOOT, held: [], owed: [], owedMore: false };
      applyRemoteStatus({ runs: record.store, leases, release: () => {} }, HOST, status);
      await expect(remoteHandTo(deps, EFFECT, CTX, request)).resolves.toEqual({ kind: 'await' });

      answerFirst(late);
      await expect(first).resolves.toEqual({ kind: 'await' });
      expect(record.store.get(request.runId)).toMatchObject({
        status: 'starting',
        ownerEpoch: remoteRunOwner(HOST, BOOT),
        waitReason: null,
      });
      expect(leases.holds(request.runId)).toBe(true);
      expect(released).toEqual([]);
    }
  });

  it('keeps the lease and the sent start when the cancel’s write fails', async () => {
    const { face, released } = faceAnswering(refused('invalid_agent_path'));
    const { deps, leases } = depsWith(face);
    vi.spyOn(record.starts, 'cancel').mockImplementation(() => {
      throw new Error('database is locked');
    });
    const request = queuedRun();
    await expect(remoteHandTo(deps, EFFECT, CTX, request)).resolves.toEqual({ kind: 'await' });
    expect(record.store.get(request.runId)?.status).toBe('starting');
    expect(leases.holds(request.runId)).toBe(true);
    expect(released).toEqual([]);
  });
});

describe('the store and face picked by binding, then placement (W15)', () => {
  const OTHER = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH02';

  it('binds the chat at starting, once, with its forwarding runtime', async () => {
    const request = queuedRun();
    await remoteHandTo(depsWith(faceAnswering(accepted).face).deps, EFFECT, CTX, request);
    expect(bindings.get(request.sessionId)).toMatchObject({
      hostId: HOST,
      agentId: AGENT,
      runtimeType: 'claude-code',
    });
    expect(runtimes.get(request.sessionId)).toBe('remote:01KJXYKJYW4N8QGQ5W4GB6YH01:claude-code');
  });

  it('keeps a bound chat on its computer: after the agent moves, its runs end there', async () => {
    const first = queuedRun();
    await remoteHandTo(depsWith(faceAnswering(accepted).face).deps, EFFECT, CTX, first);
    const next = { ...queuedRunIn(first.sessionId) };
    const { face, sent } = faceAnswering(accepted);
    await remoteHandTo(depsWith(face, READY, 'c2', OTHER).deps, EFFECT, CTX, next);
    expect(record.store.get(next.runId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'chat_left_behind' },
    });
    expect(sent).toEqual([]);
  });

  it('keeps a chat that runs on this Mac here when its agent is placed on another computer', async () => {
    const request = queuedRun();
    runtimes.set(request.sessionId, 'claude-code');
    const { face, sent } = faceAnswering(accepted);
    await remoteHandTo(depsWith(face).deps, EFFECT, CTX, request);
    expect(record.store.get(request.runId)?.endingDetail.cancelledBecause).toBe('chat_left_behind');
    expect(sent).toEqual([]);
  });

  it('waits not ready when no runtime on that computer would run the agent', async () => {
    const request = queuedRun();
    const { deps } = depsWith(faceAnswering(accepted).face);
    deps.remote!.runtimeTypeOf = () => null;
    await remoteHandTo(deps, EFFECT, CTX, request);
    expect(record.store.get(request.runId)?.waitReason).toBe('computer_not_ready');
    expect(bindings.get(request.sessionId)).toBeUndefined();
  });
});

describe('one runner at a time (W18)', () => {
  const MOVING = { computerId: 'c1', hostId: HOST, moving: true };

  it('waits moving while its agent is being moved, for a new chat and for a bound one', async () => {
    const first = queuedRun();
    await remoteHandTo(depsWith(faceAnswering(accepted).face).deps, EFFECT, CTX, first);
    for (const request of [queuedRun(), queuedRunIn(first.sessionId)]) {
      const { face, sent } = faceAnswering(accepted);
      const { deps } = depsWith(face);
      deps.remote!.placementOf = () => MOVING;
      await remoteHandTo(deps, EFFECT, CTX, request);
      expect(record.store.get(request.runId)?.waitReason).toBe('moving');
      expect(sent).toEqual([]);
    }
  });

  it('sends nothing for a move asked after the start was read and before it was written', async () => {
    const { face, sent } = faceAnswering(accepted);
    const { deps, leases } = depsWith(face);
    const still = deps.remote!.placementOf;
    let reads = 0;
    deps.remote!.placementOf = (agentId) => (++reads === 1 ? still(agentId) : MOVING);
    const request = queuedRun();
    await expect(remoteHandTo(deps, EFFECT, CTX, request)).resolves.toMatchObject({
      kind: 'wait',
      outcome: { waiting: 'moving' },
    });
    expect(record.store.get(request.runId)).toMatchObject({ status: 'queued', ownerEpoch: null });
    expect(sent).toEqual([]);
    expect(leases.holds(request.runId)).toBe(false);
    expect(bindings.get(request.sessionId)).toBeUndefined();
  });

  it('sends only where the computer’s boot now names the agent’s lease', async () => {
    const { face, sent } = faceAnswering(accepted);
    const { deps, faults } = depsWith(face);
    const asked: string[][] = [];
    let named = false;
    deps.remote!.leaseNamed = (...asks) => (asked.push(asks), named);
    const request = queuedRun();
    await remoteHandTo(deps, EFFECT, CTX, request);
    expect(asked).toEqual([[HOST, AGENT, BOOT]]);
    expect(record.store.get(request.runId)).toMatchObject({
      status: 'queued',
      waitReason: 'moving',
    });
    expect(sent).toEqual([]);
    named = true;
    await remoteHandTo(deps, EFFECT, CTX, request);
    expect(sent).toEqual([request.runId]);
    expect(faults).toEqual([]);
  });

  it('counts not_this_computer as a fault only with no move under way, and never cancels', async () => {
    const plain = depsWith(faceAnswering(refused('not_this_computer')).face);
    const first = queuedRun();
    await remoteHandTo(plain.deps, EFFECT, CTX, first);
    expect(plain.faults).toEqual([HOST]);

    const during = depsWith(faceAnswering(refused('not_this_computer')).face);
    const still = during.deps.remote!.placementOf;
    let reads = 0;
    // The move is asked while the start is on its way.
    during.deps.remote!.placementOf = (agentId) => (++reads <= 2 ? still(agentId) : MOVING);
    const second = queuedRun();
    await remoteHandTo(during.deps, EFFECT, CTX, second);
    expect(during.faults).toEqual([]);
    for (const { runId } of [first, second]) {
      expect(record.store.get(runId)).toMatchObject({ status: 'queued', waitReason: 'moving' });
    }
  });

  it('parks typed words in a chat its agent left: no pass and no other wake takes it, only a move', async () => {
    const elsewhere = typedRun();
    runtimes.set(elsewhere.sessionId, 'claude-code');
    const { deps } = depsWith(faceAnswering().face);
    const effects = record.effects;
    const { id } = effects.leaseNext('home-boot', 1_000)!;
    const answer = await remoteHandTo(deps, EFFECT, CTX, elsewhere);
    expect(answer).toMatchObject({ kind: 'wait', outcome: { waiting: 'bound_elsewhere' } });
    if (answer?.kind !== 'wait') throw new Error('it waits');
    effects.release({ id, owner: 'home-boot' }, answer.retryAt, answer.outcome);
    effects.wakeAllStarts();
    expect(effects.leaseNext('home-boot', 1_000)).toBeUndefined();
    effects.wakeAllStarts(true);
    expect(effects.leaseNext('home-boot', 1_000)?.runId).toBe(elsewhere.runId);
  });
});

describe('placement is read again at every send (Security’s condition on the S6b ruling)', () => {
  const OTHER = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH02';

  it('sends a run put back in line where its computer is reached now, never the old one', async () => {
    const old = faceAnswering(accepted);
    const request = typedRun();
    await remoteHandTo(depsWith(old.face).deps, EFFECT, CTX, request);
    // The computer's status does not hold it: back in line, a new attempt.
    const status = { bootId: BOOT, held: [], owed: [], owedMore: false };
    const leases = new RemoteLeases(() => 0);
    applyRemoteStatus({ runs: record.store, leases, release: () => {} }, HOST, status);
    expect(record.store.get(request.runId)?.status).toBe('queued');

    // Its agent is placed on another computer now: the old one gets nothing, and the
    // chat waits rather than follow its agent (§9).
    const moved = faceAnswering(accepted);
    const away = depsWith(moved.face, READY, 'c2', OTHER).deps;
    away.remote!.faceFor = (id) => (id === 'c1' ? old.face : moved.face);
    await remoteHandTo(away, EFFECT, CTX, request);
    expect(record.store.get(request.runId)?.waitReason).toBe('bound_elsewhere');
    expect([old.sent, moved.sent]).toEqual([[request.runId], []]);

    // Placed back, its computer now reached on another channel: the start goes there.
    const now = faceAnswering(accepted);
    const back = depsWith(now.face).deps;
    back.remote!.computerOfHost = () => 'c3';
    back.remote!.faceFor = (id) => (id === 'c3' ? now.face : old.face);
    await remoteHandTo(back, EFFECT, CTX, request);
    expect(now.sent).toEqual([request.runId]);
    expect(old.sent).toEqual([request.runId]);
  });
});

describe('paths on the computer (O7)', () => {
  it('sends the computer’s own home as the cwd, and never a folder of the home', async () => {
    const { face, requests } = faceAnswering(accepted);
    const request = {
      ...queuedRun(),
      cwd: '/Users/someone/agents/agent-1',
      additionalDirectories: [{ path: '/Users/someone/shared', access: 'read' as const }],
    };
    await remoteHandTo(depsWith(face).deps, EFFECT, CTX, request);
    expect(requests[0]?.cwd).toBe('/computer/agents/agent-1');
    expect(requests[0]).not.toHaveProperty('additionalDirectories');
  });

  it('waits not ready until the computer has answered where the agent lives there', async () => {
    const { face, sent } = faceAnswering(accepted);
    const { deps } = depsWith(face);
    deps.remote!.homeOnComputer = () => null;
    const request = queuedRun();
    await remoteHandTo(deps, EFFECT, CTX, request);
    expect(record.store.get(request.runId)?.waitReason).toBe('computer_not_ready');
    expect(sent).toEqual([]);
  });
});
