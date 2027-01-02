/**
 * @vitest-environment node
 *
 * A stop recorded while a start to another computer got no answer, though the
 * computer took the run (spec `space-computer-contract` §5.2 "The per-run
 * stop"; Security's follow-up S3): the first status that lists the run as
 * held sends the stop, once. Driven through the real hand-over, face, run
 * record and status reconciliation; only the computer's end is made up.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { REMOTE_COMPUTER_MIN_FEATURES } from '@dorkos/shared/wire/features';
import { homeComputers } from '../../../services/core/hub-relay/index.js';
import {
  ComputerFaces,
  installComputerFaces,
} from '../../../services/core/hub-relay/remote-face/computer-faces.js';
import {
  HomeRules,
  type RulesChannel,
} from '../../../services/core/hub-relay/rules-copy/home-rules.js';
import { RULES } from '../../../services/core/session-relay/rules-copy/__tests__/rules-fixture.js';
import type { TurnEffect } from '../../../services/runs/effects/effect-store.js';
import { remoteHandTo } from '../../../services/runs/effects/handlers/start-remote.js';
import type { StartTurnDeps } from '../../../services/runs/effects/handlers/start-turn.js';
import {
  getRunRecord,
  installRunRecord,
  uninstallRunRecord,
} from '../../../services/runs/index.js';
import { ChatComputerBindings } from '../../../services/runs/remote-runs/chat-bindings.js';
import { sendLateStop } from '../../../services/runs/remote-runs/late-stops.js';
import { remoteRunLeases } from '../../../services/runs/remote-runs/remote-lease.js';
import { writeStopReceipt, writeStopRequest } from '../../../services/runs/run-stops.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import { reconcileRemoteRuns } from '../remote-reconcile.js';

const COMPUTER = 'late-stop-computer';
const RECORD = '01KJXYKJYW4N8QGQ5W4GB6YH01';
const HOST = `dork:host:${RECORD}`;
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const { privateKey } = generateKeyPairSync('ed25519');

let ops: string[];
let faces: ComputerFaces<never>;
let bindings: ChatComputerBindings;
/** Runs as the start reaches the computer, before its answer is lost. */
let onStart: (runId: string) => unknown;
/** Answers each `turn.stop`; `null` loses the answer. */
let onStop: () => Promise<InterruptReceipt | null>;
let statusSeq = 0;

/** The computer's end: it acknowledges copies, takes starts whose answer is lost, and stops runs. */
const channel: RulesChannel = {
  computerId: COMPUTER,
  async sendControl(_features, encode, parse) {
    const { request } = JSON.parse(encode('c1')!) as {
      request: { op: string; runId?: string; run?: { runId: string } };
    };
    const runId = request.runId ?? request.run!.runId;
    ops.push(request.op);
    if (request.op === 'rules.put') return { ok: true, body: parse({ runId, version: 1 }) };
    if (request.op === 'turn.stop') {
      const receipt = await onStop();
      if (receipt !== null) return { ok: true, body: parse(receipt) };
    } else await onStart(runId);
    return { ok: false, error: { status: 503, code: 'internal', message: 'Not connected.' } };
  },
};

beforeEach(() => {
  const db = createTestDb();
  installRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true });
  bindings = new ChatComputerBindings(db);
  ops = [];
  onStart = () => {};
  onStop = async () => ({ outcome: 'closed', runtime: 'claude-code' });
  const rules = new HomeRules({
    builder: { rules: () => RULES },
    lease: { leftMs: () => 300_000 },
    versions: { next: () => 1 },
    sign: (data) => sign(null, data, privateKey),
  });
  faces = new ComputerFaces<never>(
    () => undefined,
    () => null,
    () => ({
      channel: () => channel,
      latest: () => homeComputers.reports.latest(COMPUTER)?.runs ?? null,
      rules,
      hostId: () => RECORD,
      cards: () => null,
      kept: () => null,
    })
  );
  installComputerFaces(faces);
});
afterEach(() => {
  installComputerFaces(null);
  uninstallRunRecord();
});

