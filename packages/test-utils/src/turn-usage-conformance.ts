/**
 * Shared `TurnUsageStore` conformance suite (DOR-5015): the behavior every
 * turn usage ledger clears, the local SQLite store today and the space
 * store's half next.
 *
 * `turnUsageConformance(makeLedger, opts)` registers a `describe` block that
 * asserts the contract in `@dorkos/shared/turn-port` (`run-fact-usage.ts`)
 * against any backend, given a factory for an empty ledger, a way to add a
 * run owned by a named computer, and a clock it can set.
 *
 * What it asserts: a fact is kept as sent; a count the runtime did not report
 * stays absent; a malformed fact is refused; a run the ledger does not know,
 * or one another computer owns, is refused; the first write wins and a
 * second is refused, never written over; prune removes rows older than the
 * limit and keeps newer ones; clear removes them all; a read counts turns
 * with no cost, reads one model when asked, names its oldest row's time, and
 * cuts one page of its order by offset and limit.
 *
 * What it does not: who may clear or change the retention (the route and the
 * config door check that), and that nothing kept reaches telemetry (tested at
 * the meter, `run-usage.test.ts`).
 *
 * @module test-utils/turn-usage-conformance
 */
import { describe, expect, it } from 'vitest';
import type { TurnUsageStore, UsageRunFact } from '@dorkos/shared/turn-port';

/** One empty ledger, and how to set up what it reads. */
export interface TurnUsageLedgerUnderTest {
  /** The store under test. */
  store: TurnUsageStore;
  /**
   * Add a run owned by `owner`, as the store's run record would hold it.
   *
   * @param owner - The owning computer, as `record`'s `reporter` names it.
   * @param chat - The run's chat; a fresh one when not given.
   * @returns The run's id.
   */
  addRun(owner: string, chat?: string): string | Promise<string>;
  /**
   * Set the clock the store stamps new rows with.
   *
   * @param iso - The time, ISO 8601.
   */
  setNow(iso: string): void;
}

/** What the suite needs besides the factory. */
export interface TurnUsageConformanceOptions {
  /** The `describe` block's name. */
  name: string;
}

/** A full fact for `runId`, as a Claude Code turn reports one. */
function factFor(runId: string): UsageRunFact {
  return {
    kind: 'usage',
    runId,
    runtime: 'claude-code',
    model: 'claude-opus-5-5[1m]',
    inputTokens: 1_200,
    outputTokens: 340,
    cacheReadTokens: 45_000,
    cacheCreationTokens: 800,
    costUsd: 0.0425,
    durationMs: 12_345,
    toolCalls: 3,
    toolCallsByKind: { read: 2, dorkos: 1 },
  };
}

const MAC = 'computer-a';
const OTHER = 'computer-b';

/**
 * Register the conformance suite for one `TurnUsageStore` backend.
 *
 * @param makeLedger - A fresh, empty ledger per case.
 * @param opts - The suite's name.
 */
