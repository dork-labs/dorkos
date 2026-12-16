/** Codex usage and session limits for the active process and legacy default. */
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { mergeLedger, type LedgerObservation } from '@dorkos/shared/account-usage';
import { setAccountUsageStore } from '../../../core/usage/current-usage-store.js';
import { AccountUsageStore } from '../../../core/usage/account-usage-store.js';
import {
  SessionLimitStore,
  setSessionLimitStore,
} from '../../../session/fleet/session-limit-store.js';
import { codexLimitOf, isCodexUsageLimitMessage, noteCodexTurnUsage } from '../account-usage.js';
import { ProcessRateLimits } from '../app-server/rate-limits.js';
import { makeAppServerHarness } from './app-server-harness.js';
import type { FakeTurnContext } from './fake-app-server.js';

const NOW = new Date('2026-09-10T23:50:36.000Z');

/**
 * Pinned from a real rollout `token_count` line (Codex, Pro plan, 2026-09-10),
 * with a 5-hour primary added beside its weekly window: `resets_at` is epoch
 * seconds, `balance` the CLI's own string.
 */
function realRateLimits(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    limit_id: 'codex',
    limit_name: null,
    primary: { used_percent: 12.0, window_minutes: 300, resets_at: 1789560000 },
    secondary: { used_percent: 25.0, window_minutes: 10080, resets_at: 1789663865 },
    credits: { has_credits: false, unlimited: false, balance: '0' },
    individual_limit: null,
    spend_control_reached: null,
    plan_type: 'pro',
    rate_limit_reached_type: null,
    ...overrides,
  };
}

/** A real model-specific limit record (its own `limit_id` and `limit_name`). */
const SPARK_LIMIT = {
  limit_id: 'codex_bengalfox',
  limit_name: 'GPT-5.3-Codex-Spark',
  primary: { used_percent: 40.0, window_minutes: 300, resets_at: 1789560100 },
  secondary: { used_percent: 10.0, window_minutes: 10080, resets_at: 1789753399 },
  credits: { has_credits: false, unlimited: false, balance: '0' },
  plan_type: 'pro',
  rate_limit_reached_type: null,
};

let record: ReturnType<typeof vi.fn>;
let limits: SessionLimitStore;

beforeEach(() => {
  record = vi.fn();
  setAccountUsageStore({
    record,
    peek: (runtime: string, ids: readonly string[]) =>
      runtime === 'codex' && ids.includes('default')
        ? [{ runtime: 'codex', accountId: 'default', path: '/Users/dev/.codex' }]
        : [],
  } as unknown as AccountUsageStore);
  limits = new SessionLimitStore(createTestDb());
  setSessionLimitStore(limits);
});

afterEach(() => {
  setAccountUsageStore(undefined);
  setSessionLimitStore(undefined);
});

/** Every observation the store was handed, in order. */
function recorded(): LedgerObservation[] {
  return record.mock.calls.flatMap((call) => call[2] as LedgerObservation[]);
}

function windowOf(key: string) {
  return recorded().find((o) => 'key' in o && o.key === key) as
    Extract<LedgerObservation, { key: string }> | undefined;
}

