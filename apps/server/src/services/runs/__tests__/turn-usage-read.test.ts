/**
 * The turn usage ledger's read (DOR-5015): each grouping totals the turns in
 * its window, names agents as the space knows them today, shows a removed
 * agent as removed, and refuses a bad grouping, a caller on the network and a
 * turn that read words from outside the team.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agents, eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../index.js';
import type { RunStore } from '../run-store.js';
import {
  setTurnUsageOutsideWordsCheck,
  turnUsageReport,
} from '../turn-usage/turn-usage-capability.js';

const EPOCH = '01BOOTEPOCH000000000000000';
const SCOUT = '01SCOUTAGENTULID0000000000';
const GONE = '01GONEAGENTULID00000000000';

let db: Db;
let runs: RunStore;
let clock = Date.parse('2026-12-01T09:00:00.000Z');

/** A person reads every chat. */
const ALL = () => undefined;

/** A person at this computer: request facts that are not from the network. */
const HERE = { request: { fromNetwork: false } } as unknown as CapabilityHandlerContext;

/** One turn of `chat` by `agentId`, kept at `at`, with its usage. */
function turn(chat: string, agentId: string | null, at: string, usage: Record<string, unknown>) {
  clock = Date.parse(at);
  const run = runs.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status: 'ended', ownerEpoch: EPOCH, agentId, ending: 'completed' })
    .where(eq(turnRuns.id, run.id))
    .run();
  const kept = getRunRecord()!.usage.record(
    { kind: 'usage', runId: run.id, toolCallsByKind: {}, ...usage },
    EPOCH
  );
  expect(kept).toBe('recorded');
}

beforeEach(() => {
  db = createTestDb();
  runs = installRunRecord(db, { epoch: EPOCH, now: () => clock, ownerHolds: () => true });
  db.insert(agents)
    .values({
      id: SCOUT,
      name: 'scout',
      displayName: 'Scout',
      runtime: 'claude-code',
      projectPath: '/demo/agents/scout',
      namespace: 'default',
      registeredAt: '2026-11-01T00:00:00.000Z',
      registeredBy: 'test',
      updatedAt: '2026-11-01T00:00:00.000Z',
    } as typeof agents.$inferInsert)
    .run();
  const base = { durationMs: 1_000, toolCalls: 1 };
  turn('chat-demo-1', SCOUT, '2026-11-20T10:00:00.000Z', {
    ...base,
    runtime: 'claude-code',
    model: 'claude-opus-5-5',
    inputTokens: 100,
    outputTokens: 10,
    costUsd: 0.5,
  });
  turn('chat-demo-1', SCOUT, '2026-11-21T10:00:00.000Z', {
    ...base,
    runtime: 'claude-code',
    model: 'claude-opus-5-5',
    inputTokens: 200,
    outputTokens: 20,
    costUsd: 0.25,
  });
  turn('chat-demo-2', GONE, '2026-11-21T11:00:00.000Z', {
    ...base,
    runtime: 'codex',
    outputTokens: 5,
  });
  // Outside the window below.
  turn('chat-demo-3', SCOUT, '2026-10-01T10:00:00.000Z', {
    ...base,
    runtime: 'doe',
    costUsd: 9,
  });
});

afterEach(() => {
  uninstallRunRecord();
});

const window = { from: '2026-11-15T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z' };
const read = (groupBy: string) => turnUsageReport({ groupBy, ...window }, HERE, ALL);