export function turnUsageConformance(
  makeLedger: () => TurnUsageLedgerUnderTest | Promise<TurnUsageLedgerUnderTest>,
  opts: TurnUsageConformanceOptions
): void {
  describe(opts.name, () => {
    it('keeps a fact as it was sent, with the time it was kept', async () => {
      const ledger = await makeLedger();
      ledger.setNow('2026-12-01T10:00:00.000Z');
      const runId = await ledger.addRun(MAC);
      expect(ledger.store.record(factFor(runId), MAC)).toBe('recorded');
      const { kind: _kind, ...kept } = factFor(runId);
      expect(ledger.store.get(runId)).toEqual({ ...kept, createdAt: '2026-12-01T10:00:00.000Z' });
    });

    it('leaves a count the runtime did not report absent, never zero', async () => {
      const ledger = await makeLedger();
      const runId = await ledger.addRun(MAC);
      const fact: UsageRunFact = {
        kind: 'usage',
        runId,
        runtime: 'codex',
        durationMs: 10,
        toolCalls: 0,
        toolCallsByKind: {},
      };
      expect(ledger.store.record(fact, MAC)).toBe('recorded');
      const row = ledger.store.get(runId);
      for (const key of [
        'model',
        'inputTokens',
        'outputTokens',
        'cacheReadTokens',
        'cacheCreationTokens',
        'costUsd',
      ]) {
        expect(row).not.toHaveProperty(key);
      }
    });

    it('refuses a malformed fact: an unknown runtime, a tool name, a bad model id, a negative', async () => {
      const ledger = await makeLedger();
      const runId = await ledger.addRun(MAC);
      const good = factFor(runId);
      for (const bad of [
        { ...good, runtime: 'made-up' },
        { ...good, toolCallsByKind: { Bash: 1 } },
        { ...good, model: 'x'.repeat(129) },
        { ...good, model: 'opus <b>' },
        { ...good, inputTokens: -1 },
        { ...good, outputTokens: 1.5 },
        { ...good, toolCalls: Number.MAX_SAFE_INTEGER },
        { ...good, agentName: 'a made-up agent' },
      ]) {
        expect(ledger.store.record(bad, MAC)).toBe('invalid');
      }
      expect(ledger.store.get(runId)).toBeUndefined();
    });

    it('refuses a fact for a run it does not know', async () => {
      const ledger = await makeLedger();
      expect(ledger.store.record(factFor('01JZ00000000000000000000ZZ'), MAC)).toBe('no_run');
    });

    it('refuses a usage fact for another computer’s run', async () => {
      const ledger = await makeLedger();
      const runId = await ledger.addRun(OTHER);
      expect(ledger.store.record(factFor(runId), MAC)).toBe('not_owner');
      expect(ledger.store.get(runId)).toBeUndefined();
    });

    it('keeps the first write and refuses a second, never writing over it', async () => {
      const ledger = await makeLedger();
      const runId = await ledger.addRun(MAC);
      expect(ledger.store.record(factFor(runId), MAC)).toBe('recorded');
      expect(ledger.store.record({ ...factFor(runId), inputTokens: 1 }, MAC)).toBe('duplicate');
      expect(ledger.store.get(runId)?.inputTokens).toBe(1_200);
    });

    it('prunes rows older than the limit and keeps newer ones', async () => {
      const ledger = await makeLedger();
      const old: string[] = [];
      ledger.setNow('2025-01-01T00:00:00.000Z');
      for (let i = 0; i < 3; i++) {
        const runId = await ledger.addRun(MAC);
        ledger.store.record(factFor(runId), MAC);
        old.push(runId);
      }
      ledger.setNow('2026-12-01T00:00:00.000Z');
      const fresh = await ledger.addRun(MAC);
      ledger.store.record(factFor(fresh), MAC);

      expect(ledger.store.prune('2025-11-01T00:00:00.000Z')).toBe(3);
      for (const runId of old) expect(ledger.store.get(runId)).toBeUndefined();
      expect(ledger.store.get(fresh)).toBeDefined();
      expect(ledger.store.prune('2025-11-01T00:00:00.000Z')).toBe(0);
    });

    it('totals a window by runtime, biggest cost first, and names the chats in it', async () => {
      const ledger = await makeLedger();
      ledger.setNow('2026-11-20T10:00:00.000Z');
      const a = await ledger.addRun(MAC, 'chat-demo-a');
      ledger.store.record({ ...factFor(a), costUsd: 1 }, MAC);
      const b = await ledger.addRun(MAC, 'chat-demo-b');
      ledger.store.record({ ...factFor(b), runtime: 'codex', costUsd: 2, inputTokens: 5 }, MAC);
      ledger.setNow('2026-12-05T10:00:00.000Z');
      const late = await ledger.addRun(MAC, 'chat-demo-c');
      ledger.store.record(factFor(late), MAC);

      const window = { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' };
      const groups = ledger.store.summarize({ groupBy: 'runtime', ...window });
      expect(groups.map((group) => [group.key, group.turns, group.costUsd])).toEqual([
        ['codex', 1, 2],
        ['claude-code', 1, 1],
      ]);
      expect(groups[0]).toMatchObject({ inputTokens: 5, name: null, removed: false });
      expect(ledger.store.chatsIn(window.from, window.to).sort()).toEqual([
        'chat-demo-a',
        'chat-demo-b',
      ]);
      expect(
        ledger.store.summarize({ groupBy: 'chat', ...window, onlyChats: new Set(['chat-demo-b']) })
      ).toEqual([expect.objectContaining({ key: 'chat-demo-b', turns: 1 })]);
    });

    it('cuts one page of its order: an offset, then at most a limit', async () => {
      const ledger = await makeLedger();
      ledger.setNow('2026-11-20T10:00:00.000Z');
      for (const [chat, costUsd] of [
        ['chat-demo-a', 3],
        ['chat-demo-b', 2],
        ['chat-demo-c', 1],
      ] as const) {
        const runId = await ledger.addRun(MAC, chat);
        ledger.store.record({ ...factFor(runId), costUsd }, MAC);
      }
      const window = { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' };
      const keys = (page: { offset?: number; limit?: number }) =>
        ledger.store.summarize({ groupBy: 'chat', ...window, ...page }).map((group) => group.key);
      expect(keys({})).toEqual(['chat-demo-a', 'chat-demo-b', 'chat-demo-c']);
      expect(keys({ limit: 2 })).toEqual(['chat-demo-a', 'chat-demo-b']);
      expect(keys({ offset: 1, limit: 1 })).toEqual(['chat-demo-b']);
      expect(keys({ offset: 2 })).toEqual(['chat-demo-c']);
      expect(keys({ offset: 3, limit: 5 })).toEqual([]);
    });

    it('counts turns with no cost, reads one model, and says when its oldest row was kept', async () => {
      const ledger = await makeLedger();
      expect(ledger.store.firstAt()).toBeNull();
      ledger.setNow('2026-11-20T10:00:00.000Z');
      const priced = await ledger.addRun(MAC);
      ledger.store.record(factFor(priced), MAC);
      ledger.setNow('2026-11-21T10:00:00.000Z');
      const free = await ledger.addRun(MAC);
      const { costUsd: _cost, ...unpriced } = factFor(free);
      ledger.store.record({ ...unpriced, model: 'gpt-5.1-codex' }, MAC);

      const window = { from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' };
      expect(ledger.store.summarize({ groupBy: 'runtime', ...window })).toEqual([
        expect.objectContaining({ key: 'claude-code', turns: 2, unpricedTurns: 1 }),
      ]);
      expect(
        ledger.store.summarize({ groupBy: 'model', ...window, model: 'gpt-5.1-codex' })
      ).toEqual([expect.objectContaining({ key: 'gpt-5.1-codex', turns: 1, costUsd: 0 })]);
      expect(ledger.store.firstAt()).toBe('2026-11-20T10:00:00.000Z');
    });

    it('clears every row', async () => {
      const ledger = await makeLedger();
      const a = await ledger.addRun(MAC);
      const b = await ledger.addRun(MAC);
      ledger.store.record(factFor(a), MAC);
      ledger.store.record(factFor(b), MAC);
      expect(ledger.store.clear()).toBe(2);
      expect(ledger.store.get(a)).toBeUndefined();
      expect(ledger.store.clear()).toBe(0);
    });
  });
}
