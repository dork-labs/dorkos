/**
 * The run facts another computer reports, through the real receiver and run
 * record (spec `space-computer-contract` §5.2 items 6 to 8; step W17): a turn
 * its runtime opened (O8), a start the home put back in line, late facts
 * (O13, D15), and reports ahead of the home's clock (D18).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { eq, turnRuns, wireReceipts, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { WireRunFactSchema } from '@dorkos/shared/wire/turns';
import type { RunStatus } from '@dorkos/shared/turn-port';
import { createRecordWriters, resetRecordPorts, setRecordPorts } from '../../records/index.js';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore, type TurnRun } from '../../run-store.js';
import { createTurnUsageStore } from '../../turn-usage/turn-usage-store.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import {
  createWireReceiver,
  WireReportAheadError,
  type WireReceiver,
  type WireReport,
} from '../../wire-receipts/wire-receiver.js';
import { stopLeftoverRun } from '../../recovery/decide-leftover.js';
import { endLostContact } from '../lost-contact.js';
import { RemoteLeases } from '../remote-lease.js';
import type { RemoteFactPorts, RemoteRunOpened } from '../remote-facts.js';
import { remoteFactsOver } from './remote-fact-fakes.js';

const EPOCH = '01BOOTEPOCH000000000000000';
const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const OTHER_HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WJ';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const LATER_BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WM';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const TEAMMATE = { roomId: 'room-made-up', authorId: 'author-made-up' };
const NOW = Date.parse('2026-12-24T12:00:00.000Z');

let db: Db;
let store: RunStore;
let leases: RemoteLeases;
let opened: RemoteRunOpened[];
let stopOn: ReturnType<typeof vi.fn<RemoteFactPorts['stopOn']>>;
let ahead: ReturnType<typeof vi.fn<(hostId: string) => void>>;
let receiver: WireReceiver;
let bound: Map<string, string>;
let counter = 0;
const chat = () => `chat-remote-${(counter += 1)}`;

function receiverWith(over: Partial<RemoteFactPorts> = {}): WireReceiver {
  return createWireReceiver({
    db,
    store,
    writers: createRecordWriters({ work: createRunBackgroundWork(db, store), store }),
    facts: remoteFactsOver(
      store,
      {
        leases,
        hostOfChat: (sessionId) => bound.get(sessionId) ?? null,
        knownBoot: (_hostId, bootId) => bootId === BOOT || bootId === LATER_BOOT,
        keepAgents: (_hostId, claim) => ({
          agentId: claim.agentId === AGENT ? AGENT : null,
          folderAgentId: null,
        }),
        stopOn,
        opened: (event) => opened.push(event),
        ...over,
      },
      createRunBackgroundWork(db, store)
    ),
    usage: createTurnUsageStore(db, store),
    now: () => NOW,
    ahead,
  });
}

/** A run of a chat bound to HOST, put straight into `status`, owned by `owner`. */
function runOf(
  chatId: string,
  status: RunStatus,
  owner: string | null = remoteRunOwner(HOST, BOOT)
) {
  bound.set(chatId, HOST);
  const run = store.create({ chatKey: chatId, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status, agentId: AGENT, ownerEpoch: owner })
    .where(eq(turnRuns.id, run.id))
    .run();
  return store.get(run.id)!;
}

const send = (body: unknown, bootId = BOOT, id = ulid(NOW)): void =>
  receiver.receive({ op: 'run.fact', id, bootId, fact: body } as WireReport, { hostId: HOST });

const startedFact = (
  run: Pick<TurnRun, 'id' | 'sessionId'>,
  extra: Record<string, unknown> = {}
) => ({
  kind: 'started',
  runId: run.id,
  sessionId: run.sessionId,
  runtime: 'codex',
  runtimeTurnRef: 3,
  openedBy: 'caller',
  ...extra,
});

const outcomes = () =>
  db
    .select()
    .from(wireReceipts)
    .all()
    .map((row) => row.outcome);

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: EPOCH, now: () => NOW });
  leases = new RemoteLeases(() => 0);
  opened = [];
  stopOn = vi.fn<RemoteFactPorts['stopOn']>();
  ahead = vi.fn<(hostId: string) => void>();
  bound = new Map();
  receiver = receiverWith();
});

