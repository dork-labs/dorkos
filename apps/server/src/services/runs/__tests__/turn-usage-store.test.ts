/**
 * The local turn usage ledger against the shared `TurnUsageStore` conformance
 * suite (DOR-5015), and the facts sink that feeds it: a `usage` fact is kept
 * for this computer's own runs only, in its own write.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { turnUsageConformance } from '@dorkos/test-utils/turn-usage-conformance';
import type { UsageRunFact } from '@dorkos/shared/turn-port';
import { linkingFactsSink } from '../run-bindings.js';
import { RunStore } from '../run-store.js';
import { createTurnUsageStore, TURN_USAGE_PRUNE_BATCH } from '../turn-usage/turn-usage-store.js';

let chats = 0;

/** A run of a fresh chat, ended, owned by `owner`. */
function addRun(db: Db, store: RunStore, owner: string, chat?: string): string {
  const run = store.create({
    chatKey: chat ?? `chat-demo-${++chats}`,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  db.update(turnRuns)
    .set({ status: 'ended', ownerEpoch: owner, ending: 'completed' })
    .where(eq(turnRuns.id, run.id))
    .run();
  return run.id;
}

/** A fresh ledger over a fresh store, with a clock the suite sets. */
function makeLedger(epoch = 'computer-a') {
  const db = createTestDb();
  let now = Date.parse('2026-12-01T00:00:00.000Z');
  const store = new RunStore(db, { epoch, now: () => now });
  return {
    db,
    runs: store,
    store: createTurnUsageStore(db, store),
    addRun: (owner: string, chat?: string) => addRun(db, store, owner, chat),
    setNow: (iso: string) => void (now = Date.parse(iso)),
  };
}

turnUsageConformance(() => makeLedger(), { name: 'the local turn usage ledger — conformance' });

describe('the local ledger', () => {
  it('prunes in batches, so a long backlog never holds the store in one write', () => {
    const ledger = makeLedger();
    ledger.setNow('2024-01-01T00:00:00.000Z');
    const total = TURN_USAGE_PRUNE_BATCH * 2 + 7;
    for (let i = 0; i < total; i++) {
      const runId = ledger.addRun('computer-a');
      ledger.store.record(
        {
          kind: 'usage',
          runId,
          runtime: 'doe',
          durationMs: 1,
          toolCalls: 0,
          toolCallsByKind: {},
        },
        'computer-a'
      );
    }
    expect(ledger.store.prune('2025-01-01T00:00:00.000Z')).toBe(total);
  });

  it('clears a backlog larger than one batch', () => {
    const ledger = makeLedger();
    const total = TURN_USAGE_PRUNE_BATCH + 3;
    for (let i = 0; i < total; i++) {
      const runId = ledger.addRun('computer-a');
      ledger.store.record(
        { kind: 'usage', runId, runtime: 'doe', durationMs: 1, toolCalls: 0, toolCallsByKind: {} },
        'computer-a'
      );
    }
    expect(ledger.store.clear()).toBe(total);
  });
});

describe('the facts sink keeps usage for this computer’s own runs', () => {
  const EPOCH = '01BOOTEPOCH000000000000000';
  let ledger: ReturnType<typeof makeLedger>;

  beforeEach(() => {
    ledger = makeLedger(EPOCH);
  });

  const fact = (runId: string): UsageRunFact => ({
    kind: 'usage',
    runId,
    runtime: 'opencode',
    outputTokens: 12,
    durationMs: 40,
    toolCalls: 1,
    toolCallsByKind: { shell: 1 },
  });

  it('keeps a fact for a run this boot owns, and leaves the run as it was', () => {
    const runId = ledger.addRun(EPOCH);
    const before = ledger.runs.get(runId);
    linkingFactsSink(ledger.db, ledger.runs, undefined, undefined, ledger.store).report(
      fact(runId)
    );
    expect(ledger.store.get(runId)?.outputTokens).toBe(12);
    expect(ledger.runs.get(runId)).toEqual(before);
  });

  it('refuses a usage fact for another computer’s run', () => {
    const runId = ledger.addRun('01OTHERCOMPUTER00000000000');
    linkingFactsSink(ledger.db, ledger.runs, undefined, undefined, ledger.store).report(
      fact(runId)
    );
    expect(ledger.store.get(runId)).toBeUndefined();
  });
});