describe('noteCodexTurnUsage', () => {
  it('maps a real-shaped record to five_hour and seven_day, with plan and credits facts, for codex:default', () => {
    const status = noteCodexTurnUsage({ sessionId: 's-1' }, [realRateLimits()], false, NOW);

    expect(status).toBeNull();
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![0]).toBe('codex');
    expect(record.mock.calls[0]![1]).toEqual({ accountId: 'default' });
    expect(windowOf('five_hour')).toMatchObject({
      usedPct: 12,
      windowMinutes: 300,
      resetsAt: new Date(1789560000 * 1000).toISOString(),
      status: null,
      source: 'rollout',
      observedAt: NOW.toISOString(),
    });
    expect(windowOf('seven_day')).toMatchObject({ usedPct: 25, windowMinutes: 10080 });
    expect(recorded()).toContainEqual(expect.objectContaining({ kind: 'plan', name: 'pro' }));
    expect(recorded()).toContainEqual(
      expect.objectContaining({
        kind: 'credits',
        hasCredits: false,
        unlimited: false,
        balance: '0',
      })
    );
  });

  it('keeps a model-specific limit in its own model:<slug> bucket, never on five_hour or seven_day', () => {
    noteCodexTurnUsage({ sessionId: 's-1' }, [realRateLimits(), SPARK_LIMIT], false, NOW);

    const keys = recorded().flatMap((o) => ('key' in o ? [o.key] : []));
    expect(keys.filter((k) => k === 'five_hour')).toHaveLength(1);
    expect(keys.filter((k) => k === 'seven_day')).toHaveLength(1);
    expect(windowOf('five_hour')).toMatchObject({ usedPct: 12 });
    expect(keys.filter((k) => k.startsWith('model:'))).toEqual(['model:gpt-5.3-codex-spark']);
  });

  it('keys a window of an unknown length by its minutes', () => {
    noteCodexTurnUsage(
      { sessionId: 's-1' },
      [
        realRateLimits({
          primary: { used_percent: 5, window_minutes: 1440, resets_at: 1789560000 },
          secondary: null,
        }),
      ],
      false,
      NOW
    );
    expect(windowOf('window:1440')).toMatchObject({ usedPct: 5, windowMinutes: 1440 });
  });

  it('a reached limit records the window rejected and sets the session limit', () => {
    const status = noteCodexTurnUsage(
      { sessionId: 's-1' },
      [
        realRateLimits({
          primary: { used_percent: 100, window_minutes: 300, resets_at: 1789560000 },
          rate_limit_reached_type: 'rate_limit_reached',
        }),
      ],
      false,
      NOW
    );

    expect(windowOf('five_hour')).toMatchObject({ status: 'rejected' });
    const expected = {
      accountId: 'default',
      window: 'five_hour',
      resetsAt: new Date(1789560000 * 1000).toISOString(),
      since: NOW.toISOString(),
      plan: { mode: 'ask' },
      scope: 'account',
      state: 'limited',
    };
    expect(status).toEqual({ type: 'session_status', data: { sessionId: 's-1', limit: expected } });
    expect(limits.get('s-1')).toMatchObject({
      limit: expected,
      scope: 'account',
      accountPath: '/Users/dev/.codex',
    });
  });

  it('a record at 100% with a null rate_limit_reached_type still sets the session limit', () => {
    const status = noteCodexTurnUsage(
      { sessionId: 's-1' },
      [
        realRateLimits({
          primary: null,
          secondary: { used_percent: 100.0, window_minutes: 10080, resets_at: 1789243480 },
        }),
      ],
      false,
      NOW
    );
    expect(status?.data).toMatchObject({
      limit: { window: 'seven_day', resetsAt: new Date(1789243480 * 1000).toISOString() },
    });
  });

  it('a turn without rate_limits records nothing and sets no limit', () => {
    expect(noteCodexTurnUsage({ sessionId: 's-1' }, [], false, NOW)).toBeNull();
    expect(record).not.toHaveBeenCalled();
    expect(limits.get('s-1')).toBeUndefined();
  });

  it('a turn that failed on Codex’s usage limit sets the limit even with nothing to name its window', () => {
    const status = noteCodexTurnUsage({ sessionId: 's-1' }, [], true, NOW);
    expect(status?.data).toMatchObject({ limit: { window: 'unknown', resetsAt: null } });
  });

  it('reports one limit per turn', () => {
    const state = { sessionId: 's-1' };
    expect(noteCodexTurnUsage(state, [], true, NOW)).not.toBeNull();
    expect(noteCodexTurnUsage(state, [], true, NOW)).toBeNull();
  });
});

