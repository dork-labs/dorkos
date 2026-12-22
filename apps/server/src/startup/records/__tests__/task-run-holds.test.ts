/**
 * A scheduled run is judged by its own turns, as the run record froze their marks (fewer-asks §6,
 * `task-run-holds.ts`): what its chat did later never clears it, and unknown is not clean.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  installRunRecord,
  uninstallRunRecord,
  type RunStore,
} from '../../../services/runs/index.js';
import type { FrozenTurnLevel } from '../../../services/runs/turn-levels/run-turn-levels.js';
import { taskRunHoldsOutsideText } from '../task-run-holds.js';

const EPOCH = '01BOOTEPOCH000000000000000';
const NOW = Date.parse('2026-01-05T12:00:00.000Z');
const CLEAN = { level: { asks: 'never', reach: 'full' }, marks: {} } as unknown as FrozenTurnLevel;
const MARKED = {
  level: { asks: 'never', reach: 'full', outsider: true },
  marks: { outsider: true },
} as unknown as FrozenTurnLevel;

let db: Db;
let store: RunStore;
let next: FrozenTurnLevel | undefined;

/** One turn of `chat` that ran and ended with `level` frozen, created at `at`. */
function endedTurn(chat: string, level: FrozenTurnLevel | undefined, at = NOW): string {
  next = level;
  const run = store.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null });
  const createdAt = new Date(at).toISOString();
  db.update(turnRuns)
    .set({
      status: 'running',
      runtime: 'claude-code',
      ownerEpoch: EPOCH,
      leaseUntil: NOW + 60_000,
      createdAt,
      startedAt: createdAt,
    })
    .where(eq(turnRuns.id, run.id))
    .run();
  store.endTurn(store.get(run.id)!, 'completed');
  return createdAt;
}

/** A schedule run that started just before `at` and finished just after it. */
const runAround = (sessionId: string, at: string) => ({
  sessionId,
  startedAt: new Date(Date.parse(at) - 1_000).toISOString(),
  finishedAt: new Date(Date.parse(at) + 1_000).toISOString(),
});

beforeEach(() => {
  db = createTestDb();
  store = installRunRecord(db, {
    epoch: EPOCH,
    ownerHolds: () => true,
    now: () => NOW,
    turnLevelAtEnd: () => next,
  });
});

afterEach(() => uninstallRunRecord());

describe('a scheduled run, by its own turns', () => {
  it('reads clean when every turn it ran ended clean', () => {
    const at = endedTurn('chat-clean', CLEAN);
    expect(taskRunHoldsOutsideText(runAround('chat-clean', at))).toBe(false);
  });

  it('holds when a turn it ran read outside words', () => {
    const at = endedTurn('chat-marked', MARKED);
    expect(taskRunHoldsOutsideText(runAround('chat-marked', at))).toBe(true);
  });

  it('keeps holding after a later clean turn in the same chat, which reads clean alone', () => {
    const marked = endedTurn('chat-sticky', MARKED);
    // The next run of a sticky schedule, or a person's own message, an hour later.
    const later = endedTurn('chat-sticky', CLEAN, NOW + 3_600_000);
    expect(taskRunHoldsOutsideText(runAround('chat-sticky', marked))).toBe(true);
    expect(taskRunHoldsOutsideText(runAround('chat-sticky', later))).toBe(false);
  });

  it.each([
    ['no turn in its window', () => runAround('chat-empty', new Date(NOW).toISOString())],
    [
      'a turn with no frozen marks',
      () => runAround('chat-unfrozen', endedTurn('chat-unfrozen', undefined)),
    ],
    ['no chat', () => ({ sessionId: null, startedAt: 'a', finishedAt: 'b' })],
    ['no finish yet', () => ({ sessionId: 'chat-running', startedAt: 'a', finishedAt: null })],
  ])('holds with %s', (_label, make) => {
    expect(taskRunHoldsOutsideText(make())).toBe(true);
  });

  it('holds with no run record installed', () => {
    const at = endedTurn('chat-gone', CLEAN);
    uninstallRunRecord();
    expect(taskRunHoldsOutsideText(runAround('chat-gone', at))).toBe(true);
  });
});
