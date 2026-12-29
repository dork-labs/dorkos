/**
 * The home's status handler for remote runs (spec `space-computer-contract`
 * §5.2 item 6, D1; Security's condition for W15), on a real run record: a run
 * this home sent and the computer holds has its lease renewed; one it never
 * received is sent again; and every run this home did not send to that boot
 * is left exactly as it was.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { createRunRecord, type RunRecord } from '../../index.js';
import type { TurnRun } from '../../run-store.js';
import { writeStopReceipt, writeStopRequest } from '../../run-stops.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { RemoteLeases } from '../remote-lease.js';
import type { RulesChannel } from '../../../core/hub-relay/rules-copy/home-rules.js';
import { RemoteComputerFace } from '../../../core/hub-relay/remote-face/remote-face.js';
import { applyRemoteStatus, decideEarlierBoots } from '../status-handler.js';
import { NO_CARDS, ackedRules } from '../../../core/hub-relay/remote-face/__tests__/face-deps.js';

const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const OTHER_HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH02';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const EARLIER_BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB00';

let record: RunRecord;
let close: () => void;
let clock = 0;
let leases: RemoteLeases;

beforeEach(() => {
  const db = createTestDb();
  close = () => db.$client.close();
  record = createRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true });
  clock = 0;
  leases = new RemoteLeases(() => clock);
});
afterEach(() => {
  vi.restoreAllMocks();
  close();
});

/** A run in `status`, owned by `owner`, opened by `openedBy`. */
function runOwnedBy(
  owner: string,
  status: 'starting' | 'started' = 'starting',
  openedBy: TurnRun['openedBy'] = 'caller'
): TurnRun {
  const queued = record.store.create({
    chatKey: `chat-${Math.random()}`,
    status: 'queued',
    openedBy,
    origin: null,
  });
  const starting = record.store.move(queued, 'starting', { ownerEpoch: owner, leaseUntil: null });
  const run = status === 'started' ? record.store.move(starting, 'started') : starting;
  leases.lease(run.id);
  return run;
}

/** A status from this boot. */
const status = (held: string[], owed: string[] = []) => ({
  bootId: BOOT,
  held: held.map((runId) => ({ runId, rulesVersion: 1 })),
  owed,
  owedMore: false,
});

const apply = (s: ReturnType<typeof status>) =>
  applyRemoteStatus({ runs: record.store, leases, release: () => {} }, HOST, s);

describe('applyRemoteStatus', () => {
  it('renews the lease of a run the computer holds or owes a fact for, and of no other', () => {
    const held = runOwnedBy(remoteRunOwner(HOST, BOOT));
    const owed = runOwnedBy(remoteRunOwner(HOST, BOOT));
    const silent = runOwnedBy(remoteRunOwner(HOST, BOOT), 'started');
    clock = 400_000; // Past the first lease (390 s): only a renewal holds it now.
    apply(status([held.id], [owed.id]));
    expect(leases.holds(held.id)).toBe(true);
    // Owed a fact: its computer is in contact about it, so it does not lapse meanwhile.
    expect(leases.holds(owed.id)).toBe(true);
    expect(leases.holds(silent.id)).toBe(false);
    expect(record.store.get(held.id)?.status).toBe('starting');
    expect(record.store.get(owed.id)?.status).toBe('starting');
  });

  it.each([
    ['caller', 'stop'],
    ['runtime', 'stop'],
    ['caller', 'pause'],
    ['runtime', 'pause'],
  ] as const)(
    'renews no lease of a %s run once its %s was answered, whatever the computer says',
    (openedBy, via) => {
      const run = runOwnedBy(remoteRunOwner(HOST, BOOT), 'started', openedBy);
      const ask = writeStopRequest(record.store, { runId: run.id }, { via })!;
      clock = 300_000;
      apply(status([run.id]));
      clock = 400_000; // Past the first lease: the stop had no answer yet, so it was renewed.
      expect(leases.holds(run.id)).toBe(true);
      writeStopReceipt(record.store, ask, { outcome: 'unconfirmed' });
      apply({ ...status([], [run.id]), owedMore: true });
      apply(status([run.id]));
      clock = 700_000;
      expect(leases.holds(run.id)).toBe(false);
    }
  );

  it('sends again a run it started that the computer never received (D1)', () => {
    const lost = runOwnedBy(remoteRunOwner(HOST, BOOT));
    apply(status([]));
    expect(record.store.get(lost.id)).toMatchObject({
      status: 'queued',
      ownerEpoch: null,
      waitReason: null,
    });
  });

  it('keeps the lease and the sent start when the requeue’s write fails', () => {
    const lost = runOwnedBy(remoteRunOwner(HOST, BOOT));
    const released: string[] = [];
    vi.spyOn(record.store, 'move').mockImplementation(() => {
      throw new Error('database is locked');
    });
    const deps = { runs: record.store, leases, release: (runId: string) => released.push(runId) };
    expect(() => applyRemoteStatus(deps, HOST, status([]))).toThrow('database is locked');
    expect(record.store.get(lost.id)?.status).toBe('starting');
    expect(leases.holds(lost.id)).toBe(true);
    expect(released).toEqual([]);
  });
});