describe('codexLimitOf', () => {
  const at = (
    key: string,
    usedPct: number | null,
    resetsAt: string | null,
    status = null as never
  ) =>
    ({
      key,
      usedPct,
      resetsAt,
      status,
      observedAt: NOW.toISOString(),
      source: 'rollout',
    }) as LedgerObservation;

  it('prefers a rejected plain window, the one with the latest reset', () => {
    expect(
      codexLimitOf(
        [
          at('five_hour', 100, '2026-09-11T02:00:00.000Z', 'rejected' as never),
          at('seven_day', 100, '2026-09-15T00:00:00.000Z', 'rejected' as never),
        ],
        false
      )
    ).toEqual({ window: 'seven_day', resetsAt: '2026-09-15T00:00:00.000Z' });
  });

  it('never stops the account on a model bucket alone', () => {
    expect(codexLimitOf([at('model:spark', 100, null, 'rejected' as never)], false)).toBeNull();
    expect(codexLimitOf([at('model:spark', 100, null, 'rejected' as never)], true)).toEqual({
      window: 'model:spark',
      resetsAt: null,
    });
  });

  it('finds no limit below 100% on a turn that did not fail on one', () => {
    expect(codexLimitOf([at('five_hour', 99, null)], false)).toBeNull();
  });
});

describe('isCodexUsageLimitMessage', () => {
  it('matches Codex’s own usage-limit wording, straight or curly', () => {
    expect(
      isCodexUsageLimitMessage(
        'You’ve hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Sep 27th, 2026 11:09 AM.'
      )
    ).toBe(true);
    expect(isCodexUsageLimitMessage("You've hit your usage limit.")).toBe(true);
  });

  it('a plain 429 throttle is not the account running out, so it sets no limit', () => {
    const message = 'exceeded retry limit, last status: 429 Too Many Requests';
    expect(isCodexUsageLimitMessage(message)).toBe(false);
    expect(
      noteCodexTurnUsage({ sessionId: 's-1' }, [], isCodexUsageLimitMessage(message), NOW)
    ).toBeNull();
  });

  it('does not match an ordinary failure', () => {
    expect(isCodexUsageLimitMessage('command failed with exit code 1')).toBe(false);
    expect(isCodexUsageLimitMessage('Reconnecting... 2/5')).toBe(false);
  });
});

it('a late initial read fills missing windows without displacing a rolling update', () => {
  const processLimits = new ProcessRateLimits('/fixture/work');
  processLimits.observe({ primary: { usedPercent: 80, windowDurationMins: 300 } });
  const primary = { usedPercent: 12, windowDurationMins: 300 };
  processLimits.seed(
    {
      rateLimits: { primary },
      rateLimitsByLimitId: {
        spark: { primary },
        codex: { primary, secondary: { usedPercent: 70, windowDurationMins: 10080 } },
      },
    },
    NOW
  );
  processLimits.observe({ primary: null });
  expect(record).toHaveBeenCalledTimes(3);
  expect(record).toHaveBeenLastCalledWith('codex', { path: '/fixture/work' }, [
    expect.objectContaining({ key: 'seven_day', usedPct: 70, observedAt: NOW.toISOString() }),
  ]);
  expect(processLimits.current()).toEqual([
    expect.objectContaining({ key: 'five_hour', usedPct: 80 }),
    expect.objectContaining({ key: 'seven_day', usedPct: 70, observedAt: NOW.toISOString() }),
    expect.objectContaining({ key: 'model:spark', usedPct: 12 }),
  ]);
});

it('keeps an unplaced rejection unknown until an outstanding read identifies its window', () => {
  const processLimits = new ProcessRateLimits('/fixture/work');
  const started = new Date(Date.now() - 1_000);
  processLimits.observe({ rateLimitReachedType: 'rate_limit_reached' });
  processLimits.observe({ primary: { usedPercent: 95, windowDurationMins: 300, resetsAt: 1e99 } });
  expect(record).not.toHaveBeenCalled();
  expect(processLimits.current()).toEqual([]);
  processLimits.seed(
    { rateLimits: { primary: { usedPercent: 85, windowDurationMins: 300 } } },
    started
  );
  const [share, status] = recorded();
  expect(share).toMatchObject({ key: 'five_hour', usedPct: 85, observedAt: started.toISOString() });
  expect(status).toMatchObject({ key: 'five_hour', status: 'rejected' });
  expect(status).not.toHaveProperty('usedPct');
  expect(Date.parse(status!.observedAt)).toBeGreaterThan(started.getTime());
  processLimits.observe({ primary: { usedPercent: 10, windowDurationMins: 300 } });
  expect(codexLimitOf(processLimits.current(), false)).toBeNull();
});

