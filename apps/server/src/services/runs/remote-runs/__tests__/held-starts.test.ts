/**
 * Starts that reach the home out of order, or too many at once (spec
 * `space-computer-contract` §5.2 items 6 to 8; step W17), through the real
 * receiver and run record: a run the home put back in line while its computer
 * held it, and the turns one computer's runtime may open in a minute.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { wireReceipts, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { createRecordWriters } from '../../records/index.js';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore, type TurnRun } from '../../run-store.js';
import { createTurnUsageStore } from '../../turn-usage/turn-usage-store.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import {
  createWireReceiver,
  type WireReceiver,
  type WireReport,
} from '../../wire-receipts/wire-receiver.js';
import {
  EarlierRunLiveError,
  MAX_OPENED_PER_MINUTE,
  TooManyOpenedError,
  type RemoteFactPorts,
  type RemoteRunOpened,
} from '../remote-facts.js';
import { RemoteLeases } from '../remote-lease.js';
import { applyRemoteStatus } from '../status-handler.js';
import { remoteFactsOver } from './remote-fact-fakes.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const OWNER = remoteRunOwner(HOST, BOOT);
const NOW = Date.parse('2026-12-24T12:00:00.000Z');

let db: Db;
let store: RunStore;
let leases: RemoteLeases;
let receiver: WireReceiver;
let opened: RemoteRunOpened[];
let stopOn: ReturnType<typeof vi.fn<RemoteFactPorts['stopOn']>>;
let clock: number;
let counter = 0;

beforeEach(() => {
  clock = NOW;
  db = createTestDb();
  store = new RunStore(db, { epoch: 'home-boot', now: () => clock });
  leases = new RemoteLeases(() => 0);
  opened = [];
  stopOn = vi.fn<RemoteFactPorts['stopOn']>();
  const work = createRunBackgroundWork(db, store);
  receiver = createWireReceiver({
    db,
    store,
    writers: createRecordWriters({ work, store }),
    facts: remoteFactsOver(
      store,
      {
        leases,
        hostOfChat: () => HOST,
        knownBoot: () => true,
        keepAgents: () => ({ agentId: null, folderAgentId: null }),
        stopOn,
        opened: (event) => opened.push(event),
      },
      work
    ),
    usage: createTurnUsageStore(db, store),
    now: () => clock,
  });
});

const send = (fact: unknown, id = ulid(clock)): void =>
  receiver.receive({ op: 'run.fact', id, bootId: BOOT, fact } as WireReport, { hostId: HOST });

const started = (runId: string, sessionId: string, openedBy: 'caller' | 'runtime') => ({
  kind: 'started',
  runId,
  sessionId,
  runtime: 'codex',
  runtimeTurnRef: 1,
  openedBy,
});

/** A run on its way to the computer. */
function sentRun(): TurnRun {
  const chatKey = `chat-held-${(counter += 1)}`;
  const queued = store.create({ chatKey, status: 'queued', openedBy: 'caller', origin: null });
  const run = store.move(queued, 'starting', { ownerEpoch: OWNER, leaseUntil: null });
  leases.lease(run.id);
  return run;
}

/** A status from the boot that names no run, so the run on its way goes back in line. */
function silentStatus(run: TurnRun): void {
  applyRemoteStatus({ runs: store, leases, release: () => {} }, HOST, {
    bootId: BOOT,
    held: [],
    owed: [],
    owedMore: false,
  });
  store.holdWords(run.id);
}

describe('a sent run whose start comes before the end of the computer’s own turn before it', () => {
  it('waits, stays held, and is taken with its owner back once that turn ends', () => {
    const run = sentRun();
    const own = ulid(NOW);
    send(started(own, run.sessionId, 'runtime'));
    // Its saved start keeps its words, which here only this process holds.
    store.holdWords(run.id);
    const id = ulid(NOW + 1);
    const start = () => send(started(run.id, run.sessionId, 'caller'), id);
    expect(start).toThrow(EarlierRunLiveError);
    expect(start).toThrow(EarlierRunLiveError);
    // Not answered as taken, not stopped, and never written down as a turn the computer opened.
    expect(db.select().from(wireReceipts).all()).toHaveLength(1);
    expect(stopOn).not.toHaveBeenCalled();
    expect(opened.map((event) => event.kind)).toEqual(['opened']);
    expect(store.get(run.id)!.status).toBe('queued');
    send({ kind: 'ended', runId: own, ending: 'completed' }, ulid(NOW + 2));
    start();
    expect(store.get(run.id)).toMatchObject({ status: 'started', ownerEpoch: OWNER });
  });
});

describe('a sent run put back in line by a status made before its start arrived', () => {
  it('is taken from that boot when it reports the start, never stopped and run twice', () => {
    const run = sentRun();
    silentStatus(run);
    expect(store.get(run.id)!.status).toBe('queued');
    send(started(run.id, run.sessionId, 'caller'));
    expect(store.get(run.id)).toMatchObject({ status: 'started', ownerEpoch: OWNER });
    expect(stopOn).not.toHaveBeenCalled();
  });

  it('is stopped there when it was cancelled on the home meanwhile', () => {
    const run = sentRun();
    silentStatus(run);
    store.move(store.get(run.id)!, 'cancelled');
    send(started(run.id, run.sessionId, 'caller'));
    expect(store.get(run.id)!.status).toBe('cancelled');
    expect(stopOn).toHaveBeenCalledWith(HOST, run.id);
  });
});

describe('the turns one computer’s runtime opens in a minute', () => {
  it('are taken up to the most, and the next waits for the next minute, never lost', () => {
    const chatOf = () => `chat-held-${(counter += 1)}`;
    for (let i = 0; i < MAX_OPENED_PER_MINUTE; i += 1) {
      send(started(ulid(NOW), chatOf(), 'runtime'));
    }
    const next = started(ulid(NOW), chatOf(), 'runtime');
    const id = ulid(NOW);
    expect(() => send(next, id)).toThrow(TooManyOpenedError);
    expect(store.get(next.runId)).toBeUndefined();
    clock = NOW + 60_000;
    send(next, id);
    expect(store.get(next.runId)).toMatchObject({ status: 'running', openedBy: 'runtime' });
  });
});