describe('a run that moved between the decision and the write (Security, on #6211)', () => {
  it.each([
    ['leaves starting', (run: TurnRun) => record.store.move(run, 'started')],
    [
      'changes owner',
      (run: TurnRun) =>
        record.store.annotate(run.id, { ownerEpoch: remoteRunOwner(OTHER_HOST, BOOT) }),
    ],
  ])('when the run %s, drops no lease and lets go of nothing', (_what, change) => {
    const lost = runOwnedBy(remoteRunOwner(HOST, BOOT));
    const released: string[] = [];
    // The decision reads the rows first; the change lands just as the requeue's write reads the run.
    const get = record.store.get.bind(record.store);
    let changed = false;
    vi.spyOn(record.store, 'get').mockImplementation((runId: string) => {
      if (!changed && runId === lost.id) {
        changed = true;
        change(get(runId)!);
      }
      return get(runId);
    });
    const deps = { runs: record.store, leases, release: (runId: string) => released.push(runId) };
    const result = applyRemoteStatus(deps, HOST, status([]));
    expect(result.decisions).toEqual([expect.objectContaining({ runId: lost.id, kind: 'resend' })]);
    expect(record.store.get(lost.id)?.status).not.toBe('queued');
    expect(leases.holds(lost.id)).toBe(true);
    expect(released).toEqual([]);
  });
});

describe('only runs this home sent (Security, W15), through the real handler', () => {
  it('never adopts, stops or rewrites a run the computer opened, even when not held', () => {
    const opened = runOwnedBy(remoteRunOwner(HOST, BOOT), 'started', 'runtime');
    const before = record.store.get(opened.id);
    const result = apply(status([]));
    expect(record.store.get(opened.id)).toEqual(before);
    expect(result.decisions).toEqual([]);
  });

  it('never adopts a run another home sent: it is only reported as untouched', () => {
    const result = apply(status(['01KJXYKJYW4N8QGQ5W4GB6YR99']));
    expect(result.untouched).toEqual(['01KJXYKJYW4N8QGQ5W4GB6YR99']);
    expect(record.store.get('01KJXYKJYW4N8QGQ5W4GB6YR99')).toBeUndefined();
  });

  it('never rewrites a run of an earlier boot or of another computer', () => {
    const earlier = runOwnedBy(remoteRunOwner(HOST, EARLIER_BOOT));
    const elsewhere = runOwnedBy(remoteRunOwner(OTHER_HOST, BOOT));
    const before = [record.store.get(earlier.id), record.store.get(elsewhere.id)];
    apply(status([]));
    expect([record.store.get(earlier.id), record.store.get(elsewhere.id)]).toEqual(before);
  });
});

describe('a run put back in line is a new attempt (the S6b ruling)', () => {
  /** A face whose computer never answers a start, recording each start's blocks. */
  function silentFace() {
    const sent: { runId: string; clause: string }[] = [];
    const channel: RulesChannel = {
      computerId: 'c1',
      async sendControl(_features, encode) {
        const frame = JSON.parse(encode('c1')!) as {
          request: { run: { runId: string }; blocks: { unmarkedTurnClause: string } };
        };
        sent.push({
          runId: frame.request.run.runId,
          clause: frame.request.blocks.unmarkedTurnClause,
        });
        return { ok: false, error: { status: 503, code: 'internal', message: 'no answer' } };
      },
    };
    const face = new RemoteComputerFace({
      channel: () => channel,
      latest: () => null,
      rules: ackedRules(),
      ...NO_CARDS,
    });
    return { face, sent };
  }

  /** A start for one run whose blocks say which render they are. */
  const startOf = (run: TurnRun, renders: { count: number }) => ({
    request: {
      runId: run.id,
      attempt: 1,
      sessionId: run.sessionId,
      agentId: '01KJXYKJYW4N8QGQ5W4GB6YA01',
      content: 'Deploy the fix.',
      origin: { kind: 'resume' as const },
      wireOrigin: 'chat' as const,
      tier: 'owner' as const,
    },
    promptFacts: { tasksEnabled: false, relayEnabled: false, memoryBenched: false },
    blocks: async () => ({ unmarkedTurnClause: `render ${++renders.count}` }),
    copy: {
      computerId: 'c1',
      agentId: '01KJXYKJYW4N8QGQ5W4GB6YA01',
      runId: run.id,
      sessionId: run.sessionId,
      phase: 'turn' as const,
    },
  });

  it('lets go of the sent start, on reconciliation and on the decide step, so the next renders fresh', async () => {
    const { face, sent } = silentFace();
    const lost = runOwnedBy(remoteRunOwner(HOST, BOOT));
    const earlier = runOwnedBy(remoteRunOwner(HOST, EARLIER_BOOT));
    const renders = { count: 0 };
    await face.start(startOf(lost, renders));
    await face.start(startOf(earlier, renders));
    expect([face.holds(lost.id), face.holds(earlier.id)]).toEqual([true, true]);

    const deps = { runs: record.store, leases, release: (runId: string) => face.release(runId) };
    applyRemoteStatus(deps, HOST, status([]));
    expect(record.store.get(lost.id)?.status).toBe('queued');
    expect(face.holds(lost.id)).toBe(false);
    // The next start for it is a new attempt: its blocks are rendered again, not resent.
    await face.start(startOf(lost, renders));
    expect(sent.at(-1)).toEqual({ runId: lost.id, clause: 'render 3' });

    decideEarlierBoots(deps, HOST, status([]));
    expect(record.store.get(earlier.id)?.status).toBe('queued');
    expect(face.holds(earlier.id)).toBe(false);
  });
});