it('publishes a model bucket only when its winning window is measured or changes', () => {
  const bucket = new ProcessRateLimits('/fixture/work');
  const secondary = (usedPercent: number) => ({ usedPercent, windowDurationMins: 10080 });
  const time = (step: number) => new Date(NOW.getTime() + step * 1000);
  function check(step: number, usedPct: number, status: 'rejected' | null = null) {
    const expected = { usedPct, observedAt: time(step).toISOString(), status };
    const saved = mergeLedger(null, recorded(), new Date(), {
      runtime: 'codex',
      accountId: 'work',
    });
    expect(saved.ledger).toMatchObject({ windows: { 'model:spark': expected } });
    expect(bucket.current()).toMatchObject([expected]);
  }
  function update(step: number, fields: Record<string, unknown>) {
    vi.setSystemTime(time(step));
    bucket.observe({ limitId: 'spark', ...fields });
  }
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    update(-1, { secondary: secondary(70) });
    const primary = { usedPercent: 85, windowDurationMins: 300 };
    vi.setSystemTime(time(0));
    bucket.seed({ rateLimits: { limitId: 'spark', primary, secondary: secondary(95) } }, time(-2));
    check(0, 85);
    update(1, { secondary: secondary(71) });
    check(0, 85);
    expect(record).toHaveBeenCalledTimes(2);
    update(2, { secondary: secondary(90) });
    check(2, 90);
    update(3, { secondary: secondary(10) });
    check(3, 85);
    update(4, { rateLimitReachedType: 'rate_limit_reached' });
    check(3, 85, 'rejected');
    expect(recorded().at(-1)).not.toHaveProperty('usedPct');
  } finally {
    vi.useRealTimers();
  }
});

