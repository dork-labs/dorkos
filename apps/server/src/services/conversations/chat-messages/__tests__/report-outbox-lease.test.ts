/**
 * Reports on the outbox worker's lease (spec `turns-survive-restarts` §6.2, §7.3 step 6, §8 K7 for
 * `report_to_parent`, DOR-5217). A boot dies after its spin-offs' turns ended, before their
 * reports settled: the waiting report is carried out once by the next boot, the one whose delivery
 * had begun is `unknown` and `interrupted`, told once and never sent again, and the turn ends with
 * the ending `turn_end` reported. A waiting report's next look is its effect's `available_at`, not
 * a timer. Real SQLite, the real run record and worker, the real report-back.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SessionStatus } from '@dorkos/shared/session-stream';
import {
  agents,
  createDb,
  eq,
  roomReportOutbox,
  runMigrations,
  sessionMetadata,
  sessionStartedBy,
  turnEffects,
  type Db,
} from '@dorkos/db';
import { HandoffOutboxStore } from '../../../rooms/handoff/outbox/handoff-outbox-store.js';
import { REPORT_NOT_AFTER_MS } from '../../../rooms/handoff/outbox/report-outbox-store.js';
import { setOutboxLeases } from '../../../rooms/handoff/outbox/outbox-leases.js';
import { createRunRecord, type RunRecord } from '../../../runs/index.js';
import { RUN_LEASE_MS } from '../../../runs/run-store.js';
import { createRoomOutboxLeases } from '../../../runs/effects/room-outbox-leases.js';
import { setRoomOutboxOwner } from '../../../runs/effects/handlers/room-outboxes.js';
import { EFFECT_LEASE_MS } from '../../../runs/effects/worker.js';
import { reportLeaseOwner } from '../report-back/report-lease-owner.js';
import { LATER_WAIT_MS } from '../report-back/wait-reports.js';
import {
  ChatReportBack,
  DEFER_RECHECK_MS,
  type ChatReportBackDeps,
  type UndeliveredReport,
} from '../chat-report-back.js';

const AT = '2026-11-20T12:00:00.000Z';
const PATH = '/agents/wren';
const WINDOW = { from: Date.parse(AT) - 1000, to: Date.parse(AT) };
const BOOT_A = '01BOOTAAAAAAAAAAAAAAAAAAAA';
const BOOT_B = '01BOOTBBBBBBBBBBBBBBBBBBBB';
const BOOT_C = '01BOOTCCCCCCCCCCCCCCCCCCCC';

let home: string;
let file: string;
let now: number;
const clock = () => now;
const handles: Db[] = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'report-lease-'));
  file = join(home, 'dork.sqlite');
  now = Date.parse(AT);
  const db = open();
  db.insert(agents)
    .values({
      id: 'wren',
      name: 'wren',
      runtime: 'claude-code',
      projectPath: PATH,
      registeredAt: AT,
      updatedAt: AT,
    })
    .run();
  for (const sessionId of ['parent', 'sorter', 'filer'])
    db.insert(sessionMetadata)
      .values({ sessionId, runtime: 'claude-code', agentPath: PATH, createdAt: AT })
      .run();
  for (const sessionId of ['sorter', 'filer'])
    db.insert(sessionStartedBy)
      .values({
        sessionId,
        kind: 'chat',
        startedBySessionId: 'parent',
        reportBack: true,
        createdAt: AT,
      })
      .run();
});

afterEach(() => {
  setOutboxLeases(undefined);
  setRoomOutboxOwner('report_to_parent', undefined);
  for (const db of handles.splice(0)) if (db.$client.open) db.$client.close();
  rmSync(home, { recursive: true, force: true });
});

/** A connection to the one database file, as each process opens its own. */
function open(): Db {
  const db = createDb(file);
  handles.push(db);
  runMigrations(db);
  return db;
}