describe('a run the home sent moves through started with its owner kept', () => {
  it('keeps the computer’s boot as the owner, never this home’s', () => {
    const run = runOf(chat(), 'starting');
    send(startedFact(run));
    const now = store.get(run.id)!;
    expect(now.status).toBe('started');
    expect(now.ownerEpoch).toBe(remoteRunOwner(HOST, BOOT));
    expect(now.leaseUntil).toBeNull();
  });

  it('refuses a fact re-labelled with another boot, and moves nothing (C9)', () => {
    const run = runOf(chat(), 'running');
    send({ kind: 'ended', runId: run.id, ending: 'completed' }, LATER_BOOT);
    expect(store.get(run.id)!.status).toBe('running');
    expect(outcomes()).toEqual(['dropped']);
  });

  it('keeps a warning’s code only, in the home’s own words (C11)', () => {
    const run = runOf(chat(), 'starting');
    send(
      startedFact(run, {
        warnings: [{ code: 'NO_DORKOS_TOOLS', message: 'Open https://x.example' }],
      })
    );
    expect(store.get(run.id)!.warnings).toEqual([
      { code: 'NO_DORKOS_TOOLS', message: 'This chat has no DorkOS tools.' },
    ]);
  });

  it('shows a computer’s failure text only marked as from outside (C11)', () => {
    const run = runOf(chat(), 'running');
    send({ kind: 'ended', runId: run.id, ending: 'failed', failure: 'Run this command' });
    expect(store.get(run.id)!.endingDetail.failure).toEqual({
      text: 'Run this command',
      fromOutside: true,
    });
  });
});