it('attributes a personal turn to its process home even if the selected home changes', async () => {
  const dorkHome = await mkdtemp(join(tmpdir(), 'codex-usage-'));
  const main = join(dorkHome, 'machine');
  const work = join(dorkHome, 'work');
  let selected = work;
  const h = makeAppServerHarness({ personHome: () => selected });
  const store = new AccountUsageStore({
    dorkHome,
    timings: { flushDebounceMs: 5 },
    readConfig: async () => ({
      runtimes: {
        codex: {
          accounts: [
            { id: 'personal', path: main, label: 'Personal' },
            { id: 'work', path: work, label: 'Work' },
          ],
        },
      },
    }),
    resolveDefaultRoot: (runtime) => ({ path: runtime === 'codex' ? main : null, warnings: [] }),
  });
  try {
    await store.load();
    setAccountUsageStore(store);
    const folder = join(dorkHome, 'runtimes', 'codex', 'usage');
    const workLedger = async () => JSON.parse(await readFile(join(folder, 'work.json'), 'utf8'));
    let active: FakeTurnContext | undefined;
    h.host.home(work).nextTurn((turn) => {
      active = turn;
    });
    const running = h.run(h.request({ sessionId: 'work-chat' }));
    const turn = await vi.waitFor(() => {
      if (!active) throw new Error('Waiting for the personal turn');
      return active;
    });
    selected = main;
    let beforeEnd;
    try {
      turn.server.send({
        method: 'account/rateLimits/updated',
        params: { rateLimits: { secondary: { usedPercent: 80, windowDurationMins: 10080 } } },
      });
      const first = await vi.waitFor(async () => {
        const ledger = await workLedger();
        expect(ledger.windows).toMatchObject({
          five_hour: { usedPct: 12 },
          seven_day: { usedPct: 80 },
        });
        return ledger;
      });
      turn.server.send({
        method: 'account/rateLimits/updated',
        params: {
          rateLimits: {
            limitId: 'codex',
            primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1_900_000_000 },
          },
        },
      });
      beforeEnd = await vi.waitFor(async () => {
        const ledger = await workLedger();
        expect(ledger.windows.five_hour.usedPct).toBe(100);
        return ledger;
      });
      const measuredAt = beforeEnd.windows.five_hour.observedAt;
      turn.server.send({
        method: 'account/rateLimits/updated',
        params: { rateLimits: { rateLimitReachedType: 'rate_limit_reached' } },
      });
      turn.server.send({
        method: 'account/rateLimits/updated',
        params: {
          rateLimits: { limitId: 'spark', primary: { usedPercent: 20, windowDurationMins: 300 } },
        },
      });
      beforeEnd = await vi.waitFor(async () => {
        const ledger = await workLedger();
        expect(ledger.windows['model:spark']).toMatchObject({ usedPct: 20 });
        return ledger;
      });
      expect(beforeEnd.windows.five_hour).toMatchObject({
        status: 'rejected',
        usedPct: 100,
        observedAt: measuredAt,
      });
      expect(Date.parse(beforeEnd.windows.five_hour.statusObservedAt)).toBeGreaterThan(
        Date.parse(measuredAt)
      );
      expect(beforeEnd.windows.seven_day).toEqual(first.windows.seven_day);
      expect(limits.get('work-chat')).toBeUndefined();
    } finally {
      turn.agentMessage('Done');
      turn.complete('completed');
      await running;
    }
    const events = await running;
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'session_status',
        data: {
          sessionId: 'work-chat',
          limit: expect.objectContaining({ accountId: 'work', window: 'five_hour' }),
        },
      })
    );
    expect(limits.get('work-chat')).toMatchObject({ accountPath: work });
    await store.flush();
    expect(await workLedger()).toEqual(beforeEnd);
    expect(await readdir(folder)).toEqual(['work.json']);
    expect(JSON.parse(await readFile(join(folder, 'work.json'), 'utf8'))).toMatchObject({
      accountId: 'work',
      windows: { five_hour: { usedPct: 100 } },
    });
    await h.run(h.request({ sessionId: 'main-chat' }));
    expect(store.peek('codex', ['default'])[0]).toMatchObject({
      accountId: 'personal',
      windows: [expect.objectContaining({ usedPct: 12 })],
    });

    const mainBefore = store.peek('codex', ['default'])[0]!.windows;
    await h.run(h.request({ sessionId: 'main-chat' }));
    expect(store.peek('codex', ['default'])[0]!.windows).toEqual(mainBefore);
    expect(h.host.home(main).processes[0]!.requestsOf('account/rateLimits/read')).toHaveLength(1);

    selected = join(dorkHome, 'unregistered');
    // A hard refusal can arrive before the first reading for a new home.
    expect(store.usageAtPath('codex', selected)).toBeNull();
    noteCodexTurnUsage({ sessionId: 'no-reading' }, [], true, NOW, selected);
    const anonymous = { limit: { accountId: null }, accountPath: selected };
    expect(limits.get('no-reading')).toMatchObject(anonymous);
    h.host.home(selected).nextTurn((turn) => {
      turn.complete('failed', {
        message: 'Usage limit reached',
        codexErrorInfo: 'usageLimitExceeded',
      });
    });
    await h.run(h.request({ sessionId: 'unregistered-chat' }));
    expect(limits.get('unregistered-chat')).toMatchObject(anonymous);
    await store.flush();
    expect((await readdir(folder)).sort()).toEqual(['personal.json', 'work.json']);
  } finally {
    await h.pool.shutdown();
    store.stop();
    await rm(dorkHome, { recursive: true, force: true });
  }
});
