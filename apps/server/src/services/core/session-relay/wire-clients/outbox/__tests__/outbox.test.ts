/**
 * An agent computer's outbox (spec `space-computer-contract` §7.2, proofs O10,
 * D3 and D4; step W14): written at once, sent in order one at a time per run,
 * kept across a restart, never dropped or refused for size, and written once
 * on the home however many times it is sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, turnRuns, wireReceipts, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import type { RelayError } from '@dorkos/shared/session-relay';
import {
  WIRE_REPORT_SOON,
  type RecordsPutCall,
  type RunFactCall,
} from '@dorkos/shared/wire/records';
import { COMPUTER_STATUS_MAX_OWED } from '@dorkos/shared/wire/status';
import {
  createRecordWriters,
  resetRecordPorts,
  setRecordPorts,
} from '../../../../../runs/records/index.js';
import { createRunBackgroundWork } from '../../../../../runs/run-background-work.js';
import { RunStore } from '../../../../../runs/run-store.js';
import { createTurnUsageStore } from '../../../../../runs/turn-usage/turn-usage-store.js';
import { remoteFactsOver } from '../../../../../runs/remote-runs/__tests__/remote-fact-fakes.js';
import { createWireReceiver } from '../../../../../runs/wire-receipts/wire-receiver.js';
import { remoteRunOwner } from '../../../../../runs/wire-receipts/remote-owner.js';
import { outboxReports, RequiredRekeyOverWireError, UnsendableError } from '../outbox-sink.js';
import { OutboxSender, type OutboxCall } from '../outbox-sender.js';
import { ComputerOutbox, OUTBOX_MAX_ENTRIES } from '../outbox-store.js';

const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const NEXT_BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WM';
const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const RUN_A = '01HZY8X3K7Q4M2N6P9R5T1V0WA';
const RUN_B = '01HZY8X3K7Q4M2N6P9R5T1V0WC';
const OFFLINE: RelayError = { status: 503, code: 'internal', message: 'not connected' };

let db: Db;
let outbox: ComputerOutbox;

const delivered = (runId: string) => ({ kind: 'delivered', runId }) as const;
const beat = (chatId: string): ComputerRecord => ({
  kind: 'beat_noted',
  actor: { kind: 'agent', agentId: AGENT },
  at: Date.now(),
  chatId,
});

/** A home that answers every call, recording what it got. */
function home(answer: (call: RecordsPutCall | RunFactCall) => Awaited<ReturnType<OutboxCall>>) {
  const got: (RecordsPutCall | RunFactCall)[] = [];
  const call: OutboxCall = async (report) => {
    got.push(report);
    return answer(report);
  };
  return { got, call };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  db = createTestDb();
  outbox = new ComputerOutbox(db, () => BOOT);
});

describe('the outbox', () => {
  it('keeps one lane per run and one for records with no run, oldest first', () => {
    const sink = outboxReports(outbox);
    sink.report(delivered(RUN_A));
    sink.record(beat('chat-1'));
    sink.report({ kind: 'ended', runId: RUN_A, ending: 'completed' });
    sink.report(delivered(RUN_B));
    expect(outbox.heads().map((e) => [e.runId, e.kind])).toEqual([
      [RUN_A, 'fact'],
      [null, 'record'],
      [RUN_B, 'fact'],
    ]);
    expect(outbox.owed()).toEqual({ owed: [RUN_A, RUN_B], owedMore: false, outboxFull: false });
  });

  it('keeps entries, their ids and their boot across a restart', () => {
    outboxReports(outbox).report(delivered(RUN_A));
    const before = outbox.heads();
    const after = new ComputerOutbox(db, () => NEXT_BOOT).heads();
    expect(after).toEqual(before);
    expect(after[0]!.bootId).toBe(BOOT);
  });

  it('refuses nothing past its bound, says it is full, and names a cut list as one (O10)', () => {
    const sink = outboxReports(outbox);
    for (let i = 0; i <= OUTBOX_MAX_ENTRIES; i += 1) {
      sink.report(delivered(`01HZY8X3K7Q4M2N6P9R${String(i).padStart(7, '0')}`));
    }
    const owed = outbox.owed();
    expect(owed.outboxFull).toBe(true);
    expect(owed.owed).toHaveLength(COMPUTER_STATUS_MAX_OWED);
    expect(owed.owedMore).toBe(true);
    expect(outbox.heads()).toHaveLength(OUTBOX_MAX_ENTRIES + 1);
  });

  it('never sends a required re-key, a bound fact, or what does not parse', () => {
    const sink = outboxReports(outbox);
    expect(() =>
      sink.record({
        kind: 'chat_rekeyed',
        actor: { kind: 'runtime', runtime: 'claude-code' },
        at: Date.now(),
        fromChatId: 'chat-1',
        toChatId: 'chat-2',
        required: true,
      } as ComputerRecord)
    ).toThrow(RequiredRekeyOverWireError);
    sink.report({
      kind: 'bound',
      sessionId: 'chat-1',
      turnBindingId: 'b',
      agentId: AGENT,
      openedAt: 1,
    });
    expect(() =>
      sink.record({ kind: 'beat_noted', chatId: 'chat-1' } as unknown as ComputerRecord)
    ).toThrow(UnsendableError);
    expect(outbox.heads()).toEqual([]);
  });
});

