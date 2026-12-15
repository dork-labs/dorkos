/**
 * Heartbeat keys an earlier release stored under the retired word (DOR-5699):
 * `commitment:<id>`, `stalled:commitment:<id>` and the `commitment-*` signals are
 * `todo` now. What a beat stored before the upgrade still counts as seen, so the
 * first beat after it raises nothing new.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { type Db } from '@dorkos/db';
import { resolveWorkingHours } from '@dorkos/shared/working-hours';
import type { TodoPromise } from '@dorkos/shared/todo-promise-schemas';
import { AuditLog } from '../../record/audit/audit-log.js';
import { AccountIds } from '../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../record/audit/audit-trail.js';
import { HeartbeatStore } from '../heartbeat-store.js';
import { BeatRunner, type BeatAgent } from '../beat-runner.js';
import { BeatOutbox } from '../outbox.js';
import { RaiseStore } from '../raises/raise-store.js';
import { createTodosGatherer } from '../gatherers/todo-promises.js';
import { resetBeatTurns } from '../beat-turns.js';
import { currentKey } from '../renamed-keys.js';

/** Monday 10:00 in New York: inside default working hours. */
const MONDAY_10AM = Date.parse('2026-10-12T14:00:00Z');
const HOURS = resolveWorkingHours({ timezone: 'America/New_York', workingHours: null });
const clock = {
  now: () => Date.now(),
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const juno: BeatAgent = { id: 'agent-juno', name: 'Juno', runtime: 'doe', projectPath: '/a/juno' };
const otto: BeatAgent = { id: 'agent-otto', name: 'Otto', runtime: 'doe', projectPath: '/a/otto' };

/** Juno's one open to-do, overdue since Saturday. */
const OVERDUE = { id: 'p1', what: 'Quote to Acme', dueAt: '2026-10-10T20:00:00Z' } as TodoPromise;

let db: Db;
let store: HeartbeatStore;
let raises: RaiseStore;
let launches: number;
let dms: string[];
let ids = 0;

beforeEach(() => {
  vi.useFakeTimers({ now: MONDAY_10AM });
  db = createTestDb();
  store = new HeartbeatStore(db);
  raises = new RaiseStore(db);
  launches = 0;
  dms = [];
  ids = 0;
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({
      db,
      installId: '1',
      readOwnerAccount: () => ({ id: 'acct-owner', name: 'Dorian' }),
    }),
  });
});

afterEach(() => {
  resetAuditTrail();
  resetBeatTurns();
  vi.useRealTimers();
});

/** A runner whose only news is Juno's overdue to-do. */
function runner(): BeatRunner {
  const todoPromises = { list: () => [OVERDUE] };
  return new BeatRunner({
    store,
    agents: { list: () => [juno], get: (id) => (id === juno.id ? juno : undefined) },
    runtimeRegistered: () => true,
    enabled: () => true,
    hoursFor: () => HOURS,
    gatherers: { todos: createTodosGatherer(todoPromises) },
    todoPromises,
    launcher: {
      launch: async () => {
        launches += 1;
        return { status: 'refused', message: 'not in this test' };
      },
      isBusy: () => false,
      lastError: () => null,
      rename: async () => undefined,
    },
    outbox: {
      accept: async () => 0,
      resolve: () => undefined,
      openRaises: () => [],
      raiseFailing: async () => undefined,
      deliverReport: async () => undefined,
    },
    readHeartbeat: async () => ({ kind: 'absent' }),
    random: () => 0.5,
    mintId: () => `id-${++ids}`,
    clock,
  });
}

/** The real outbox; a DM lands as `dm-<n>`. */
function outbox(): BeatOutbox {
  return new BeatOutbox({
    store,
    raises,
    managerOf: () => 'acct-owner',
    chainPersonOf: () => 'acct-owner',
    isAgent: (id) => id.startsWith('agent-'),
    presenceOf: () => ({ hours: HOURS, away: null }),
    postToRoom: () => ({ ok: true }),
    deliverDm: async (_agent, _to, text) => {
      dms.push(text);
      return { ok: true, entryId: `dm-${dms.length}` };
    },
    deliverNote: async () => ({ ok: true }),
    sendToAgent: async () => ({ ok: true }),
    agentOf: (id) => [juno, otto].find((agent) => agent.id === id),
    roomReachesPerson: () => false,
    enabled: () => true,
    mintId: () => `row-${++ids}`,
    clock,
  });
}

/** A raise Juno delivered before the upgrade, under the old key. */
function storedRaise(key: string, about: string[]): void {
  const at = new Date(MONDAY_10AM - 60 * 60 * 1000).toISOString();
  store.insertDelivered(
    {
      id: `old-${key}`,
      agentId: juno.id,
      beatId: 'beat-before',
      toAccount: 'acct-owner',
      rung: 'dm',
      text: 'Acme quote is overdue.',
      key,
      about: JSON.stringify(about),
      urgent: 0,
      roomId: null,
      deliverAfter: at,
      createdAt: at,
    },
    at,
    'dm-before'
  );
}

