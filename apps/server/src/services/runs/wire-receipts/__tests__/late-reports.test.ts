/**
 * What another computer reports after the home was away (spec
 * `space-computer-contract` §5.7; step W20), on the real run record and the
 * real record writers: a tool call of a run that is over is kept once, as that
 * boot's, and reports too old to keep are counted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { eq, turnRuns, wireReceipts, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
  type RecordPorts,
} from '../../records/index.js';
import { remoteFactsOver } from '../../remote-runs/__tests__/remote-fact-fakes.js';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore, type TurnRun } from '../../run-store.js';
import { createTurnUsageStore } from '../../turn-usage/turn-usage-store.js';
import { remoteRunOwner } from '../remote-owner.js';
import { createWireReceiver, type WireReceiver, type WireReport } from '../wire-receiver.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const OTHER_HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WJ';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const LATER_BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WM';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const OTHER_AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WC';
const CHAT = 'chat-late';
const NOW = Date.parse('2026-12-13T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1_000;

let db: Db;
let store: RunStore;
let receiver: WireReceiver;
const toolCall = vi.fn<NonNullable<RecordPorts['toolCall']>>();
const tooOld = vi.fn<(hostId: string, count: number) => void>();

/** A home process over the same rows. */
function bootHome(epoch: string): void {
  store = new RunStore(db, { epoch, now: () => NOW });
  receiver = createWireReceiver({
    db,
    store,
    writers: createRecordWriters({ work: createRunBackgroundWork(db, store), store }),
    facts: remoteFactsOver(store),
    usage: createTurnUsageStore(db, store),
    tooOld,
    now: () => NOW,
  });
}

/** A run that boot owned, which the home gave up on while it heard nothing. */
function lostRun(): TurnRun {
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({
      status: 'settled',
      ending: 'lost_contact',
      endedAt: new Date(NOW).toISOString(),
      agentId: AGENT,
      runtime: 'codex',
      ownerEpoch: remoteRunOwner(HOST, BOOT),
    })
    .where(eq(turnRuns.id, run.id))
    .run();
  return store.get(run.id)!;
}

/** A tool call the run's agent made, as its computer reports it. */
function toolUse(run: TurnRun, over: Partial<{ id: string; agentId: string }> = {}): WireReport {
  return {
    op: 'records.put',
    id: over.id ?? ulid(NOW),
    bootId: BOOT,
    record: {
      kind: 'tool_use',
      actor: { kind: 'agent', agentId: over.agentId ?? AGENT },
      at: NOW,
      runId: run.id,
      chatId: run.sessionId,
      entry: {
        via: 'tool_call',
        runtime: 'codex',
        toolCallId: 'call-1',
        name: 'shell',
        input: '{"command":"ls"}',
        outcome: 'ok',
      },
    },
  } as WireReport;
}

beforeEach(() => {
  vi.useFakeTimers();
  toolCall.mockReset();
  tooOld.mockReset();
  db = createTestDb();
  setRecordPorts({
    toolCall,
    agentOf: (agentId) => (agentId === AGENT ? { name: 'Ada', path: '/agents/ada' } : undefined),
  });
  bootHome('home-boot-1');
});

afterEach(() => {
  resetRecordPorts();
  vi.useRealTimers();
});

describe('a tool call that arrives once its run is over', () => {
  it('is one row, named as the computer’s, and leaves the run as it ended', () => {
    const run = lostRun();
    receiver.receive(toolUse(run), { hostId: HOST });
    expect(toolCall).toHaveBeenCalledTimes(1);
    expect(toolCall.mock.calls[0]![0]).toMatchObject({
      sessionId: CHAT,
      agentPath: '/agents/ada',
      reportedBy: { via: 'computer', hostId: HOST },
      cameLate: { computerTime: NOW },
    });
    expect(store.get(run.id)).toEqual(run);
  });

  it('is told apart from one that arrives while its run is live', () => {
    const run = lostRun();
    db.update(turnRuns).set({ status: 'running' }).where(eq(turnRuns.id, run.id)).run();
    receiver.receive(toolUse(run), { hostId: HOST });
    expect(toolCall.mock.calls[0]![0]).not.toHaveProperty('cameLate');
  });

  it('is still one row when it is sent again to a home that restarted before it answered', () => {
    const report = toolUse(lostRun());
    receiver.receive(report, { hostId: HOST });
    bootHome('home-boot-2');
    receiver.receive(report, { hostId: HOST });
    expect(toolCall).toHaveBeenCalledTimes(1);
    expect(db.select().from(wireReceipts).all()).toHaveLength(1);
  });

  it('is still one row when the computer restarted before it was answered', () => {
    const report = toolUse(lostRun());
    receiver.receive(report, { hostId: HOST });
    receiver.receive({ ...report, bootId: LATER_BOOT } as WireReport, { hostId: HOST });
    expect(toolCall).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => [WireReport, string]]>([
    ['another computer', () => [toolUse(lostRun()), OTHER_HOST]],
    ['another boot', () => [{ ...toolUse(lostRun()), bootId: LATER_BOOT } as WireReport, HOST]],
    ['another agent', () => [toolUse(lostRun(), { agentId: OTHER_AGENT }), HOST]],
  ])('is dropped when it comes from %s', (_who, sent) => {
    const [report, hostId] = sent();
    receiver.receive(report, { hostId });
    expect(toolCall).not.toHaveBeenCalled();
    expect(receiver.dropsOf(hostId)).toBe(1);
  });
});

describe('reports made longer ago than the home keeps receipts', () => {
  const sendOld = (hostId: string) =>
    receiver.receive(toolUse(lostRun(), { id: ulid(NOW - 8 * DAY) }), { hostId });

  it('are taken without a row, and told once a minute with how many, for each computer', () => {
    for (let n = 0; n < 3; n++) expect(() => sendOld(HOST)).not.toThrow();
    sendOld(OTHER_HOST);
    expect(toolCall).not.toHaveBeenCalled();
    expect(tooOld).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(tooOld.mock.calls).toEqual([
      [HOST, 3],
      [OTHER_HOST, 1],
    ]);
    sendOld(HOST);
    vi.advanceTimersByTime(60_000);
    expect(tooOld.mock.lastCall).toEqual([HOST, 1]);
  });

  it('are still taken when the count cannot be written', () => {
    tooOld.mockImplementation(() => {
      throw new Error('disk full');
    });
    sendOld(HOST);
    expect(() => vi.advanceTimersByTime(60_000)).not.toThrow();
  });
});