describe('the sender', () => {
  afterEach(() => vi.useRealTimers());

  it('sends one entry per lane at a time, in order, deleting each the home answered', async () => {
    const sink = outboxReports(outbox);
    sink.report(delivered(RUN_A));
    sink.report({ kind: 'ended', runId: RUN_A, ending: 'completed' });
    const { got, call } = home(() => ({ ok: true, body: { ok: true } }));
    new OutboxSender(outbox).attach(call);
    await settle();
    await settle();
    expect(
      got.map((r) => (r.op === 'run.fact' ? (r.fact as { kind: string }).kind : r.op))
    ).toEqual(['delivered', 'ended']);
    expect(outbox.heads()).toEqual([]);
  });

  it('wakes only once the writing transaction settled, so a rolled-back entry never goes', async () => {
    const { got, call } = home(() => ({ ok: true, body: { ok: true } }));
    const sender = new OutboxSender(new ComputerOutbox(db, () => BOOT));
    const woken = new ComputerOutbox(
      db,
      () => BOOT,
      () => sender.kick()
    );
    sender.attach(call);
    expect(() =>
      db.transaction(() => {
        outboxReports(woken).report(delivered(RUN_A));
        expect(got).toHaveLength(0);
        throw new Error('the turn rolled back');
      })
    ).toThrow('rolled back');
    await new Promise((resolve) => setImmediate(resolve));
    expect(got).toHaveLength(0);
    expect(woken.heads()).toEqual([]);
  });

  it('has at most 16 lanes on their way at once', async () => {
    const sink = outboxReports(outbox);
    for (let i = 0; i < 20; i += 1)
      sink.report(delivered(`01HZY8X3K7Q4M2N6P9R5T1V${String(i).padStart(3, '0')}`));
    const got: unknown[] = [];
    new OutboxSender(outbox).attach((report) => {
      got.push(report);
      return new Promise(() => {});
    });
    await settle();
    expect(got).toHaveLength(16);
  });

  it('sends an entry again on the next connection when the last one ended first', async () => {
    outboxReports(outbox).report(delivered(RUN_A));
    const sender = new OutboxSender(outbox);
    const first: string[] = [];
    sender.attach(async (report) => {
      first.push(report.id);
      sender.detach();
      return { ok: true, body: { ok: true } };
    });
    await settle();
    const { got, call } = home(() => ({ ok: true, body: { ok: true } }));
    sender.attach(call);
    await settle();
    expect(got.map((r) => r.id)).toEqual(first);
    expect(outbox.heads()).toEqual([]);
  });

  it('sends an entry on a connection that came before the last one’s answer', async () => {
    outboxReports(outbox).report(delivered(RUN_A));
    let hangUp: () => void = () => {};
    const sender = new OutboxSender(outbox);
    sender.attach(
      () => new Promise((resolve) => (hangUp = () => resolve({ ok: false, error: OFFLINE })))
    );
    sender.detach();
    const { got, call } = home(() => ({ ok: true, body: { ok: true } }));
    sender.attach(call);
    await settle();
    expect(got).toEqual([]);
    hangUp();
    await settle();
    expect([got.length, outbox.heads()]).toEqual([1, []]);
  });

  it('keeps an entry the home did not answer and sends it again under the same id', async () => {
    vi.useFakeTimers();
    outboxReports(outbox).report(delivered(RUN_A));
    let answered = false;
    const { got, call } = home(() => {
      const ok = answered;
      answered = true;
      return ok ? { ok: true, body: { ok: true } } : { ok: false, error: OFFLINE };
    });
    new OutboxSender(outbox, 10).attach(call);
    await vi.advanceTimersByTimeAsync(20);
    expect(got).toHaveLength(2);
    expect(got[1]!.id).toBe(got[0]!.id);
    expect(outbox.heads()).toEqual([]);
  });

  it('waits for a home that agreed no reports, keeping every entry', async () => {
    outboxReports(outbox).report(delivered(RUN_A));
    const { got, call } = home(() => ({
      ok: false,
      error: { status: 501, code: 'needs_update', message: 'no', feature: 'run.fact' },
    }));
    new OutboxSender(outbox).attach(call);
    await settle();
    expect(got).toHaveLength(1);
    expect(outbox.heads()).toHaveLength(1);
  });

  it('drops a record the home cannot read, and stops only a fact’s own lane', async () => {
    const sink = outboxReports(outbox);
    sink.report(delivered(RUN_A));
    sink.report(delivered(RUN_B));
    sink.record(beat('chat-1'));
    const unreadable: RelayError = { status: 501, code: 'needs_update', message: 'cannot read' };
    const { got, call } = home((r) =>
      r.op === 'run.fact' && (r.fact as { runId: string }).runId === RUN_A
        ? { ok: false, error: unreadable }
        : r.op === 'records.put'
          ? { ok: false, error: unreadable }
          : { ok: true, body: { ok: true } }
    );
    new OutboxSender(outbox).attach(call);
    await settle();
    await settle();
    expect(got).toHaveLength(3);
    expect(outbox.heads().map((e) => e.runId)).toEqual([RUN_A]);
    expect(outbox.owed().owed).toEqual([RUN_A]);
  });

  it('tries a rename its home does not take ever later, and keeps one it cannot read', async () => {
    vi.useFakeTimers();
    outboxReports(outbox).record({
      kind: 'runless_rename',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: Date.now(),
      fromChatId: 'chat-1',
      toChatId: 'chat-2',
    });
    let error: RelayError = OFFLINE;
    const { got, call } = home(() => ({ ok: false, error }));
    const sender = new OutboxSender(outbox, 1_000);
    sender.attach(call);
    // At 0, 1, 3, 7 and 15 seconds.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(got).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(got.length).toBeGreaterThan(5 + 20);
    sender.detach();
    error = { status: 501, code: 'needs_update', message: 'cannot read' };
    sender.attach(call);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(outbox.renamesOwed()).toEqual([{ from: 'chat-1', to: 'chat-2', outside: false }]);
  });

  it('sends a rename again at the usual wait while its home looks it up, but not for ever', async () => {
    vi.useFakeTimers();
    outboxReports(outbox).record({
      kind: 'runless_rename',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: Date.now(),
      fromChatId: 'chat-1',
      toChatId: 'chat-2',
    });
    let error: RelayError = OFFLINE;
    const { got, call } = home(() => ({ ok: false, error }));
    new OutboxSender(outbox, 1_000).attach(call);
    // It waited long already: at 0, 1, 3, 7, 15 and 31 seconds.
    await vi.advanceTimersByTimeAsync(31_000);
    error = { ...OFFLINE, code: WIRE_REPORT_SOON };
    await vi.advanceTimersByTimeAsync(32_000);
    got.length = 0;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(got).toHaveLength(10);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(got.length).toBeLessThan(40);
  });

  it('keeps a mark the home cannot read, and says whose it is until the home takes it', async () => {
    outboxReports(outbox).record({
      kind: 'mark_raised',
      actor: { kind: 'runtime', runtime: 'test-mode' },
      at: Date.now(),
      runId: RUN_A,
      raised: { mark: 'outsider', source: { kind: 'web' } },
      required: true,
    });
    const sender = new OutboxSender(outbox);
    const unreadable: RelayError = { status: 501, code: 'needs_update', message: 'cannot read' };
    sender.attach(home(() => ({ ok: false, error: unreadable })).call);
    await settle();
    expect(outbox.marksOwed()).toEqual([RUN_A]);
    sender.attach(home(() => ({ ok: true, body: { ok: true } })).call);
    await settle();
    expect(outbox.marksOwed()).toEqual([]);
  });
});