describe('reading a stored key (DOR-5699)', () => {
  it.each([
    ['commitment:p1', 'todo:p1'],
    ['commitment:p1:start:2026-10-12T09:30:00Z', 'todo:p1:start:2026-10-12T09:30:00Z'],
    ['commitment:p1|commitment-overdue', 'todo:p1|todo-overdue'],
    [
      'stalled:commitment:p1@2026-10-12#1|work-stalled',
      'stalled:todo:p1@2026-10-12#1|work-stalled',
    ],
    ['triage:commitment:p1', 'triage:todo:p1'],
    ['stalled:lane:s1@2026-10-12#1', 'stalled:lane:s1@2026-10-12#1'],
    ['run:r1|room-entry:e1', 'run:r1|room-entry:e1'],
  ])('reads %s as %s', (stored, current) => {
    expect(currentKey(stored)).toBe(current);
  });
});

describe('a beat after the rename (DOR-5699)', () => {
  it('counts an overdue to-do the last beat saw under its old key as seen', async () => {
    store.patchState(juno.id, {
      lastChangeKeys: JSON.stringify(['commitment:p1|commitment-overdue']),
    });
    await runner().wake(juno.id, { wake: 'event:test' });
    expect(launches).toBe(0);
    expect(store.getState(juno.id)?.lastChangeKeys).toBe(JSON.stringify(['todo:p1|todo-overdue']));
  });

  it('still works on it when no beat has seen it', async () => {
    await runner().wake(juno.id, { wake: 'event:test' });
    expect(launches).toBe(1);
  });
});

describe('raises stored under the old key (DOR-5699)', () => {
  it('tracks a re-raise of an open old-key raise instead of sending it again', async () => {
    storedRaise('commitment:p1', ['commitment:p1']);
    const box = outbox();
    await box.accept({
      agent: juno,
      beatId: 'beat-after',
      chatSessionId: 'chat',
      raises: [{ text: 'Acme quote is still overdue.', rung: 'dm', about: ['todo:p1'] }],
    });
    expect(dms).toEqual([]);
    expect(raises.queuedItems(juno.id)).toMatchObject([{ kind: 'still-open', key: 'todo:p1' }]);
  });

  it('does not let another agent raise what an old-key raise is already about', async () => {
    storedRaise('commitment:p1|run:r1', ['commitment:p1', 'run:r1']);
    await outbox().accept({
      agent: otto,
      beatId: 'beat-otto',
      chatSessionId: 'chat',
      raises: [{ text: 'Acme quote overdue.', rung: 'dm', about: ['todo:p1'] }],
    });
    expect(dms).toEqual([]);
  });

  it('replaces a raise held under its old key rather than holding a second one', () => {
    const later = new Date(MONDAY_10AM + 8 * 60 * 60 * 1000).toISOString();
    store.insertOutbox({
      id: 'held-old',
      agentId: juno.id,
      beatId: 'beat-before',
      toAccount: 'acct-owner',
      rung: 'dm',
      text: 'Acme quote is overdue.',
      key: 'commitment:p1',
      about: null,
      urgent: 0,
      roomId: null,
      deliverAfter: later,
      state: 'held',
      createdAt: new Date(MONDAY_10AM).toISOString(),
    });
    const match = { agentId: juno.id, toAccount: 'acct-owner', rung: 'dm' as const, roomId: null };
    expect(store.findHeld({ ...match, key: 'todo:p1' })?.id).toBe('held-old');
  });

  it('keeps one queued report line across the rename, and resolves it by either name', () => {
    const at = new Date(MONDAY_10AM).toISOString();
    const line = { agentId: juno.id, kind: 'triage' as const, text: 'Overdue: p1' };
    raises.queueItem('q-old', { ...line, key: 'triage:commitment:p1' }, at);
    raises.queueItem('q-new', { ...line, key: 'triage:todo:p1' }, at);
    expect(raises.queuedItems(juno.id).map((item) => item.id)).toEqual(['q-old']);
    raises.resolveKeys(juno.id, ['triage:commitment:p1'], at);
    expect(raises.queuedItems(juno.id)).toEqual([]);
  });

  it('lists an old-key raise under its new key, and closes it by the key its about keys make now', () => {
    storedRaise('commitment:p1|run:r1', ['commitment:p1', 'run:r1']);
    const box = outbox();
    expect(box.openRaises(juno.id).map((r) => r.key)).toEqual(['todo:p1|run:r1']);
    // Sorted, the new about keys put `run:` first: the order changed with the word.
    box.resolve(juno.id, ['run:r1|todo:p1']);
    expect(box.openRaises(juno.id)).toEqual([]);
  });
});