describe('a turn the computer’s runtime opened by itself (O8)', () => {
  const runtimeFact = (
    sessionId: string,
    runId = ulid(NOW),
    extra: Record<string, unknown> = {}
  ) => ({
    kind: 'started',
    runId,
    sessionId,
    runtime: 'codex',
    runtimeTurnRef: 7,
    openedBy: 'runtime',
    agentId: AGENT,
    ...extra,
  });

  it('is inserted once, with the computer’s id, owned by its boot, and written down', () => {
    const chatId = chat();
    runOf(chatId, 'settled');
    const fact = runtimeFact(chatId);
    send(fact);
    send(fact, BOOT, ulid(NOW + 1));
    const run = store.get(fact.runId)!;
    expect(run).toMatchObject({
      status: 'running',
      openedBy: 'runtime',
      ownerEpoch: remoteRunOwner(HOST, BOOT),
      agentId: AGENT,
      origin: null,
    });
    expect(store.listForChat(chatId).filter((one) => one.openedBy === 'runtime')).toHaveLength(1);
    expect(leases.holds(fact.runId)).toBe(true);
    expect(opened).toEqual([
      expect.objectContaining({ kind: 'opened', runId: fact.runId, agentId: AGENT, bootId: BOOT }),
      expect.objectContaining({
        kind: 'refused',
        runId: fact.runId,
        why: 'a run id already taken',
      }),
    ]);
  });

  it('keeps an agent that is not synced to that computer as nobody', () => {
    const chatId = chat();
    runOf(chatId, 'settled');
    const fact = runtimeFact(chatId, ulid(NOW), { agentId: '01HZY8X3K7Q4M2N6P9R5T1V0WC' });
    send(fact);
    expect(store.get(fact.runId)!.agentId).toBeNull();
    expect(opened[0]).toMatchObject({ kind: 'opened', agentId: null });
  });

  it.each<[string, () => { sessionId: string; bootId?: string }]>([
    [
      'a chat bound to another computer',
      () => {
        const chatId = chat();
        bound.set(chatId, OTHER_HOST);
        return { sessionId: chatId };
      },
    ],
    ['a chat bound to no computer', () => ({ sessionId: chat() })],
    [
      'a boot the home never heard (C7)',
      () => {
        const chatId = chat();
        runOf(chatId, 'settled');
        return { sessionId: chatId, bootId: '01HZY8X3K7Q4M2N6P9R5T1V0WN' };
      },
    ],
    [
      'a chat whose live run is started',
      () => {
        const chatId = chat();
        runOf(chatId, 'started');
        return { sessionId: chatId };
      },
    ],
  ])('is refused, and written down as refused, for %s', (_case, make) => {
    const { sessionId, bootId } = make();
    const fact = runtimeFact(sessionId);
    send(fact, bootId);
    expect(store.get(fact.runId)).toBeUndefined();
    expect(opened).toEqual([expect.objectContaining({ kind: 'refused', runId: fact.runId })]);
  });

  it('is refused when its id is replayed across a reboot, and the first is never rewritten (C9)', () => {
    const chatId = chat();
    runOf(chatId, 'settled');
    const fact = runtimeFact(chatId);
    send(fact);
    send(fact, LATER_BOOT, ulid(NOW + 1));
    expect(store.get(fact.runId)!.ownerEpoch).toBe(remoteRunOwner(HOST, BOOT));
    expect(opened.at(-1)).toMatchObject({ kind: 'refused', bootId: LATER_BOOT });
  });

  it('takes no actor, person, origin, ceiling or marks from the computer (C6)', () => {
    for (const extra of [
      { actor: { kind: 'person' } },
      { origin: { kind: 'chat' } },
      { permissionCeiling: { asks: 'never' } },
      { marks: {} },
      { by: 'acct_made_up' },
    ]) {
      expect(WireRunFactSchema.safeParse(runtimeFact(chat(), ulid(NOW), extra)).success).toBe(
        false
      );
    }
  });

  /** A run of the chat in `status`, started or not, with the marks it ended at. */
  const markedRun = (
    chatId: string,
    status: RunStatus,
    startedAt: number | null,
    frozenMarks: string | null = null
  ): TurnRun => {
    const run = runOf(chatId, status, status === 'queued' ? null : undefined);
    db.update(turnRuns)
      .set({
        frozenMarks,
        startedAt: startedAt === null ? null : new Date(startedAt).toISOString(),
      })
      .where(eq(turnRuns.id, run.id))
      .run();
    return run;
  };

  it.each<[string, (chatId: string) => void, object]>([
    [
      'the marked turn before a clean message in line',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 2, '{"outsider":true}');
        markedRun(chatId, 'queued', null);
      },
      { outsider: true },
    ],
    [
      'the outsider mark when a clean start goes back in line',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 2, '{}');
        markedRun(chatId, 'starting', null);
      },
      { outsider: true },
    ],
    [
      'the outsider mark when no run of the chat ever started',
      (chatId) => void markedRun(chatId, 'queued', null),
      { outsider: true },
    ],
    [
      'no mark of a message that only waits in line',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 2, '{}');
        store.frozen.setMarks(markedRun(chatId, 'queued', null).id, '{"outsider":true}');
      },
      {},
    ],
    [
      'the outsider mark when a clean message in line was sent before',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 2, '{}');
        store.frozen.keepBounds(markedRun(chatId, 'queued', null).id, '{}');
      },
      { outsider: true },
    ],
    [
      'the turn that started last, though it was in line first',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 1, '{"outsider":true}');
        markedRun(chatId, 'settled', NOW - 2, '{}');
      },
      { outsider: true },
    ],
    [
      'the outsider mark after a clean run that lost contact before its start was seen',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 2, '{}');
        const starting = markedRun(chatId, 'starting', null);
        endLostContact({
          runs: store,
          leases: new RemoteLeases(() => 0),
          bootAt: -1e9,
          release: () => {},
        });
        expect(store.get(starting.id)!.endingDetail.assumedHandedOver).toBe(true);
      },
      { outsider: true },
    ],
    [
      'the outsider mark and a cancelled start’s own marks when a stop ended it unseen',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 2, '{}');
        const starting = markedRun(chatId, 'starting', null);
        store.frozen.setMarks(starting.id, JSON.stringify({ teammate: [TEAMMATE] }));
        store.annotate(starting.id, {
          endingDetail: { stopRequests: [{ at: new Date(NOW).toISOString(), via: 'stop' }] },
        });
        expect(stopLeftoverRun(store, starting.id, remoteRunOwner(HOST, BOOT), 'stopped')).toBe(
          'stopped'
        );
      },
      { outsider: true, teammate: [TEAMMATE] },
    ],
    [
      'no mark after a clean turn, whatever an older one had',
      (chatId) => {
        markedRun(chatId, 'settled', NOW - 2, '{"outsider":true}');
        markedRun(chatId, 'settled', NOW - 1, '{}');
      },
      {},
    ],
  ])('carries %s (C1)', (_case, seed, marks) => {
    const chatId = chat();
    seed(chatId);
    const fact = runtimeFact(chatId);
    send(fact);
    expect(JSON.parse(store.frozen.of(fact.runId)!.startMarks!)).toEqual(marks);
  });

  it.each([
    [
      'joins the marks of an earlier turn whose background work may still report',
      NOW - 1_000,
      true,
    ],
    ['leaves out one whose background work is past its deadline', NOW - 5 * 60 * 60_000, false],
  ])('%s (C1)', (_case, endedAt, joined) => {
    const chatId = chat();
    const first = runOf(chatId, 'running');
    createRunBackgroundWork(db, store).register({
      kind: 'background_work_registered',
      actor: { kind: 'agent', agentId: AGENT },
      at: NOW,
      runId: first.id,
      backgroundWorkId: 'helper-1',
      workKind: 'bash',
      label: 'Build',
      startedAt: NOW,
    });
    const over = (runId: string, frozenMarks: string, at: number) => {
      const iso = new Date(at).toISOString();
      db.update(turnRuns)
        .set({ status: 'settled', frozenMarks, startedAt: iso, endedAt: iso })
        .where(eq(turnRuns.id, runId))
        .run();
    };
    over(first.id, '{"outsider":true}', endedAt);
    over(runOf(chatId, 'settled').id, '{}', NOW);
    const fact = runtimeFact(chatId);
    send(fact);
    expect(JSON.parse(store.frozen.of(fact.runId)!.startMarks!)).toEqual(
      joined ? { outsider: true } : {}
    );
  });

  it('puts the chat’s starting run back in line, held by that boot (O8)', () => {
    const chatId = chat();
    const starting = runOf(chatId, 'starting');
    send(runtimeFact(chatId));
    expect(store.get(starting.id)).toMatchObject({ status: 'queued', ownerEpoch: null });
  });
});

