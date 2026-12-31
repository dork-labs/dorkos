/**
 * A stop pressed before a remote start leaves the home (spec
 * `space-computer-contract` §5.2 "The per-run stop"; W16, the D3 lead's
 * ruling): the stop recorded on the run keeps its `turn.start` from being
 * sent, and the run ends there, cancelled as stopped, never run on the
 * computer afterwards. A start with no stop goes as before.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { REMOTE_COMPUTER_MIN_FEATURES } from '@dorkos/shared/wire/features';
import { RemoteComputerFace } from '../../../../core/hub-relay/remote-face/remote-face.js';
import { HomeRules, type RulesChannel } from '../../../../core/hub-relay/rules-copy/home-rules.js';
import { RULES } from '../../../../core/session-relay/rules-copy/__tests__/rules-fixture.js';
import { createRunRecord, type RunRecord } from '../../../index.js';
import { sendLateStop } from '../../../remote-runs/late-stops.js';
import { RemoteLeases } from '../../../remote-runs/remote-lease.js';
import { ChatComputerBindings } from '../../../remote-runs/chat-bindings.js';
import { writeStopReceipt, writeStopRequest } from '../../../run-stops.js';
import type { TurnEffect } from '../../effect-store.js';
import { remoteHandTo } from '../start-remote.js';
import type { StartTurnDeps } from '../start-turn.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const { privateKey } = generateKeyPairSync('ed25519');

let record: RunRecord;
let close: () => void;
let bindings: ChatComputerBindings;

beforeEach(() => {
  const db = createTestDb();
  close = () => db.$client.close();
  record = createRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true });
  bindings = new ChatComputerBindings(db);
});
afterEach(() => close());

/**
 * A computer that acknowledges copies, accepts starts and closes stops; `onPut`
 * runs as a copy arrives, `onStart` as a start does, before it is answered.
 */
function computer(onPut: (runId: string) => void, onStart: (runId: string) => unknown = () => {}) {
  const ops: string[] = [];
  const channel: RulesChannel = {
    computerId: 'c1',
    async sendControl(_features, encode, parse) {
      const { request } = JSON.parse(encode('c1')!) as {
        request: { op: string; runId?: string; run?: { runId: string } };
      };
      const runId = request.runId ?? request.run!.runId;
      ops.push(request.op);
      if (request.op === 'rules.put') {
        onPut(runId);
        return { ok: true, body: parse({ runId, version: 1 }) };
      }
      if (request.op === 'turn.stop') {
        return { ok: true, body: parse({ outcome: 'closed', runtime: 'claude-code' }) };
      }
      await onStart(runId);
      return { ok: true, body: parse({ accepted: true }) };
    },
  };
  const rules = new HomeRules({
    builder: { rules: () => RULES },
    versions: { next: () => 1 },
    lease: { leftMs: () => 300_000 },
    sign: (data) => sign(null, data, privateKey),
  });
  const face = new RemoteComputerFace({
    channel: () => channel,
    latest: () => null,
    rules,
    hostId: () => null,
    cards: () => null,
    kept: () => null,
  });
  return { face, ops };
}

/** The handler's deps over one computer's face. */
function depsOver(face: RemoteComputerFace): StartTurnDeps {
  return {
    runs: record.store,
    starts: record.starts,
    remote: {
      placementOf: () => ({ computerId: 'c1', hostId: HOST, moving: false }),
      bindingOf: (sessionId: string) => bindings.get(sessionId),
      boundHere: () => false,
      computerOfHost: () => 'c1',
      agentOfChat: () => undefined,
      bindings,
      agentOfStart: (_request: unknown, agentId: string) => ({ agentId, path: '/a', onChat: true }),
      saveFirstStart: () => true,
      refusalOf: () => null,
      runtimeTypeOf: () => 'claude-code',
      homeOnComputer: () => '/computer/agents/agent-1',
      stateOf: () => ({
        present: true,
        agreed: [...REMOTE_COMPUTER_MIN_FEATURES],
        bootId: BOOT,
        outboxFull: false,
      }),
      faceFor: () => face,
      startOf: (_run: unknown, request: TurnStartRequest) => ({
        request,
        promptFacts: { tasksEnabled: false, relayEnabled: false, memoryBenched: false },
        blocks: async () => ({ unmarkedTurnClause: 'carries no outsider mark' }),
        copy: {
          computerId: 'c1',
          agentId: AGENT,
          runId: request.runId,
          sessionId: request.sessionId,
          phase: 'turn' as const,
        },
      }),
      leases: new RemoteLeases(() => 0),
      sendLateStop,
      leaseNamed: () => true,
      noteNoLease: () => undefined,
    },
  } as unknown as StartTurnDeps;
}