/** Send a run to the computer; its start gets no answer. */
async function startUnanswered(): Promise<string> {
  const { store, starts } = getRunRecord()!;
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  const request: TurnStartRequest = {
    runId: run.id,
    attempt: 1,
    sessionId: run.sessionId,
    agentId: AGENT,
    content: 'Deploy the fix.',
    origin: { kind: 'resume' },
    wireOrigin: 'chat',
    tier: 'owner',
  };
  const face = faces.for(COMPUTER);
  if (face?.kind !== 'remote') throw new Error('no remote face');
  const deps = {
    runs: store,
    starts,
    remote: {
      placementOf: () => ({ computerId: COMPUTER, hostId: HOST }),
      bindingOf: (sessionId: string) => bindings.get(sessionId),
      boundHere: () => false,
      computerOfHost: () => COMPUTER,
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
      faceFor: () => face.face,
      startOf: (_run: unknown, sent: TurnStartRequest) => ({
        request: sent,
        promptFacts: { tasksEnabled: false, relayEnabled: false, memoryBenched: false },
        blocks: async () => ({ unmarkedTurnClause: 'carries no outsider mark' }),
        copy: {
          computerId: COMPUTER,
          agentId: AGENT,
          runId: run.id,
          sessionId: run.sessionId,
          phase: 'turn' as const,
        },
      }),
      leases: remoteRunLeases,
      sendLateStop,
      leaseNamed: () => true,
    },
  } as unknown as StartTurnDeps;
  const answer = await remoteHandTo(
    deps,
    { attempts: 0 } as TurnEffect,
    { now: () => 1_000 } as never,
    request
  );
  expect(answer).toEqual({ kind: 'await' });
  return run.id;
}

/** A status from the computer that lists these runs as held, applied as startup applies one. */
function status(held: string[]): void {
  homeComputers.reports.apply(
    COMPUTER,
    `01KJXYKJYW4N8QGQ5W4GB6Z${String(++statusSeq).padStart(3, '0')}`,
    {
      bootId: BOOT,
      held: held.map((runId) => ({ runId, rulesVersion: 1 })),
      owed: [],
      owedMore: false,
      chats: [],
      facts: [],
      factsMore: false,
      asks: [],
      runtimes: [],
      outboxFull: false,
    }
  );
  reconcileRemoteRuns(RECORD, COMPUTER);
  void faces.statusApplied(COMPUTER);
}