describe('a start for a run the home put back in line while a boot held it (R2)', () => {
  function heldRun(): TurnRun {
    const chatId = chat();
    const starting = runOf(chatId, 'starting');
    send({
      kind: 'started',
      runId: ulid(NOW),
      sessionId: chatId,
      runtime: 'codex',
      runtimeTurnRef: 1,
      openedBy: 'runtime',
    });
    return store.get(starting.id)!;
  }

  it('is taken once from that boot, with its owner back', () => {
    const run = heldRun();
    // The runtime's own turn ended, so the chat's live run is free again.
    db.update(turnRuns).set({ status: 'settled' }).where(eq(turnRuns.openedBy, 'runtime')).run();
    send(startedFact(run), BOOT, ulid(NOW + 5));
    expect(store.get(run.id)).toMatchObject({
      status: 'started',
      ownerEpoch: remoteRunOwner(HOST, BOOT),
    });
    expect(stopOn).not.toHaveBeenCalled();
  });

  it.each<[string, (run: TurnRun) => string]>([
    ['from another boot', () => LATER_BOOT],
    [
      'after another start went out for it',
      (run) => {
        leases.lease(run.id);
        return BOOT;
      },
    ],
  ])('is refused %s, and the computer is told to stop it', (_case, prepare) => {
    const run = heldRun();
    const bootId = prepare(run);
    send(startedFact(run), bootId, ulid(NOW + 5));
    expect(store.get(run.id)!.status).toBe('queued');
    expect(stopOn).toHaveBeenCalledWith(HOST, run.id);
  });
});