/** A queued run of the placed agent, and its admitted start. */
function queued(): TurnStartRequest {
  const run = record.store.create({
    chatKey: '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b',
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

const EFFECT = { attempts: 0 } as TurnEffect;
const CTX = { now: () => 1_000 } as never;

describe('a stop pressed before the start leaves', () => {
  it('keeps the start on the home, and the run ends stopped', async () => {
    const request = queued();
    // The Stop button, while the copy is on its way: the run is `starting` on the home.
    const { face, ops } = computer((runId) =>
      writeStopRequest(record.store, { runId }, { via: 'stop' })
    );
    await expect(remoteHandTo(depsOver(face), EFFECT, CTX, request)).resolves.toEqual({
      kind: 'done',
    });
    expect(ops).toEqual(['rules.put']);
    expect(record.store.get(request.runId)).toMatchObject({
      status: 'cancelled',
      endingDetail: expect.objectContaining({ cancelledBecause: 'stopped' }),
    });
    expect(face.holds(request.runId)).toBe(false);
  });

  it('is never sent once the run went back in line while its copy was on its way (W17)', async () => {
    const request = queued();
    const sent: { deps?: StartTurnDeps } = {};
    const { face, ops } = computer((runId) => {
      const run = record.store.get(runId)!;
      record.store.move(run, 'queued', { ownerEpoch: null, leaseUntil: null });
      sent.deps!.remote!.leases.drop(runId);
    });
    sent.deps = depsOver(face);
    await remoteHandTo(sent.deps, EFFECT, CTX, request);
    expect(ops).toEqual(['rules.put']);
    expect(record.store.get(request.runId)?.status).toBe('queued');
  });

  it('sends the start as before when nobody stopped it', async () => {
    const request = queued();
    const { face, ops } = computer(() => {});
    await expect(remoteHandTo(depsOver(face), EFFECT, CTX, request)).resolves.toEqual({
      kind: 'await',
    });
    expect(ops).toEqual(['rules.put', 'turn.start']);
  });
});

describe('a stop recorded while the start is on its way (Security, on W16)', () => {
  it('reaches the computer as soon as it answers, with its receipt on the request', async () => {
    const request = queued();
    // The port's own stop (a task's, DorkOS's), after the start left and before its answer:
    // it leaves a `starting` run to its start, sending nothing itself.
    const { face, ops } = computer(
      () => {},
      (runId) => record.port.stop(runId, 'dork:system:dorkos')
    );
    await remoteHandTo(depsOver(face), EFFECT, CTX, request);
    expect(ops).toEqual(['rules.put', 'turn.start', 'turn.stop']);
    expect(record.store.get(request.runId)?.endingDetail.stopRequests).toEqual([
      expect.objectContaining({ via: 'stop', outcome: 'closed' }),
    ]);
  });

  it('sends no second stop for one a door already sent', async () => {
    const request = queued();
    const { face, ops } = computer(
      () => {},
      (runId) => {
        const ref = writeStopRequest(record.store, { runId }, { via: 'stop' })!;
        writeStopReceipt(record.store, ref, { outcome: 'acked' });
      }
    );
    await remoteHandTo(depsOver(face), EFFECT, CTX, request);
    expect(ops).toEqual(['rules.put', 'turn.start']);
  });
});