/** Let every pending microtask, timer-0 and immediate run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** One process: its run record, its leases and its report-back, as startup wires them. */
function bootOf(epoch: string, deps: Partial<ChatReportBackDeps> = {}) {
  const db = open();
  const record: RunRecord = createRunRecord(db, { epoch, now: clock, ownerHolds: () => true });
  setOutboxLeases(createRoomOutboxLeases(record.effects, epoch));
  const outbox = new HandoffOutboxStore(db);
  const send = vi.fn().mockResolvedValue({ messageId: 'm', chatId: 'parent', status: 'queued' });
  // As the real notice is stored: in one write with its report's acknowledgement, or not at all.
  const told: UndeliveredReport[] = [];
  const onUndelivered = vi.fn(async (report: UndeliveredReport) => {
    db.transaction((tx) => {
      report.onStored?.(tx, `notice-${told.length}`);
      told.push(report);
    });
  });
  const later = vi.fn();
  const back = new ChatReportBack({
    outbox,
    service: { send },
    store: { listStopsOf: () => [], latestInterruptFrom: () => undefined },
    reportTargetOf: () => ({ parentSessionId: 'parent' }),
    agentPathOf: async () => PATH,
    holdsBackgroundWork: async () => false,
    statusOf: () => null,
    history: async () => [
      { id: 'done', role: 'assistant', content: 'The inbox is sorted.', timestamp: AT },
    ],
    onUndelivered,
    delay: async () => {},
    later,
    now: clock,
    ...deps,
  });
  setRoomOutboxOwner(
    'report_to_parent',
    reportLeaseOwner(
      () => back,
      () => outbox.reports
    )
  );
  return { db, record, back, send, told, later };
}

/** Each report row and its effect, by the spin-off that wrote it. */
function reportOf(db: Db, sessionId: string) {
  const row = db
    .select()
    .from(roomReportOutbox)
    .where(eq(roomReportOutbox.sourceSessionId, sessionId))
    .get()!;
  const effect = db
    .select()
    .from(turnEffects)
    .where(eq(turnEffects.key, `report:${row.id}`))
    .get();
  return { row, effect };
}

it('a waiting report looks again when its effect falls due, never on a timer of its own', async () => {
  const a = bootOf(BOOT_A, { holdsBackgroundWork: async () => true });
  await a.back.onTurnEnd('sorter', null, WINDOW);
  const { row, effect } = reportOf(a.db, 'sorter');
  expect(row.state).toBe('deferred');
  expect(effect).toMatchObject({
    state: 'pending',
    delivery: 'repeatable',
    availableAt: now + DEFER_RECHECK_MS,
  });
  expect(a.later).not.toHaveBeenCalled();

  // Still holding work when the look falls due: it waits on, as a new `available_at`.
  now += DEFER_RECHECK_MS;
  await a.record.worker.runOnce();
  await settle();
  expect(reportOf(a.db, 'sorter').effect).toMatchObject({
    state: 'pending',
    availableAt: now + DEFER_RECHECK_MS,
  });
  expect(a.send).not.toHaveBeenCalled();
  expect(a.later).not.toHaveBeenCalled();
});