describe('each grouping', () => {
  it('groups by agent, names it as the space knows it today, and marks a removed one', () => {
    const report = read('agent');
    expect(report).toMatchObject({ groupBy: 'agent', ...window });
    expect(report.groups).toEqual([
      {
        key: SCOUT,
        name: 'Scout',
        removed: false,
        agentName: null,
        startedAt: null,
        turns: 2,
        unpricedTurns: 0,
        inputTokens: 300,
        outputTokens: 30,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        costUsd: 0.75,
        durationMs: 2_000,
        toolCalls: 2,
      },
      expect.objectContaining({
        key: GONE,
        name: null,
        removed: true,
        turns: 1,
        unpricedTurns: 1,
        outputTokens: 5,
      }),
    ]);
  });

  it('groups by chat, model, runtime and day', () => {
    const keys = (groupBy: string) => read(groupBy).groups.map((group) => [group.key, group.turns]);
    expect(keys('chat')).toEqual([
      ['chat-demo-1', 2],
      ['chat-demo-2', 1],
    ]);
    expect(keys('model')).toEqual([
      ['claude-opus-5-5', 2],
      [null, 1],
    ]);
    expect(keys('runtime')).toEqual([
      ['claude-code', 2],
      ['codex', 1],
    ]);
    expect(keys('day').sort()).toEqual([
      ['2026-11-20', 1],
      ['2026-11-21', 2],
    ]);
  });

  it('names a chat group’s agent and when the chat started', () => {
    const chats = turnUsageReport(
      { groupBy: 'chat', from: '2026-01-01T00:00:00.000Z', to: '2026-12-31T00:00:00.000Z' },
      HERE,
      ALL
    ).groups;
    const byChat = new Map(chats.map((row) => [row.key, row]));
    expect(byChat.get('chat-demo-1')).toMatchObject({
      agentName: 'Scout',
      startedAt: '2026-11-20T10:00:00.000Z',
    });
    // A removed agent has no name to show.
    expect(byChat.get('chat-demo-2')?.agentName).toBeNull();
  });

  it('counts only the turns in its window', () => {
    const all = turnUsageReport(
      { groupBy: 'runtime', from: '2026-01-01T00:00:00.000Z', to: '2026-12-31T00:00:00.000Z' },
      HERE,
      ALL
    );
    expect(all.groups.map((group) => group.key)).toContain('doe');
    expect(read('runtime').groups.map((group) => group.key)).not.toContain('doe');
  });

  it('defaults to the last 30 days, grouped by agent', () => {
    const report = turnUsageReport({}, HERE, ALL, () => Date.parse('2026-11-25T00:00:00.000Z'));
    expect(report).toMatchObject({
      groupBy: 'agent',
      from: '2026-10-26T00:00:00.000Z',
      to: '2026-11-25T00:00:00.000Z',
    });
  });

  it('counts one agent or one model when asked, and says when the ledger starts', () => {
    const scout = turnUsageReport({ groupBy: 'chat', ...window, agentId: SCOUT }, HERE, ALL);
    expect(scout.groups.map((group) => [group.key, group.turns])).toEqual([['chat-demo-1', 2]]);
    const opus = turnUsageReport(
      { groupBy: 'agent', ...window, model: 'claude-opus-5-5' },
      HERE,
      ALL
    );
    expect(opus.groups.map((group) => [group.key, group.costUsd])).toEqual([[SCOUT, 0.75]]);
    expect(scout.since).toBe('2026-10-01T10:00:00.000Z');
  });

  it('cuts days on the reader’s clock', () => {
    // 2026-11-21T10:00Z and 11:00Z are still the 20th at UTC-12.
    const days = turnUsageReport(
      { groupBy: 'day', ...window, utcOffsetMinutes: -720 },
      HERE,
      ALL
    ).groups.map((group) => [group.key, group.turns]);
    expect(days.sort()).toEqual([
      ['2026-11-19', 1],
      ['2026-11-20', 2],
    ]);
  });

  it('pages its groups in the same order', () => {
    const first = turnUsageReport({ groupBy: 'chat', ...window, limit: 1 }, HERE, ALL);
    expect(first.groups.map((group) => group.key)).toEqual(['chat-demo-1']);
    expect(first.nextCursor).toBe('1');
    const second = turnUsageReport(
      { groupBy: 'chat', ...window, limit: 1, cursor: first.nextCursor! },
      HERE,
      ALL
    );
    expect(second.groups.map((group) => group.key)).toEqual(['chat-demo-2']);
    expect(second.nextCursor).toBeNull();
    // A cursor past every group, however long, is an empty last page.
    const past = turnUsageReport({ groupBy: 'chat', ...window, cursor: '9'.repeat(40) }, HERE, ALL);
    expect(past).toMatchObject({ groups: [], nextCursor: null });
  });

  it('reads an agent caller’s chats however many there are', () => {
    // Past SQLite's cap on bound values (32,766), were each chat one of them.
    const many = new Set(Array.from({ length: 40_000 }, (_, i) => `chat-demo-many-${i}`));
    many.add('chat-demo-2');
    const groups = getRunRecord()!.usage.summarize({ groupBy: 'chat', ...window, onlyChats: many });
    expect(groups.map((group) => group.key)).toEqual(['chat-demo-2']);
  });

  it('reads only the chats an agent caller may read', () => {
    const groups = getRunRecord()!.usage.summarize({
      groupBy: 'chat',
      ...window,
      onlyChats: new Set(['chat-demo-2']),
    });
    expect(groups.map((group) => group.key)).toEqual(['chat-demo-2']);
    expect(
      getRunRecord()!.usage.summarize({ groupBy: 'chat', ...window, onlyChats: new Set() })
    ).toEqual([]);
  });
});