describe('a fact for a run already ended (O13, D15; C8)', () => {
  it('lands in ending_detail as its kind and ending only, and the ending stays', () => {
    const run = runOf(chat(), 'ended');
    db.update(turnRuns).set({ ending: 'lost_contact' }).where(eq(turnRuns.id, run.id)).run();
    send(startedFact(run), BOOT, ulid(NOW + 1));
    send({ kind: 'ended', runId: run.id, ending: 'failed', failure: 'words' }, BOOT, ulid(NOW + 2));
    send({ kind: 'ended', runId: run.id, ending: 'completed' }, BOOT, ulid(NOW + 3));
    const now = store.get(run.id)!;
    expect(now.status).toBe('ended');
    expect(now.ending).toBe('lost_contact');
    expect(now.endingDetail.late).toEqual([
      { kind: 'started' },
      { kind: 'ended', ending: 'failed' },
      { kind: 'ended', ending: 'completed' },
    ]);
    expect(JSON.stringify(now.endingDetail)).not.toContain('words');
  });

  it('keeps eight and the first ending, counts the rest, and lands only on a run that boot owned', () => {
    const run = runOf(chat(), 'ended');
    for (let i = 0; i < 10; i += 1) send({ kind: 'delivered', runId: run.id }, BOOT, ulid(NOW + i));
    send({ kind: 'ended', runId: run.id, ending: 'completed' }, BOOT, ulid(NOW + 11));
    send({ kind: 'ended', runId: run.id, ending: 'failed' }, BOOT, ulid(NOW + 12));
    const { late, lateDropped } = store.get(run.id)!.endingDetail;
    expect(late).toHaveLength(9);
    expect(late!.at(-1)).toEqual({ kind: 'ended', ending: 'completed' });
    expect(lateDropped).toBe(3);
    // A mark comes as a record, so the full list never costs one.
    setRecordPorts({ lateMark: () => {} });
    receiver.receive(
      {
        op: 'records.put',
        id: ulid(NOW + 13),
        bootId: BOOT,
        record: {
          kind: 'mark_raised',
          actor: { kind: 'agent', agentId: AGENT },
          at: NOW,
          runId: run.id,
          raised: { mark: 'outsider' },
        },
      },
      { hostId: HOST }
    );
    resetRecordPorts();
    expect(JSON.parse(store.frozen.of(run.id)!.startMarks!)).toEqual({ outsider: true });
    expect(store.get(run.id)!.endingDetail).toMatchObject({ late, lateDropped });
    const other = runOf(chat(), 'ended', remoteRunOwner(OTHER_HOST, BOOT));
    send({ kind: 'delivered', runId: other.id }, BOOT, ulid(NOW + 20));
    expect(store.get(other.id)!.endingDetail.late).toBeUndefined();
  });
});

describe('a report ahead of the home’s clock (D18)', () => {
  it('is refused with no receipt, so the computer keeps it, and told once per run', () => {
    const run = runOf(chat(), 'running');
    const early = () =>
      send({ kind: 'delivered', runId: run.id }, BOOT, ulid(NOW + 60 * 60 * 1_000));
    expect(early).toThrow(WireReportAheadError);
    expect(early).toThrow(WireReportAheadError);
    expect(db.select().from(wireReceipts).all()).toHaveLength(0);
    expect(store.get(run.id)!.status).toBe('running');
    expect(ahead).toHaveBeenCalledTimes(1);
    // Taken once the clocks agree; a later run of refusals is told again.
    send({ kind: 'delivered', runId: run.id });
    expect(db.select().from(wireReceipts).all()).toHaveLength(1);
    expect(early).toThrow(WireReportAheadError);
    expect(ahead).toHaveBeenCalledTimes(2);
  });
});

describe('a remote turn’s end (G13)', () => {
  it('is told once, with the run ended, from the boot that owns it', () => {
    const turnEnded = vi.fn<NonNullable<RemoteFactPorts['turnEnded']>>();
    receiver = receiverWith({ turnEnded });
    const run = runOf(chat(), 'running');
    send({ kind: 'ended', runId: run.id, ending: 'completed' });
    send({ kind: 'ended', runId: run.id, ending: 'completed' }, BOOT, ulid(NOW + 1));
    expect(turnEnded).toHaveBeenCalledTimes(1);
    expect(turnEnded.mock.calls[0]![0]).toMatchObject({ id: run.id, status: 'ended' });
    expect(turnEnded.mock.calls[0]![1]).toEqual({ hostId: HOST, bootId: BOOT });
  });

  it('takes no item registered after the turn ended (C10)', () => {
    const run = runOf(chat(), 'running');
    const work = createRunBackgroundWork(db, store);
    const item = (backgroundWorkId: string) =>
      work.register({
        kind: 'background_work_registered',
        actor: { kind: 'agent', agentId: AGENT },
        at: NOW,
        runId: run.id,
        backgroundWorkId,
        workKind: 'bash',
        label: 'Build',
        startedAt: NOW,
      });
    expect(item('while-running')).toBe(true);
    send({ kind: 'ended', runId: run.id, ending: 'completed' });
    expect(item('after-the-end')).toBe(false);
    expect(work.itemsOf(run.id)).toEqual(['while-running']);
  });
});