describe('sent twice, written once on the home (D3, D4)', () => {
  const NOW = Date.now();
  let store: RunStore;
  const toolCall = vi.fn();

  beforeEach(() => {
    store = new RunStore(db, { epoch: '01BOOTEPOCH000000000000000', now: () => NOW });
    toolCall.mockClear();
    setRecordPorts({
      toolCall,
      agentOf: (id) => (id === AGENT ? { name: 'Ada', path: '/agents/ada' } : undefined),
    });
  });
  afterEach(() => resetRecordPorts());

  it('a report applied by the home whose answer was lost is sent again and written once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const run = store.create({
      chatKey: 'chat-9',
      status: 'queued',
      openedBy: 'caller',
      origin: null,
    });
    db.update(turnRuns)
      .set({
        status: 'running',
        agentId: AGENT,
        runtime: 'codex',
        ownerEpoch: remoteRunOwner(HOST, BOOT),
      })
      .where(eq(turnRuns.id, run.id))
      .run();
    const receiver = createWireReceiver({
      db,
      store,
      writers: createRecordWriters({ work: createRunBackgroundWork(db, store), store }),
      facts: remoteFactsOver(store),
      usage: createTurnUsageStore(db, store),
    });
    const sink = outboxReports(outbox);
    sink.record({
      kind: 'tool_use',
      actor: { kind: 'agent', agentId: AGENT },
      at: NOW,
      runId: run.id,
      chatId: run.sessionId,
      entry: {
        via: 'tool_call',
        runtime: 'codex',
        toolCallId: 'c-1',
        name: 'shell',
        input: '{}',
        outcome: 'ok',
      },
    });
    sink.report({ kind: 'delivered', runId: run.id });
    let drops = 2;
    const call: OutboxCall = async (report) => {
      receiver.receive(report, { hostId: HOST });
      // The home wrote it, and the answer was lost on the way back.
      if (drops > 0) {
        drops -= 1;
        return { ok: false, error: OFFLINE };
      }
      return { ok: true, body: { ok: true } };
    };
    new OutboxSender(outbox, 10).attach(call);
    await vi.advanceTimersByTimeAsync(100);
    expect(outbox.heads()).toEqual([]);
    expect(toolCall).toHaveBeenCalledTimes(1);
    expect(db.select().from(wireReceipts).all()).toHaveLength(2);
    expect(store.get(run.id)!.status).toBe('running');
  });
});