describe('what it refuses', () => {
  const codeOf = (run: () => unknown) => {
    try {
      run();
    } catch (err) {
      return (
        (err as { code?: string; payload?: { code?: string } }).payload?.code ??
        (err as { code?: string }).code
      );
    }
    return 'nothing';
  };

  it('refuses a grouping it does not know, and a window backwards', () => {
    expect(codeOf(() => read('person'))).toBe('INVALID_TURN_USAGE_GROUPING');
    expect(codeOf(() => turnUsageReport({ from: window.to, to: window.from }, HERE, ALL))).toBe(
      'INVALID_TURN_USAGE_RANGE'
    );
    expect(codeOf(() => turnUsageReport({ from: 'last week' }, HERE, ALL))).toBe(
      'INVALID_TURN_USAGE_RANGE'
    );
  });

  it('refuses an agent whose turn read words from outside the team', () => {
    const agent = {
      request: { fromNetwork: false },
      identity: { agentPath: '/demo/agents/scout', displayName: 'Scout', createdAt: 'x' },
      sessionId: 'chat-demo-1',
    } as unknown as CapabilityHandlerContext;
    setTurnUsageOutsideWordsCheck(() => true);
    expect(codeOf(() => turnUsageReport({}, agent, ALL))).toBe('TURN_USAGE_MARKED_TURN');
    setTurnUsageOutsideWordsCheck(undefined);
    // Unwired, every agent caller is refused: the safe side.
    expect(codeOf(() => turnUsageReport({}, agent, ALL))).toBe('TURN_USAGE_MARKED_TURN');
    // A clean agent turn reads only the chats it may read.
    setTurnUsageOutsideWordsCheck(() => false);
    const mine = turnUsageReport(
      { groupBy: 'chat', ...window },
      agent,
      () => new Set(['chat-demo-2'])
    );
    expect(mine.groups.map((group) => group.key)).toEqual(['chat-demo-2']);
    // When the whole ledger starts is not the agent's to know.
    expect(mine.since).toBeNull();
    setTurnUsageOutsideWordsCheck(undefined);
  });

  it('refuses a machine whose agent token nobody could resolve', () => {
    const unresolved = {
      request: { fromNetwork: false },
      agentIdentityPresented: true,
    } as unknown as CapabilityHandlerContext;
    expect(codeOf(() => turnUsageReport({}, unresolved, ALL))).toBe('TURN_USAGE_MARKED_TURN');
  });

  it('refuses a caller on the network, and a call with no request facts', () => {
    const network = { request: { fromNetwork: true } } as unknown as CapabilityHandlerContext;
    expect(codeOf(() => turnUsageReport({}, network, ALL))).toBe('TURN_USAGE_NETWORK_REFUSED');
    expect(codeOf(() => turnUsageReport({}, undefined, ALL))).toBe('TURN_USAGE_NETWORK_REFUSED');
  });
});
