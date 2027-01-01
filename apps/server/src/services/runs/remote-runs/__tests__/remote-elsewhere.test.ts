/**
 * Every hand-over path asks the one rule of where a run goes (spec
 * `space-computer-contract` §6.1, §6.4; W15): a hand-over now never gives a
 * run of an agent on another computer to this Mac's face, and a prepared
 * launch is refused for one, on a real run record.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ComputerTurnPort } from '../../../session/turn-port/index.js';
import type { RemoteStartDeps } from '../../effects/handlers/start-remote.js';
import { createRunRecord, type RunRecord } from '../../index.js';
import { RemoteChatQueue } from '../remote-chat-queue.js';
import { RemoteLeases } from '../remote-lease.js';
import { belongsElsewhere, leaveToRemote } from '../remote-elsewhere.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';

let record: RunRecord;
let db: ReturnType<typeof createTestDb>;
/** What this Mac's face was asked to start. */
let startedHere: string[];

/** A remote hand-over whose agent is placed on `placedOn`, and whose chats run here when `here`. */
function remoteWith(placedOn: string | null, here = false): RemoteStartDeps {
  return {
    placementOf: () => (placedOn ? { computerId: placedOn, hostId: HOST, moving: false } : null),
    bindingOf: () => undefined,
    boundHere: () => here,
    computerOfHost: () => 'c1',
    agentOfChat: () => undefined,
    bindings: { bind: () => true },
    agentOfStart: (_request: unknown, agentId: string) => ({ agentId, path: '/a', onChat: true }),
    saveFirstStart: () => true,
    refusalOf: () => null,
    runtimeTypeOf: () => 'claude-code',
    homeOnComputer: () => '/computer/agents/agent-1',
    stateOf: () => ({ present: false, agreed: [], bootId: null, outboxFull: false }),
    faceFor: () => {
      throw new Error('not reached');
    },
    startOf: () => {
      throw new Error('not reached');
    },
    leases: new RemoteLeases(() => 0),
    leaseNamed: () => true,
    noteNoLease: () => undefined,
    queue: new RemoteChatQueue(db),
    stopRun: async () => undefined,
    untoldAnswers: { spendUnused: () => false, record: () => {} },
    sendLateStop: async () => {},
  };
}

/** This Mac's face, recording each start. */
const macFace = {
  start: async (request: { runId: string }) => {
    startedHere.push(request.runId);
    return { accepted: true };
  },
  holds: () => false,
  withdraw: () => true,
} as unknown as ComputerTurnPort;

beforeEach(() => {
  db = createTestDb();
  startedHere = [];
});
afterEach(() => db.$client.close());

/** A record whose hand-overs know `remote`. */
function recordWith(remote: RemoteStartDeps) {
  record = createRunRecord(db, {
    epoch: 'home-boot',
    ownerHolds: () => true,
    computer: () => macFace,
    remote,
  });
  return record;
}

describe('leaveToRemote', () => {
  it('leaves a run of an unplaced agent here, and never gives a placed one to this Mac', () => {
    const rec = recordWith(remoteWith(null));
    const run = rec.store.create({
      chatKey: 'chat-1',
      agentId: AGENT,
      status: 'queued',
      openedBy: 'caller',
      origin: null,
    });
    expect(leaveToRemote(remoteWith(null), rec.starts, run)).toEqual({ kind: 'here' });
    expect(leaveToRemote(remoteWith('c1'), rec.starts, run)).toEqual({ kind: 'sent_on' });
    expect(leaveToRemote(remoteWith('c1', true), rec.starts, run)).toEqual({
      kind: 'ended',
    });
    expect(rec.store.get(run.id)?.endingDetail.cancelledBecause).toBe('chat_left_behind');
  });

  it('refuses a prepared launch for an agent on another computer before anything is saved', () => {
    expect(belongsElsewhere(remoteWith('c1'), 'chat-1', AGENT)).toBe(true);
    expect(belongsElsewhere(remoteWith(null), 'chat-1', AGENT)).toBe(false);
    expect(belongsElsewhere(undefined, 'chat-1', AGENT)).toBe(false);
  });
});

describe('a hand-over now', () => {
  const input = {
    sessionId: '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b',
    agentId: AGENT,
    content: 'Tidy the tests.',
    origin: { kind: 'resume' as const },
    tier: 'owner' as const,
  };

  it('never hands a run of an agent on another computer to this Mac’s face', async () => {
    const answer = await recordWith(remoteWith('c1')).handOver(input);
    expect(answer.kind).toBe('waiting');
    expect(startedHere).toEqual([]);
  });

  it('hands a run of an unplaced agent to this Mac’s face, as before', async () => {
    await recordWith(remoteWith(null)).handOver(input);
    expect(startedHere).toHaveLength(1);
  });
});