it('K7: after turn_end, before the reports settle, the waiting one goes once and the begun one is unknown', async () => {
  // Boot A: the sorter's report waits on background work; the filer's delivery has begun.
  const hanging = vi.fn(() => new Promise<never>(() => {}));
  const a = bootOf(BOOT_A, {
    holdsBackgroundWork: async (sessionId) => sessionId === 'sorter',
    service: { send: hanging },
  });
  let run = a.record.store.create({
    chatKey: 'sorter',
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  run = a.record.store.move(run, 'starting', a.record.store.lease());
  run = a.record.store.move(run, 'started', { runtime: 'claude-code', runtimeTurnRef: 1 });
  run = a.record.store.move(run, 'running');
  a.record.store.annotate(run.id, { ending: 'completed' }); // `turn_end`, then the kill
  await a.back.onTurnEnd('sorter', null, WINDOW);
  void a.back.onTurnEnd('filer', null, WINDOW);
  await vi.waitFor(() => expect(hanging).toHaveBeenCalledTimes(1));
  expect(reportOf(a.db, 'filer')).toMatchObject({
    row: { state: 'dispatching' },
    effect: { state: 'leased', leaseOwner: BOOT_A, delivery: 'once' },
  });

  // The kill: nothing shuts down, and every lease runs out.
  now += Math.max(RUN_LEASE_MS, EFFECT_LEASE_MS) + 1;
  const b = bootOf(BOOT_B);
  b.record.recovery.recoverAtBoot(); // startup's order: recovery's pass, then the worker
  await b.record.worker.runOnce();
  await settle();

  expect(b.send).toHaveBeenCalledTimes(1);
  expect(b.send.mock.calls[0]?.[0]).toMatchObject({ sessionId: 'sorter' });
  expect(reportOf(b.db, 'sorter')).toMatchObject({
    row: { state: 'delivered' },
    effect: { state: 'done' },
  });
  // The begun delivery is never sent again: unknown after its one attempt, its row interrupted.
  expect(reportOf(b.db, 'filer')).toMatchObject({
    row: { state: 'interrupted', noticeState: 'accepted' },
    effect: { state: 'unknown', attempts: 1, leaseOwner: BOOT_A },
  });
  expect(b.told).toEqual([expect.objectContaining({ sessionId: 'filer', deliveryUnknown: true })]);
  expect(b.record.store.get(run.id)).toMatchObject({ status: 'settled', ending: 'completed' });

  // A later pass and a later boot carry out nothing more.
  await b.record.worker.runOnce();
  now += EFFECT_LEASE_MS + 1;
  const c = bootOf(BOOT_C);
  c.record.recovery.recoverAtBoot();
  expect(await c.record.worker.runOnce()).toBe(0);
  await settle();
  expect(b.send).toHaveBeenCalledTimes(1);
  expect(c.send).not.toHaveBeenCalled();
  expect(b.told).toHaveLength(1);
  expect(c.told).toEqual([]);
  expect(hanging).toHaveBeenCalledTimes(1);
});

it('a dead boot’s waiting report past its deadline ends declined, and its sender is told once', async () => {
  const a = bootOf(BOOT_A, { holdsBackgroundWork: async () => true });
  await a.back.onTurnEnd('sorter', null, WINDOW);
  expect(reportOf(a.db, 'sorter').effect).toMatchObject({ state: 'pending' });
  now += REPORT_NOT_AFTER_MS + EFFECT_LEASE_MS + 1;
  const b = bootOf(BOOT_B);
  b.record.recovery.recoverAtBoot();
  await b.record.worker.runOnce();
  await settle();
  expect(b.send).not.toHaveBeenCalled();
  expect(reportOf(b.db, 'sorter')).toMatchObject({
    row: { state: 'declined', noticeState: 'accepted' },
    effect: { state: 'expired' },
  });
  expect(b.told).toEqual([expect.objectContaining({ sessionId: 'sorter' })]);
});

it('a graceful stop lets a held report go: the next boot delivers it at once, not after the lease', async () => {
  // The report waits on a room seat that has not taken it yet: held, not yet claimed.
  const parked = vi.fn(() => new Promise<boolean>(() => {}));
  const a = bootOf(BOOT_A, { toRoomSeat: parked });
  void a.back.onTurnEnd('sorter', null, WINDOW);
  await vi.waitFor(() => expect(parked).toHaveBeenCalledTimes(1));
  expect(reportOf(a.db, 'sorter')).toMatchObject({
    row: { state: 'ready' },
    effect: { state: 'leased', leaseOwner: BOOT_A },
  });
  a.back.stop();
  expect(reportOf(a.db, 'sorter').effect).toMatchObject({ state: 'pending' });
  now += 1_000; // restarted at once: no lease has lapsed
  const b = bootOf(BOOT_B);
  b.record.recovery.recoverAtBoot();
  await b.record.worker.runOnce();
  await settle();
  expect(b.send).toHaveBeenCalledTimes(1);
  expect(reportOf(b.db, 'sorter')).toMatchObject({
    row: { state: 'delivered' },
    effect: { state: 'done', leaseOwner: BOOT_B },
  });
});

it('boot ends an open report whose effect already ended, declined as never started, told once', async () => {
  const a = bootOf(BOOT_A, { holdsBackgroundWork: async () => true });
  await a.back.onTurnEnd('sorter', null, WINDOW);
  const { row } = reportOf(a.db, 'sorter');
  expect(row.state).toBe('deferred');
  a.db
    .update(turnEffects)
    .set({ state: 'done', leaseUntil: null })
    .where(eq(turnEffects.key, `report:${row.id}`))
    .run();
  now += 1_000;
  const b = bootOf(BOOT_B);
  b.record.recovery.recoverAtBoot();
  await b.record.worker.runOnce();
  await b.back.recoverPending();
  await settle();
  expect(b.send).not.toHaveBeenCalled();
  // It never began, so its notice never says a delivery may have started.
  expect(reportOf(b.db, 'sorter').row).toMatchObject({
    state: 'declined',
    terminalReason: 'The report could not be delivered after the server restarted.',
    noticeState: 'accepted',
  });
  expect(b.told).toEqual([
    expect.objectContaining({ sessionId: 'sorter', deliveryUnknown: false }),
  ]);
  now += EFFECT_LEASE_MS + 1;
  const c = bootOf(BOOT_C);
  c.record.recovery.recoverAtBoot();
  await c.record.worker.runOnce();
  await c.back.recoverPending();
  await settle();
  expect(c.told).toEqual([]);
  expect(c.send).not.toHaveBeenCalled();
});

it.each([
  ['the same boot', false],
  ['the next boot, after a kill', true],
])(
  'a card opened after an answered one is looked at when due, by %s (DOR-5677)',
  async (_, kill) => {
    const cards = new Map([
      ['card-1', true],
      ['card-2', true],
    ]);
    const cardOpen = (id: string) => cards.get(id);
    const blocked = { lifecycle: 'blocked', limit: null } as SessionStatus;
    const wait = (card: string) => ({
      key: `sorter:ask:${card}`,
      what: `It asks for ${card}.`,
      card,
    });
    const a = bootOf(BOOT_A, { cardOpen, statusOf: () => blocked });
    await a.back.onWaiting('sorter', wait('card-1'));
    expect(a.send).toHaveBeenCalledTimes(1);
    cards.set('card-1', false);
    await a.back.onWaiting('sorter', wait('card-2'));
    expect(a.later).not.toHaveBeenCalled();

    let last = a;
    if (kill) {
      last = bootOf(BOOT_B, { cardOpen });
      last.record.recovery.recoverAtBoot();
      await last.back.recoverPending();
    }
    now += LATER_WAIT_MS - 1;
    await last.record.worker.runOnce();
    await settle();
    expect(a.send.mock.calls.length + (kill ? last.send.mock.calls.length : 0)).toBe(1);
    now += 1;
    await last.record.worker.runOnce();
    await settle();
    expect(a.send.mock.calls.length + (kill ? last.send.mock.calls.length : 0)).toBe(2);
    expect(last.send.mock.calls.at(-1)![1].message).toContain('It asks for card-2.');
  }
);

it.each([
  ['a first card', false],
  ['a card taken over from its look', true],
])(
  'reports %s asked again after a kill in its settle, before the old lease lapses (DOR-5677)',
  async (_, takenOver) => {
    const cards = new Map([['card-0', true]]);
    const cardOpen = (id: string) => cards.get(id);
    const blocked = { lifecycle: 'blocked', limit: null } as SessionStatus;
    const wait = (card: string) => ({
      key: `sorter:ask:${card}`,
      what: `It asks for ${card}.`,
      card,
    });
    let stuck = false;
    const delay = () => (stuck ? new Promise<void>(() => {}) : Promise.resolve());
    const a = bootOf(BOOT_A, { cardOpen, statusOf: () => blocked, delay });
    cards.set('card-1', true);
    if (takenOver) {
      await a.back.onWaiting('sorter', wait('card-0'));
      cards.set('card-0', false);
      await a.back.onWaiting('sorter', wait('card-1'));
      a.back.onTurnCutOff('sorter');
      a.send.mockClear();
    }
    stuck = true;
    void a.back.onWaiting('sorter', wait('card-1'));
    await settle();
    expect(a.send).not.toHaveBeenCalled();

    // The kill, and a new boot while the dead one's lease still stands.
    now += 1_000;
    const b = bootOf(BOOT_B, { cardOpen, statusOf: () => blocked });
    b.record.recovery.recoverAtBoot();
    await b.back.recoverPending();
    await b.back.onWaiting('sorter', wait('card-1'));
    expect(b.send).toHaveBeenCalledTimes(1);
    now += Math.max(RUN_LEASE_MS, EFFECT_LEASE_MS, LATER_WAIT_MS) + 1;
    await b.record.worker.runOnce();
    await settle();
    expect(b.send).toHaveBeenCalledTimes(1);
  }
);