const stops = () => ops.filter((op) => op === 'turn.stop').length;
const asked = (runId: string) => getRunRecord()!.store.get(runId)?.endingDetail.stopRequests;
/** Let every send a status started settle. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

describe('a stop recorded while the start got no answer', () => {
  // DorkOS's own stop: also the one after a stricter copy no computer acknowledged.
  const stop = (runId: string) => getRunRecord()!.port.stop(runId, 'dork:system:dorkos');

  it('is sent by the first status that holds the run, once, with its receipt', async () => {
    onStart = stop;
    const runId = await startUnanswered();
    expect(stops()).toBe(0);
    status([runId]);
    await vi.waitFor(() => expect(asked(runId)?.[0]?.outcome).toBe('closed'));
    status([runId]);
    await settled();
    expect(stops()).toBe(1);
  });

  it('is sent once when a second status comes while the first’s stop is on its way', async () => {
    let answer: (receipt: InterruptReceipt) => void = () => {};
    onStop = () => new Promise((resolve) => (answer = resolve));
    const runId = await startUnanswered();
    await stop(runId);
    status([runId]);
    await vi.waitFor(() => expect(stops()).toBe(1));
    status([runId]);
    await settled();
    expect(stops()).toBe(1);
    answer({ outcome: 'closed', runtime: 'claude-code' });
    await vi.waitFor(() => expect(asked(runId)?.[0]?.outcome).toBe('closed'));
  });

  it('is sent too when the run’s start was reported before the status', async () => {
    onStart = stop;
    const runId = await startUnanswered();
    const { store } = getRunRecord()!;
    store.move(store.get(runId)!, 'started', { startedAt: store.stamp() });
    status([runId]);
    await vi.waitFor(() => expect(store.get(runId)?.ending).toBe('stopped'));
    expect(stops()).toBe(1);
  });

  it('writes no receipt that came after the run was sent again', async () => {
    onStart = stop;
    const runId = await startUnanswered();
    onStop = async () => {
      remoteRunLeases.lease(runId);
      return { outcome: 'closed', runtime: 'claude-code' };
    };
    status([runId]);
    await vi.waitFor(() => expect(stops()).toBe(1));
    await settled();
    expect(asked(runId)?.[0]?.outcome).toBeUndefined();
  });

  it('sends nothing for a held run nobody stopped', async () => {
    const runId = await startUnanswered();
    status([runId]);
    await settled();
    expect(stops()).toBe(0);
  });
});

describe('a stop the home restarted before its computer had it', () => {
  /** A turn of that boot, running, with a stop written down and no face that knows it. */
  function stoppedThere(
    boot: string,
    openedBy: 'runtime' | 'caller' = 'runtime',
    outcome?: InterruptReceipt['outcome'],
    via: 'stop' | 'pause' = 'stop'
  ): string {
    const { store } = getRunRecord()!;
    const run = store.create({
      chatKey: CHAT,
      status: 'queued',
      openedBy,
      origin: null,
    });
    const ownerEpoch = remoteRunOwner(HOST, boot);
    const starting = store.move(run, 'starting', { ownerEpoch, leaseUntil: null });
    store.move(starting, 'started', { startedAt: store.stamp() });
    const ask = writeStopRequest(store, { runId: run.id }, { via })!;
    if (outcome) writeStopReceipt(store, ask, { outcome });
    return run.id;
  }

  it('goes at the next status that holds the turn, and again after a send that is lost', async () => {
    const runId = stoppedThere(BOOT);
    status([]);
    await settled();
    expect(stops()).toBe(0);
    onStop = async () => null;
    status([runId]);
    await vi.waitFor(() => expect(asked(runId)?.[0]?.outcome).toBe('unconfirmed'));
    onStop = async () => ({ outcome: 'closed', runtime: 'claude-code' });
    for (let again = 0; again < 2; again += 1) {
      status([runId]);
      await settled();
      expect(stops()).toBe(2);
    }
  });

  it.each([
    ['stop', 'runtime'],
    ['stop', 'caller'],
    ['pause', 'runtime'],
    ['pause', 'caller'],
  ] as const)(
    'a %s answered unconfirmed before the restart is sent once more for a turn the %s opened',
    async (via, openedBy) => {
      const runId = stoppedThere(BOOT, openedBy, 'unconfirmed', via);
      for (let again = 0; again < 2; again += 1) {
        status([runId]);
        await settled();
        expect(stops()).toBe(1);
      }
      expect(asked(runId)).toHaveLength(1);
      expect(asked(runId)?.[0]?.outcome).toBe('unconfirmed');
    }
  );

  it('answered unconfirmed, then lost again after the restart, goes with the next status', async () => {
    const runId = stoppedThere(BOOT, 'caller', 'unconfirmed');
    onStop = async () => null;
    status([runId]);
    await settled();
    onStop = async () => ({ outcome: 'closed', runtime: 'claude-code' });
    const before = stops();
    for (let again = 0; again < 2; again += 1) {
      status([runId]);
      await settled();
    }
    expect(stops()).toBe(before + 1);
  });

  it('a pause with no receipt goes at the next status that holds the turn, and gets one', async () => {
    const runId = stoppedThere(BOOT, 'caller', undefined, 'pause');
    status([runId]);
    await vi.waitFor(() => expect(asked(runId)?.[0]?.outcome).toBe('closed'));
    status([runId]);
    await settled();
    expect(stops()).toBe(1);
  });

  it('is never sent again once its computer confirmed it', async () => {
    status([stoppedThere(BOOT, 'caller', 'closed')]);
    await settled();
    expect(stops()).toBe(0);
  });

  it('is never sent for a turn another boot opened', async () => {
    status([stoppedThere('01KJXYKJYW4N8QGQ5W4GB6YB09')]);
    await settled();
    expect(stops()).toBe(0);
  });
});
