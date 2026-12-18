import { describe, expect, it } from 'vitest';
import type { TurnUsageGroup } from '@dorkos/shared/turn-port';
import { formatCompact, formatCost, formatDelta } from '../lib/usage-format';
import { dailySeries, rangeWindows } from '../lib/usage-range';
import { sumGroups } from '../lib/usage-totals';

/** One group of made-up turns. */
function group(over: Partial<TurnUsageGroup>): TurnUsageGroup {
  return {
    key: 'k',
    name: null,
    removed: false,
    agentName: null,
    startedAt: null,
    turns: 1,
    unpricedTurns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd: 0,
    durationMs: 0,
    toolCalls: 0,
    ...over,
  };
}

describe('formatCost', () => {
  it('says <$0.01 for a sliver, — when no turn had a price, and dollars otherwise', () => {
    expect(formatCost(0.004, { turns: 3, unpricedTurns: 0 })).toBe('<$0.01');
    expect(formatCost(0, { turns: 2, unpricedTurns: 2 })).toBe('—');
    expect(formatCost(0, { turns: 2, unpricedTurns: 0 })).toBe('$0.00');
    expect(formatCost(12.345, { turns: 1, unpricedTurns: 0 })).toBe('$12.35');
    expect(formatCost(48_200, { turns: 1, unpricedTurns: 0 })).toBe('$48.2K');
  });
});

describe('formatCompact and formatDelta', () => {
  it('writes big counts short', () => {
    expect(formatCompact(950)).toBe('950');
    expect(formatCompact(1_234_567)).toBe('1.2M');
  });

  it('compares with the period before, and says nothing with nothing to compare', () => {
    expect(formatDelta(12, 10)).toEqual({ text: '+20%', direction: 'up' });
    expect(formatDelta(5, 10)).toEqual({ text: '−50%', direction: 'down' });
    expect(formatDelta(10, 10)).toEqual({ text: '0%', direction: 'flat' });
    expect(formatDelta(3, 0)).toBeNull();
  });
});

describe('rangeWindows', () => {
  // A Wednesday afternoon, local time.
  const now = new Date(2026, 11, 16, 15, 30);

  it('covers whole local days, with a previous period of the same length', () => {
    const week = rangeWindows('7d', now);
    expect(new Date(week.from)).toEqual(new Date(2026, 11, 10));
    expect(new Date(week.to)).toEqual(new Date(2026, 11, 17));
    expect(new Date(week.previous!.from)).toEqual(new Date(2026, 11, 3));
    expect(week.previous!.to).toBe(week.from);
    const today = rangeWindows('today', now);
    expect(new Date(today.from)).toEqual(new Date(2026, 11, 16));
    expect(new Date(today.previous!.from)).toEqual(new Date(2026, 11, 15));
  });

  it('has no previous period for all time', () => {
    expect(rangeWindows('all', now).previous).toBeNull();
  });
});

describe('dailySeries and sumGroups', () => {
  it('fills days with no turns, oldest first, and marks today', () => {
    const now = new Date(2026, 11, 16, 9);
    const series = dailySeries(
      [group({ key: '2026-12-16', costUsd: 2 }), group({ key: '2026-12-14', costUsd: 1 })],
      new Date(2026, 11, 14).toISOString(),
      now
    );
    expect(series.map((day) => [day.key, day.costUsd, day.isToday])).toEqual([
      ['2026-12-14', 1, false],
      ['2026-12-15', 0, false],
      ['2026-12-16', 2, true],
    ]);
  });

  it('adds every group up, unpriced turns included', () => {
    expect(
      sumGroups([
        group({ turns: 2, unpricedTurns: 1, inputTokens: 10, outputTokens: 5, costUsd: 0.5 }),
        group({ turns: 1, inputTokens: 1, outputTokens: 1, costUsd: 0.25 }),
      ])
    ).toEqual({
      turns: 3,
      unpricedTurns: 1,
      inputTokens: 11,
      outputTokens: 6,
      tokens: 17,
      costUsd: 0.75,
    });
  });
});
