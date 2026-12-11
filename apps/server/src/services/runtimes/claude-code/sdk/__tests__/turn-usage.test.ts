import { describe, it, expect } from 'vitest';
import { advanceUsageLedger, readModelUsageTotals, type UsageLedger } from '../turn-usage.js';

describe('readModelUsageTotals', () => {
  it('reads the SDK field names and keeps thinking only where reported', () => {
    expect(
      readModelUsageTotals({
        a: { inputTokens: 10, outputTokens: 2, thinkingTokens: 1, costUSD: 0.5 },
        b: { inputTokens: 3 },
      })
    ).toEqual({
      a: { inputTokens: 10, outputTokens: 2, thinkingTokens: 1, costUsd: 0.5 },
      b: { inputTokens: 3, outputTokens: 0, costUsd: 0 },
    });
  });
});

describe('advanceUsageLedger', () => {
  const ledger = (input: number, output: number, cost: number, thinking?: number): UsageLedger => ({
    opus: {
      inputTokens: input,
      outputTokens: output,
      costUsd: cost,
      ...(thinking !== undefined ? { thinkingTokens: thinking } : {}),
    },
  });

  it('derives nothing, but still records the totals, when the baseline is unknown', () => {
    const current = ledger(100, 10, 1);
    expect(advanceUsageLedger(current, undefined)).toEqual({ ledger: current });
  });

  it('reports the whole result against an empty (brand-new) baseline', () => {
    expect(advanceUsageLedger(ledger(100, 10, 1, 4), {}).turn).toEqual({
      inputTokens: 100,
      outputTokens: 10,
      thinkingTokens: 4,
      costUsd: 1,
    });
  });

  it('differences a growing running total', () => {
    const step = advanceUsageLedger(ledger(250, 30, 2.5, 9), ledger(100, 10, 1, 4));
    expect(step.turn).toEqual({
      inputTokens: 150,
      outputTokens: 20,
      thinkingTokens: 5,
      costUsd: 1.5,
    });
    expect(step.ledger).toEqual(ledger(250, 30, 2.5, 9));
  });

  it('sums across models, counting a model new this turn from zero', () => {
    const step = advanceUsageLedger(
      { ...ledger(250, 30, 2), haiku: { inputTokens: 40, outputTokens: 5, costUsd: 0.1 } },
      ledger(100, 10, 1)
    );
    expect(step.turn?.inputTokens).toBe(190);
    expect(step.turn?.outputTokens).toBe(25);
    expect(step.turn?.costUsd).toBeCloseTo(1.1, 9);
    expect(step.turn?.thinkingTokens).toBeUndefined();
  });

  it('differences prompt-cache totals across models, only when the SDK reported them', () => {
    const totals = readModelUsageTotals({
      opus: { inputTokens: 250, outputTokens: 30, cacheReadInputTokens: 9_000, costUSD: 2 },
      haiku: { inputTokens: 40, outputTokens: 5, cacheCreationInputTokens: 700, costUSD: 0.1 },
    });
    const before: UsageLedger = {
      opus: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 4_000, costUsd: 1 },
    };
    const turn = advanceUsageLedger(totals, before).turn;
    expect(turn?.cacheReadTokens).toBe(5_000);
    expect(turn?.cacheCreationTokens).toBe(700);
    expect(advanceUsageLedger(ledger(250, 30, 2), ledger(100, 10, 1)).turn).not.toHaveProperty(
      'cacheReadTokens'
    );
  });

  it('treats a drop in any count as a restart and reports the whole result', () => {
    expect(advanceUsageLedger(ledger(60, 50, 0.4), ledger(100, 10, 1)).turn).toEqual({
      inputTokens: 60,
      outputTokens: 50,
      costUsd: 0.4,
    });
  });

  it('treats a model vanishing from the totals as a restart', () => {
    const step = advanceUsageLedger(
      { haiku: { inputTokens: 500, outputTokens: 20, costUsd: 0.2 } },
      { ...ledger(100, 10, 1), haiku: { inputTokens: 40, outputTokens: 5, costUsd: 0.1 } }
    );
    expect(step.turn?.inputTokens).toBe(500);
  });

  it('treats a zeroed (crash) result as unknown, never as a restart', () => {
    // The SDK: "crash/startup-error results may carry zeroed usage". Adopting
    // the zeros would make the next real running total look like one turn.
    const zeroed = ledger(0, 0, 0);
    expect(advanceUsageLedger(zeroed, ledger(100, 10, 1))).toEqual({});
    expect(advanceUsageLedger(zeroed, ledger(100, 10, 1), true)).toEqual({});
    // …and the real result after it is not reported as the whole history.
    expect(advanceUsageLedger(ledger(250, 30, 2.5), undefined).turn).toBeUndefined();
  });

  it('keeps a known-empty baseline through a zeroed result', () => {
    expect(advanceUsageLedger(ledger(0, 0, 0), {})).toEqual({ ledger: {} });
  });

  it('treats an ERROR result whose totals went backwards as unknown', () => {
    expect(advanceUsageLedger(ledger(60, 5, 0.3), ledger(100, 10, 1), true)).toEqual({});
  });
});
