/**
 * One period's totals, added up from the groups of a usage read.
 *
 * @module features/usage-dashboard/lib/usage-totals
 */
import type { TurnUsageGroup } from '@dorkos/shared/turn-port';

/** What one period used, all groups together. */
export interface UsageTotals {
  turns: number;
  unpricedTurns: number;
  inputTokens: number;
  outputTokens: number;
  /** Tokens in plus tokens out. */
  tokens: number;
  costUsd: number;
}

/** Totals with nothing in them. */
const EMPTY_TOTALS: UsageTotals = {
  turns: 0,
  unpricedTurns: 0,
  inputTokens: 0,
  outputTokens: 0,
  tokens: 0,
  costUsd: 0,
};

/**
 * Add every group up.
 *
 * @param groups - One read's groups.
 */
export function sumGroups(groups: readonly TurnUsageGroup[]): UsageTotals {
  const totals = groups.reduce(
    (sum, group) => ({
      ...sum,
      turns: sum.turns + group.turns,
      unpricedTurns: sum.unpricedTurns + group.unpricedTurns,
      inputTokens: sum.inputTokens + group.inputTokens,
      outputTokens: sum.outputTokens + group.outputTokens,
      costUsd: sum.costUsd + group.costUsd,
    }),
    EMPTY_TOTALS
  );
  return { ...totals, tokens: totals.inputTokens + totals.outputTokens };
}
